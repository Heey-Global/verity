#![recursion_limit = "512"]

mod outbound;

use std::{
    collections::HashMap,
    env,
    fmt::Write as _,
    io::{Cursor, Read, Write},
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, bail};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use chrono::{DateTime, Utc};
use matrix_sdk::{
    Client, LoopCtrl, Room,
    authentication::matrix::MatrixSession,
    config::SyncSettings,
    ruma::events::room::{
        MediaSource,
        message::{MessageType, OriginalSyncRoomMessageEvent, Relation},
        redaction::OriginalSyncRoomRedactionEvent,
    },
};
use matrix_sdk_crypto::AttachmentDecryptor;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::{fs, sync::RwLock, time::sleep};
use tracing::{error, info, warn};

/// The image build runs `--version` and rejects any binary that does not answer
/// with this line, so a placeholder build that exits silently cannot ship.
const VERSION_LINE: &str = concat!(env!("CARGO_PKG_NAME"), " ", env!("CARGO_PKG_VERSION"));
const DEFAULT_LOG_FILTER: &str = "error,verity_matrix_connector::startup=info";
const MAX_ATTACHMENT_BYTES: usize = 50 * 1024 * 1024;
const MAX_IMPORT_DIAGNOSTICS: usize = 20;
/// How long Verity may hold a bindings read that has nothing new.
const BINDINGS_WAIT_SECONDS: u64 = 50;
/// The local loop pauses once the last good bindings read is older than this.
const BINDINGS_STALE_SECONDS: u64 = 120;
/// Verity keeps the last status report; an unchanged one is renewed this often.
const REPORT_RENEWAL: Duration = Duration::from_secs(600);

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum ImportCode {
    InvalidRequest,
    TargetMessageNotFound,
    KnowledgeStorageUnavailable,
    SourceUnavailable,
    EventPredatesActivation,
    SourceBindingChanged,
    InvalidAttachmentEncoding,
    EmptyAttachment,
    AttachmentTooLarge,
    UnauthorizedConnector,
    ImportFailed,
    TransportError,
    MediaDownloadFailed,
}

#[derive(Debug)]
struct ImportFailure {
    http_status: Option<u16>,
    code: ImportCode,
}

impl std::fmt::Display for ImportFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "Matrix import failed ({:?}, HTTP {:?})",
            self.code, self.http_status
        )
    }
}
impl std::error::Error for ImportFailure {}

fn rejection(status: u16, bytes: &[u8]) -> ImportFailure {
    // Only our fixed vocabulary crosses the connector boundary; response text can contain secrets.
    let code = serde_json::from_slice::<serde_json::Value>(bytes)
        .ok()
        .and_then(|value| value.get("code").cloned())
        .and_then(|value| serde_json::from_value::<ImportCode>(value).ok())
        .filter(|code| {
            !matches!(
                code,
                ImportCode::TransportError | ImportCode::MediaDownloadFailed
            )
        })
        .unwrap_or(ImportCode::ImportFailed);
    ImportFailure {
        http_status: Some(status),
        code,
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportDiagnostic {
    source_id: String,
    event_id: String,
    occurred_at: DateTime<Utc>,
    last_attempt_at: DateTime<Utc>,
    attempts: u32,
    http_status: Option<u16>,
    code: ImportCode,
}

#[derive(Default)]
struct ImportReport {
    failures: usize,
    diagnostics: Vec<ImportDiagnostic>,
}

#[derive(Clone)]
struct Config {
    store_passphrase: String,
    verity_url: String,
    connector_token: String,
    verity_ca_cert_path: Option<PathBuf>,
    data_dir: PathBuf,
}

impl Config {
    fn from_env() -> Result<Self> {
        fn required(name: &str) -> Result<String> {
            env::var(name).with_context(|| format!("{name} is required"))
        }
        fn secret(name: &str) -> Result<String> {
            let file_name = format!("{name}_FILE");
            match (env::var(name).ok(), env::var(&file_name).ok()) {
                (Some(_), Some(_)) => bail!("set either {name} or {file_name}, not both"),
                (Some(value), None) => Ok(value),
                (None, Some(path)) => std::fs::read_to_string(&path)
                    .with_context(|| format!("could not read {file_name}"))
                    .map(|value| {
                        value
                            .trim_end_matches(|c| c == '\r' || c == '\n')
                            .to_owned()
                    }),
                (None, None) => bail!("{name} or {file_name} is required"),
            }
        }
        let config = Self {
            store_passphrase: secret("MATRIX_STORE_PASSPHRASE")?,
            verity_url: required("VERITY_INTERNAL_URL")?,
            connector_token: secret("VERITY_MATRIX_CONNECTOR_TOKEN")?,
            verity_ca_cert_path: env::var("VERITY_CA_CERT_PATH").ok().map(PathBuf::from),
            data_dir: PathBuf::from(required("MATRIX_DATA_DIR")?),
        };
        if config.connector_token.len() < 32 || config.store_passphrase.len() < 32 {
            bail!(
                "Matrix requires a connector token and store passphrase of at least 32 characters"
            );
        }
        Ok(config)
    }
}

#[derive(Clone)]
struct Api {
    client: reqwest::Client,
    base: String,
    token: String,
    account_id: String,
    /// The last bindings answer with its validator; Verity answers an
    /// unchanged list with an empty 304.
    bindings_cache: Arc<Mutex<Option<(String, Vec<u8>)>>>,
    /// The last status report Verity accepted, and when.
    last_report: Arc<Mutex<Option<(serde_json::Value, Instant)>>>,
}

#[derive(Deserialize)]
struct MatrixConfigResponse {
    config: Option<MatrixCredentials>,
}

#[derive(Clone, Deserialize)]
struct MatrixCredentials {
    endpoint: String,
    username: String,
    password: String,
}

#[derive(Deserialize)]
struct BindingResponse {
    sources: Vec<Binding>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Binding {
    source_id: String,
    status: String,
    activated_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IngestEvent {
    account_id: String,
    source_id: String,
    event_id: String,
    target_event_id: Option<String>,
    kind: String,
    sender: String,
    occurred_at: DateTime<Utc>,
    body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    attachment: Option<MediaAttachment>,
}

#[derive(Clone, Serialize, Deserialize)]
struct MediaAttachment {
    file_name: String,
    source: MediaSource,
    #[serde(default)]
    declared_size: Option<u64>,
}

fn media_attachment(
    name: &str,
    source: &MediaSource,
    declared_size: Option<u64>,
) -> MediaAttachment {
    let file_name: String = name
        .chars()
        .filter(|ch| !ch.is_control())
        .take(200)
        .collect();
    MediaAttachment {
        file_name: if file_name.is_empty() {
            "attachment".into()
        } else {
            file_name
        },
        source: source.clone(),
        declared_size,
    }
}

async fn download_media_bounded(
    api: &Api,
    client: &Client,
    source: &MediaSource,
) -> Result<Option<Vec<u8>>> {
    let uri = match source {
        MediaSource::Plain(uri) => uri,
        MediaSource::Encrypted(file) => &file.url,
    };
    let (server, media_id) = uri.parts()?;
    let token = client
        .access_token()
        .context("Matrix access token unavailable")?;
    let mut response = None;
    for segments in [
        ["_matrix", "client", "v1", "media", "download"],
        ["_matrix", "media", "v3", "download", ""],
    ] {
        let mut url = client.homeserver();
        {
            let mut path = url
                .path_segments_mut()
                .map_err(|_| anyhow::anyhow!("invalid Matrix homeserver URL"))?;
            path.pop_if_empty()
                .extend(segments.iter().filter(|part| !part.is_empty()).copied())
                .push(server.as_str())
                .push(media_id);
        }
        let candidate = api
            .client
            .get(url)
            .bearer_auth(&token)
            .timeout(Duration::from_secs(120))
            .send()
            .await?;
        if candidate.status() == reqwest::StatusCode::NOT_FOUND {
            continue;
        }
        response = Some(candidate.error_for_status()?);
        break;
    }
    let response = response.context("Matrix media download endpoint unavailable")?;
    let Some(ciphertext) = read_media_bounded(response, MAX_ATTACHMENT_BYTES).await? else {
        return Ok(None);
    };
    if let MediaSource::Encrypted(file) = source {
        let mut cursor = Cursor::new(ciphertext);
        let mut decryptor = AttachmentDecryptor::new(&mut cursor, file.as_ref().clone().into())?;
        let mut plaintext = Vec::new();
        decryptor.read_to_end(&mut plaintext)?;
        if plaintext.len() > MAX_ATTACHMENT_BYTES {
            return Ok(None);
        }
        Ok(Some(plaintext))
    } else {
        Ok(Some(ciphertext))
    }
}

async fn read_media_bounded(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Option<Vec<u8>>> {
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if chunk.len() > limit - bytes.len() {
            return Ok(None);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Some(bytes))
}

impl Api {
    async fn credentials(&self) -> Result<Option<MatrixCredentials>> {
        let response: MatrixConfigResponse = self
            .client
            .get(format!("{}/internal/integrations/matrix/config", self.base))
            .bearer_auth(&self.token)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(response.config)
    }

    async fn post<T: Serialize + ?Sized>(&self, path: &str, body: &T) -> Result<()> {
        let response = self
            .client
            .post(format!("{}{path}", self.base))
            .bearer_auth(&self.token)
            .json(body)
            .timeout(Duration::from_secs(120))
            .send()
            .await
            .map_err(|_| ImportFailure {
                http_status: None,
                code: ImportCode::TransportError,
            })?;
        let status = response.status();
        if !status.is_success() {
            let bytes = read_media_bounded(response, 4096)
                .await
                .ok()
                .flatten()
                .unwrap_or_default();
            return Err(rejection(status.as_u16(), &bytes).into());
        }
        Ok(())
    }

    /// Reads the room bindings. With `wait`, a Verity that supports it holds an
    /// unchanged answer until there is something to do: a changed binding or an
    /// outbound message that is due. The flag says whether it did; an older
    /// Verity answers at once and is asked again at the fixed interval.
    async fn bindings(&self, wait: Option<u64>) -> Result<(HashMap<String, Binding>, bool)> {
        let cached = self
            .bindings_cache
            .lock()
            .ok()
            .and_then(|cache| cache.clone());
        let mut request = self
            .client
            .get(format!(
                "{}/internal/integrations/matrix/bindings",
                self.base
            ))
            .bearer_auth(&self.token)
            .query(&[("accountId", &self.account_id)]);
        if let Some(seconds) = wait {
            request = request
                .query(&[("wait", seconds)])
                .timeout(Duration::from_secs(seconds + 15));
        }
        if let Some((tag, _)) = &cached {
            request = request.header(reqwest::header::IF_NONE_MATCH, tag.as_str());
        }
        let response = request.send().await?;
        let held = response.headers().contains_key("x-verity-bindings-wait");
        let response: BindingResponse = if response.status() == reqwest::StatusCode::NOT_MODIFIED {
            let (_, body) = cached.context("bindings answered 304 without a cached list")?;
            serde_json::from_slice(&body)?
        } else {
            let response = response.error_for_status()?;
            let tag = response
                .headers()
                .get(reqwest::header::ETAG)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned);
            let body = response.bytes().await?.to_vec();
            let parsed: BindingResponse = serde_json::from_slice(&body)?;
            // Only a list that parsed may answer a later 304.
            if let Ok(mut cache) = self.bindings_cache.lock() {
                *cache = tag.map(|tag| (tag, body));
            }
            parsed
        };
        Ok((
            response
                .sources
                .into_iter()
                .map(|binding| (binding.source_id.clone(), binding))
                .collect(),
            held,
        ))
    }

    async fn report_account(
        &self,
        endpoint: &str,
        status: &str,
        error: Option<String>,
        imports: Option<&ImportReport>,
    ) -> Result<()> {
        let mut payload = serde_json::json!({
            "id": self.account_id, "endpoint": endpoint, "displayName": self.account_id,
            "status": status, "lastError": error,
        });
        if let Some(imports) = imports {
            payload["importDiagnostics"] = serde_json::to_value(&imports.diagnostics)?;
            payload["importFailureCount"] = serde_json::json!(imports.failures);
        }
        // Repeating an unchanged report only rewrites the same row; renew it
        // now and then in case Verity lost it.
        let unchanged = self.last_report.lock().ok().is_some_and(|last| {
            last.as_ref().is_some_and(|(previous, at)| {
                *previous == payload && at.elapsed() < REPORT_RENEWAL
            })
        });
        if unchanged {
            return Ok(());
        }
        self.post("/internal/integrations/matrix/account", &payload)
            .await?;
        if let Ok(mut last) = self.last_report.lock() {
            *last = Some((payload, Instant::now()));
        }
        Ok(())
    }

    async fn discover(&self, room: &Room) -> Result<()> {
        let name = room.name().unwrap_or_else(|| room.room_id().to_string());
        let name: String = name
            .chars()
            .filter(|ch| !ch.is_control())
            .take(80)
            .collect();
        let name = if name.trim().is_empty() {
            room.room_id().to_string()
        } else {
            name
        };
        self.post(
            "/internal/integrations/matrix/source",
            &serde_json::json!({
                "accountId": self.account_id,
                "sourceId": room.room_id().to_string(),
                "displayName": name,
                "inviter": null,
            }),
        )
        .await
    }

    async fn ingest(&self, event: &IngestEvent) -> Result<()> {
        self.post("/internal/integrations/matrix/event", event)
            .await
    }

    async fn ingest_attachment(&self, event: &IngestEvent, bytes: &[u8]) -> Result<()> {
        let attachment = event.attachment.as_ref().context("missing media source")?;
        let mut event_value = serde_json::to_value(event)?;
        event_value
            .as_object_mut()
            .context("invalid event payload")?
            .remove("attachment");
        self.post(
            "/internal/integrations/matrix/attachment",
            &serde_json::json!({
                "event": event_value,
                "fileName": attachment.file_name,
                "data": BASE64.encode(bytes),
            }),
        )
        .await
    }
}

struct Outbox {
    path: PathBuf,
}

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn write_private_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
    let temporary = path.with_extension(format!("{now}.{sequence}.tmp"));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    std::fs::rename(&temporary, path)?;
    std::fs::File::open(path.parent().context("file has no parent")?)?.sync_all()?;
    Ok(())
}

impl Outbox {
    async fn new(path: PathBuf) -> Result<Self> {
        fs::create_dir_all(&path).await?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))?;
        Ok(Self { path })
    }

    fn file(&self, event: &IngestEvent) -> PathBuf {
        let digest = Sha256::digest(format!(
            "{}\0{}\0{}",
            event.account_id, event.source_id, event.event_id
        ));
        let mut name = String::with_capacity(69);
        for byte in digest {
            write!(&mut name, "{byte:02x}").expect("writing to a String cannot fail");
        }
        name.push_str(".json");
        self.path.join(name)
    }

    async fn enqueue(&self, event: &IngestEvent) -> Result<()> {
        let target = self.file(event);
        write_private_atomic(&target, &serde_json::to_vec(event)?)?;
        Ok(())
    }

    async fn remove(&self, path: &Path) -> Result<()> {
        match fs::remove_file(path.with_extension("retry")).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        fs::remove_file(path).await?;
        Ok(())
    }

    async fn retry_diagnostic(&self, path: &Path) -> Result<Option<ImportDiagnostic>> {
        match fs::read(path.with_extension("retry")).await {
            Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    async fn flush(
        &self,
        api: &Api,
        client: &Client,
        bindings: &HashMap<String, Binding>,
    ) -> Result<ImportReport> {
        let mut entries = fs::read_dir(&self.path).await?;
        let mut pending = Vec::new();
        let mut report = ImportReport::default();
        while let Some(entry) = entries.next_entry().await? {
            if entry.path().extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            let event: IngestEvent = serde_json::from_slice(&fs::read(entry.path()).await?)?;
            pending.push((entry.path(), event));
        }
        pending.sort_by(|(_, left), (_, right)| {
            left.occurred_at
                .cmp(&right.occurred_at)
                .then_with(|| (left.kind != "message").cmp(&(right.kind != "message")))
                .then_with(|| left.event_id.cmp(&right.event_id))
        });
        for (path, event) in pending {
            let Some(binding) = bindings.get(&event.source_id) else {
                self.remove(&path).await?;
                continue;
            };
            if binding
                .activated_at
                .is_some_and(|activated| event.occurred_at < activated)
            {
                self.remove(&path).await?;
                continue;
            }
            if binding.status != "active" {
                // Pausing does not prove recovery: retain evidence without attempting delivery.
                if let Some(diagnostic) = self.retry_diagnostic(&path).await? {
                    report.failures += 1;
                    if report.diagnostics.len() < MAX_IMPORT_DIAGNOSTICS {
                        report.diagnostics.push(diagnostic);
                    }
                }
                continue;
            }
            let result = if let Some(attachment) = &event.attachment {
                if attachment
                    .declared_size
                    .is_some_and(|size| size > MAX_ATTACHMENT_BYTES as u64)
                {
                    let mut skipped = event.clone();
                    skipped.attachment = None;
                    skipped.body = Some(format!(
                        "Attachment exceeds the 50 MiB import limit: {}",
                        attachment.file_name
                    ));
                    api.ingest(&skipped).await
                } else {
                    match download_media_bounded(api, client, &attachment.source).await {
                        Ok(Some(bytes)) if bytes.is_empty() => {
                            let mut skipped = event.clone();
                            skipped.attachment = None;
                            skipped.body = Some(format!(
                                "Empty attachment skipped: {}",
                                attachment.file_name
                            ));
                            api.ingest(&skipped).await
                        }
                        Ok(Some(bytes)) => api.ingest_attachment(&event, &bytes).await,
                        Ok(None) => {
                            let mut skipped = event.clone();
                            skipped.attachment = None;
                            skipped.body = Some(format!(
                                "Attachment exceeds the 50 MiB import limit: {}",
                                attachment.file_name
                            ));
                            api.ingest(&skipped).await
                        }
                        Err(error) => Err(error.into()),
                    }
                }
            } else {
                api.ingest(&event).await
            };
            match result {
                Ok(()) => {
                    self.remove(&path).await?;
                    info!(event_id = %event.event_id, room_id = %event.source_id,
                        outcome = "imported", "Matrix event import confirmed");
                }
                Err(error) => {
                    report.failures += 1;
                    let previous = self.retry_diagnostic(&path).await?;
                    let failure = error.downcast_ref::<ImportFailure>();
                    let diagnostic = ImportDiagnostic {
                        source_id: event.source_id.clone(),
                        event_id: event.event_id.clone(),
                        occurred_at: event.occurred_at,
                        last_attempt_at: Utc::now(),
                        attempts: previous.map_or(1, |value| {
                            value.attempts.saturating_add(1).min(i32::MAX as u32)
                        }),
                        http_status: failure.and_then(|value| value.http_status),
                        code: failure
                            .map_or(ImportCode::MediaDownloadFailed, |value| value.code.clone()),
                    };
                    write_private_atomic(
                        &path.with_extension("retry"),
                        &serde_json::to_vec(&diagnostic)?,
                    )?;
                    let code = serde_json::to_value(&diagnostic.code)?;
                    warn!(event_id = %event.event_id, room_id = %event.source_id,
                        http_status = diagnostic.http_status, code = code.as_str().unwrap_or("import_failed"),
                        attempts = diagnostic.attempts, "event import will retry");
                    if report.diagnostics.len() < MAX_IMPORT_DIAGNOSTICS {
                        report.diagnostics.push(diagnostic);
                    }
                }
            }
        }
        Ok(report)
    }
}

fn timestamp(milliseconds: i64) -> Option<DateTime<Utc>> {
    DateTime::from_timestamp_millis(milliseconds)
}

fn bounded_body(value: &str) -> String {
    const LIMIT: usize = 8_000;
    let mut chars = value.chars();
    let first: String = chars.by_ref().take(LIMIT).collect();
    if chars.next().is_some() {
        format!("{first}\n[Message truncated after {LIMIT} characters]")
    } else {
        first
    }
}

async fn connect(config: &Config, credentials: &MatrixCredentials) -> Result<Client> {
    fs::create_dir_all(&config.data_dir).await?;
    std::fs::set_permissions(&config.data_dir, std::fs::Permissions::from_mode(0o700))?;
    let client = Client::builder()
        .homeserver_url(&credentials.endpoint)
        .sqlite_store(
            config.data_dir.join("crypto"),
            Some(&config.store_passphrase),
        )
        .build()
        .await?;
    let session_path = config.data_dir.join("matrix-session.json");
    if session_path.exists() {
        let session: MatrixSession = serde_json::from_slice(&fs::read(&session_path).await?)?;
        if !credentials.username.starts_with('@')
            || session.meta.user_id.as_str() != credentials.username
        {
            bail!(
                "Saved Matrix device belongs to another account; reset the connector data volume before switching accounts"
            );
        }
        client.restore_session(session).await?;
    } else {
        client
            .matrix_auth()
            .login_username(&credentials.username, &credentials.password)
            .initial_device_display_name("Verity knowledge connector")
            .await?;
        let session = client
            .matrix_auth()
            .session()
            .context("Matrix login did not create a session")?;
        write_private_atomic(&session_path, &serde_json::to_vec(&session)?)?;
    }
    Ok(client)
}

#[tokio::main]
async fn main() -> Result<()> {
    if env::args().nth(1).as_deref() == Some("--version") {
        println!("{VERSION_LINE}");
        return Ok(());
    }
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new(DEFAULT_LOG_FILTER));
    tracing_subscriber::fmt().with_env_filter(filter).init();
    info!(
        target: "verity_matrix_connector::startup",
        version = env!("CARGO_PKG_VERSION"),
        "Matrix connector starting"
    );
    // An invalid configuration ends `main` with an error: Rust prints it and
    // exits non-zero, so it never looks like a clean exit to the supervisor.
    let config = Config::from_env()?;
    let mut http_builder = reqwest::Client::builder().timeout(Duration::from_secs(15));
    if let Some(path) = &config.verity_ca_cert_path {
        let certificate = reqwest::Certificate::from_pem(&fs::read(path).await?)?;
        http_builder = http_builder.add_root_certificate(certificate);
    }
    let mut api = Api {
        client: http_builder.build()?,
        base: config.verity_url.trim_end_matches('/').to_string(),
        token: config.connector_token.clone(),
        account_id: String::new(),
        bindings_cache: Arc::default(),
        last_report: Arc::default(),
    };
    let credentials = loop {
        match api.credentials().await {
            Ok(Some(value)) => break value,
            Ok(None) => info!("waiting for Matrix account in project settings"),
            Err(error) => warn!(%error, "cannot read Matrix account configuration"),
        }
        sleep(Duration::from_secs(10)).await;
    };
    if !credentials.endpoint.starts_with("https://") {
        bail!("Matrix homeserver must use HTTPS");
    }
    let client = connect(&config, &credentials).await?;
    api.account_id = client
        .user_id()
        .context("Matrix user ID unavailable")?
        .to_string();
    let outbox = Arc::new(Outbox::new(config.data_dir.join("outbox")).await?);
    let bindings = Arc::new(RwLock::new(api.bindings(None).await?.0));
    api.report_account(&credentials.endpoint, "offline", None, None)
        .await?;

    {
        let api = api.clone();
        let outbox = outbox.clone();
        let bindings = bindings.clone();
        client.add_event_handler(move |event: OriginalSyncRoomMessageEvent, room: Room| {
            let api = api.clone();
            let outbox = outbox.clone();
            let bindings = bindings.clone();
            async move {
                let room_id = room.room_id().to_string();
                if !bindings
                    .read()
                    .await
                    .get(&room_id)
                    .is_some_and(|binding| binding.status == "active")
                {
                    return;
                }
                let (kind, target_event_id, body, attachment) = match &event.content.relates_to {
                    Some(Relation::Replacement(replacement)) => {
                        let MessageType::Text(text) = &replacement.new_content.msgtype else {
                            return;
                        };
                        (
                            "edit",
                            Some(replacement.event_id.to_string()),
                            Some(bounded_body(&text.body)),
                            None,
                        )
                    }
                    _ => match &event.content.msgtype {
                        MessageType::Text(text) => {
                            ("message", None, Some(bounded_body(&text.body)), None)
                        }
                        MessageType::Image(media) => (
                            "message",
                            None,
                            Some(format!("Attachment: {}", bounded_body(&media.body))),
                            Some(media_attachment(
                                media.filename(),
                                &media.source,
                                media
                                    .info
                                    .as_ref()
                                    .and_then(|info| info.size)
                                    .map(u64::from),
                            )),
                        ),
                        MessageType::File(media) => (
                            "message",
                            None,
                            Some(format!("Attachment: {}", bounded_body(&media.body))),
                            Some(media_attachment(
                                media.filename(),
                                &media.source,
                                media
                                    .info
                                    .as_ref()
                                    .and_then(|info| info.size)
                                    .map(u64::from),
                            )),
                        ),
                        MessageType::Audio(media) => (
                            "message",
                            None,
                            Some(format!("Attachment: {}", bounded_body(&media.body))),
                            Some(media_attachment(
                                media.filename(),
                                &media.source,
                                media
                                    .info
                                    .as_ref()
                                    .and_then(|info| info.size)
                                    .map(u64::from),
                            )),
                        ),
                        MessageType::Video(media) => (
                            "message",
                            None,
                            Some(format!("Attachment: {}", bounded_body(&media.body))),
                            Some(media_attachment(
                                media.filename(),
                                &media.source,
                                media
                                    .info
                                    .as_ref()
                                    .and_then(|info| info.size)
                                    .map(u64::from),
                            )),
                        ),
                        _ => return,
                    },
                };
                let Some(occurred_at) = timestamp(i64::from(event.origin_server_ts.0)) else {
                    return;
                };
                let queued = IngestEvent {
                    account_id: api.account_id.clone(),
                    source_id: room_id,
                    event_id: event.event_id.to_string(),
                    target_event_id,
                    kind: kind.to_string(),
                    sender: event.sender.to_string(),
                    occurred_at,
                    body,
                    attachment,
                };
                if let Err(error) = outbox.enqueue(&queued).await {
                    error!(%error, "failed to queue Matrix message");
                }
            }
        });
    }
    {
        let api = api.clone();
        let outbox = outbox.clone();
        let bindings = bindings.clone();
        client.add_event_handler(move |event: OriginalSyncRoomRedactionEvent, room: Room| {
            let api = api.clone();
            let outbox = outbox.clone();
            let bindings = bindings.clone();
            async move {
                let room_id = room.room_id().to_string();
                if !bindings
                    .read()
                    .await
                    .get(&room_id)
                    .is_some_and(|binding| binding.status == "active")
                {
                    return;
                }
                let Some(target) = event.redacts.as_ref().or(event.content.redacts.as_ref()) else {
                    return;
                };
                let Some(occurred_at) = timestamp(i64::from(event.origin_server_ts.0)) else {
                    return;
                };
                let queued = IngestEvent {
                    account_id: api.account_id.clone(),
                    source_id: room_id,
                    event_id: event.event_id.to_string(),
                    target_event_id: Some(target.to_string()),
                    kind: "redaction".to_string(),
                    sender: event.sender.to_string(),
                    occurred_at,
                    body: None,
                    attachment: None,
                };
                if let Err(error) = outbox.enqueue(&queued).await {
                    error!(%error, "failed to queue Matrix redaction");
                }
            }
        });
    }

    let sync_client = client.clone();
    let sync_healthy = Arc::new(AtomicBool::new(false));
    let sync_health = sync_healthy.clone();
    tokio::spawn(async move {
        loop {
            let health = sync_health.clone();
            if let Err(error) = sync_client
                .sync_with_result_callback(SyncSettings::default(), move |result| {
                    let health = health.clone();
                    async move {
                        match result {
                            Ok(_) => {
                                health.store(true, Ordering::Relaxed);
                                Ok(LoopCtrl::Continue)
                            }
                            Err(error) => {
                                health.store(false, Ordering::Relaxed);
                                Err(error)
                            }
                        }
                    }
                })
                .await
            {
                error!(%error, "Matrix sync stopped; retrying");
            }
            sync_health.store(false, Ordering::Relaxed);
            sleep(Duration::from_secs(5)).await;
        }
    });

    // Verity tells this task when a binding changes or a message is due; the
    // local loop below only handles Matrix-side changes and the outbox.
    // Milliseconds after `started` of the last good bindings read.
    let started = Instant::now();
    let bindings_read_at = Arc::new(AtomicU64::new(0));
    let watcher = {
        let api = api.clone();
        let client = client.clone();
        let bindings = bindings.clone();
        let sync_healthy = sync_healthy.clone();
        let bindings_read_at = bindings_read_at.clone();
        tokio::spawn(async move {
            // A Verity from before held reads rejects `wait`, and something on
            // the way may cut held reads; either way Verity is then asked
            // without `wait`, and with it again an hour later.
            let mut plain_until: Option<Instant> = None;
            let mut held_failures = 0u32;
            loop {
                let round = Instant::now();
                let mut held = false;
                let wait = match plain_until {
                    Some(until) if until > round => None,
                    _ => Some(BINDINGS_WAIT_SECONDS),
                };
                match api.bindings(wait).await {
                    Ok((next, waited)) => {
                        held_failures = 0;
                        *bindings.write().await = next;
                        bindings_read_at.store(
                            u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
                            Ordering::Relaxed,
                        );
                        if sync_healthy.load(Ordering::Relaxed) {
                            // Only a read Verity actually held counts: one that
                            // never waits, for whatever reason, must not turn
                            // into asking every two seconds.
                            held = waited && round.elapsed() >= Duration::from_secs(1);
                            if let Err(error) = api.dispatch_outbound(&client).await {
                                warn!(%error, "Matrix outbound dispatch failed");
                            }
                        }
                    }
                    Err(error)
                        if wait.is_some()
                            && error
                                .downcast_ref::<reqwest::Error>()
                                .and_then(reqwest::Error::status)
                                == Some(reqwest::StatusCode::BAD_REQUEST) =>
                    {
                        info!("Verity does not hold bindings reads; asking at a fixed interval");
                        plain_until = Some(round + Duration::from_secs(3600));
                    }
                    Err(error) => {
                        warn!(%error, "cannot read room bindings");
                        // Only a read that failed after being held for a while
                        // was cut on the way; a refused connection or an error
                        // answered at once, as while Verity restarts, is not.
                        if wait.is_some() && round.elapsed() >= Duration::from_secs(5) {
                            held_failures += 1;
                            // A held read that ran out its time was cut on the way.
                            let timed_out = error
                                .downcast_ref::<reqwest::Error>()
                                .is_some_and(reqwest::Error::is_timeout);
                            if timed_out || held_failures >= 3 {
                                held_failures = 0;
                                plain_until = Some(round + Duration::from_secs(3600));
                            }
                        }
                    }
                }
                // After a held read, ask again shortly. After an immediate answer,
                // a Verity that does not hold reads, a failed read or a Matrix
                // sync that is down, ask at the fixed interval.
                let pause = Duration::from_secs(if held { 2 } else { 10 });
                if let Some(rest) = pause.checked_sub(round.elapsed()) {
                    sleep(rest).await;
                }
            }
        })
    };

    loop {
        // A watcher that ended cannot recover here; exit so the supervisor
        // restarts the connector.
        if watcher.is_finished() {
            bail!("Matrix bindings watcher stopped");
        }
        // Bindings that stopped refreshing are not acted on, and the connector
        // reports itself offline until they refresh again.
        let read_at = Duration::from_millis(bindings_read_at.load(Ordering::Relaxed));
        if started.elapsed().saturating_sub(read_at) > Duration::from_secs(BINDINGS_STALE_SECONDS) {
            warn!("room bindings are stale; waiting for Verity");
            if let Err(error) = api
                .report_account(
                    &credentials.endpoint,
                    "offline",
                    Some("Waiting for Verity room bindings".to_string()),
                    None,
                )
                .await
            {
                warn!(%error, "could not update connector status");
            }
            sleep(Duration::from_secs(10)).await;
            continue;
        }
        let mut next = bindings.read().await.clone();
        // Explicit leave state is authoritative; missing rooms during sync are not.
        for room in client.left_rooms() {
            if let Some(binding) = next.get_mut(room.room_id().as_str()) {
                if binding.status != "left" {
                    match api
                        .post(
                            "/internal/integrations/matrix/source/left",
                            &serde_json::json!({
                                "accountId": api.account_id,
                                "sourceId": room.room_id().to_string(),
                            }),
                        )
                        .await
                    {
                        Ok(()) => {
                            binding.status = "left".into();
                            // Verity's next answer normally agrees; one read before
                            // this report can briefly undo it, and the report is
                            // then repeated, which Verity accepts.
                            if let Some(shared) =
                                bindings.write().await.get_mut(room.room_id().as_str())
                            {
                                shared.status = "left".into();
                            }
                        }
                        Err(error) => {
                            warn!(room = %room.room_id(), %error, "could not report left room")
                        }
                    }
                }
            }
        }
        for room in client.joined_rooms() {
            if next
                .get(room.room_id().as_str())
                .is_none_or(|binding| binding.status == "left")
            {
                if let Err(error) = api.discover(&room).await {
                    warn!(room = %room.room_id(), %error, "could not report joined room");
                }
            }
        }
        for room in client.invited_rooms() {
            if next
                .get(room.room_id().as_str())
                .is_none_or(|binding| binding.status == "left")
            {
                if let Err(error) = api.discover(&room).await {
                    warn!(%error, "could not report invitation");
                }
            }
            if next
                .get(room.room_id().as_str())
                .is_some_and(|binding| binding.status == "active")
            {
                if let Err(error) = room.join().await {
                    warn!(%error, "could not join assigned room");
                }
            }
        }
        match outbox.flush(&api, &client, &next).await {
            Ok(ref report)
                if report.failures == 0 && sync_healthy.load(Ordering::Relaxed) =>
            {
                if let Err(error) = api
                    .report_account(&credentials.endpoint, "online", None, Some(report))
                    .await
                {
                    warn!(%error, "could not update connector status");
                }
            }
            Ok(ref report) if report.failures == 0 => {
                if let Err(error) = api
                    .report_account(
                        &credentials.endpoint,
                        "offline",
                        Some("Waiting for Matrix sync".to_string()),
                        Some(report),
                    )
                    .await
                {
                    warn!(%error, "could not update connector status");
                }
            }
            Ok(ref report) => {
                let note = format!("{} message imports are retrying", report.failures);
                if let Err(error) = api
                    .report_account(
                        &credentials.endpoint,
                        "error",
                        Some(note),
                        Some(report),
                    )
                    .await
                {
                    warn!(%error, "could not update connector status");
                }
            }
            Err(error) => warn!(%error, "outbox flush failed"),
        }
        info!(rooms = next.len(), "Matrix connector healthy");
        sleep(Duration::from_secs(10)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn rejection_never_exposes_response_text_or_unknown_codes() {
        let known = rejection(
            422,
            br#"{"code":"target_message_not_found","error":"private message and token"}"#,
        );
        assert_eq!(known.code, ImportCode::TargetMessageNotFound);
        assert_eq!(known.http_status, Some(422));
        assert!(!known.to_string().contains("private"));
        for bytes in [
            br#"{"code":"secret-token","error":"private"}"#.as_slice(),
            b"private raw error",
        ] {
            assert_eq!(rejection(500, bytes).code, ImportCode::ImportFailed);
        }
    }

    #[tokio::test]
    async fn failed_event_is_retained_and_retry_success_clears_diagnostics() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for status in [422, 422, 200] {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                let mut buffer = [0_u8; 1024];
                loop {
                    let n = socket.read(&mut buffer).await.unwrap();
                    assert!(n > 0);
                    request.extend_from_slice(&buffer[..n]);
                    if let Some(end) = request.windows(4).position(|value| value == b"\r\n\r\n") {
                        let header = String::from_utf8_lossy(&request[..end]).to_lowercase();
                        let length: usize = header
                            .lines()
                            .find_map(|line| line.strip_prefix("content-length: "))
                            .unwrap()
                            .parse()
                            .unwrap();
                        if request.len() >= end + 4 + length {
                            break;
                        }
                    }
                }
                let body = if status == 422 {
                    r#"{"code":"target_message_not_found","error":"private message"}"#
                } else {
                    "{}"
                };
                socket.write_all(format!("HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
            }
        });
        let api = Api {
            client: reqwest::Client::new(),
            base: format!("http://{address}"),
            token: "test-token".into(),
            account_id: "@verity:example.test".into(),
            bindings_cache: Arc::default(),
            last_report: Arc::default(),
        };
        let client = Client::builder()
            .homeserver_url("https://example.test")
            .build()
            .await
            .unwrap();
        let path = std::env::temp_dir().join(format!(
            "verity-matrix-retry-test-{}-{}",
            std::process::id(),
            TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        let event = IngestEvent {
            account_id: api.account_id.clone(),
            source_id: "!room:example.test".into(),
            event_id: "$edit".into(),
            target_event_id: Some("$missing".into()),
            kind: "edit".into(),
            sender: "@person:example.test".into(),
            occurred_at: Utc::now(),
            body: Some("private message".into()),
            attachment: None,
        };
        let bindings = HashMap::from([(
            event.source_id.clone(),
            Binding {
                source_id: event.source_id.clone(),
                status: "active".into(),
                activated_at: None,
            },
        )]);
        let outbox = Outbox::new(path.clone()).await.unwrap();
        outbox.enqueue(&event).await.unwrap();
        for attempts in 1..=2 {
            let reopened = Outbox::new(path.clone()).await.unwrap();
            let report = reopened.flush(&api, &client, &bindings).await.unwrap();
            assert_eq!(report.failures, 1);
            assert_eq!(report.diagnostics[0].attempts, attempts);
            assert_eq!(report.diagnostics[0].event_id, event.event_id);
            assert_eq!(
                report.diagnostics[0].code,
                ImportCode::TargetMessageNotFound
            );
            let diagnostic = serde_json::to_string(&report.diagnostics).unwrap();
            assert!(!diagnostic.contains("private message"));
            assert_eq!(
                serde_json::from_slice::<IngestEvent>(
                    &fs::read(outbox.file(&event)).await.unwrap()
                )
                .unwrap()
                .body,
                event.body
            );
        }
        for status in ["paused", "left"] {
            let mut suspended = bindings.clone();
            suspended.get_mut(&event.source_id).unwrap().status = status.into();
            let report = outbox.flush(&api, &client, &suspended).await.unwrap();
            assert_eq!(report.failures, 1);
            assert_eq!(report.diagnostics[0].attempts, 2);
            assert!(outbox.file(&event).exists());
        }
        let report = outbox.flush(&api, &client, &bindings).await.unwrap();
        assert_eq!(report.failures, 0);
        assert!(report.diagnostics.is_empty());
        assert!(!outbox.file(&event).exists());
        assert!(!outbox.file(&event).with_extension("retry").exists());
        fs::remove_dir_all(path).await.unwrap();
        server.await.unwrap();
    }

    #[tokio::test]
    async fn media_stream_stops_at_limit_without_a_declared_length() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0_u8; 1024];
            let _ = socket.read(&mut request).await.unwrap();
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n123456")
                .await
                .unwrap();
        });
        let response = reqwest::Client::new()
            .get(format!("http://{address}/media"))
            .send()
            .await
            .unwrap();
        assert!(read_media_bounded(response, 5).await.unwrap().is_none());
        server.await.unwrap();
    }

    #[tokio::test]
    async fn outbox_event_survives_reopening_and_is_private() {
        let path = std::env::temp_dir().join(format!(
            "verity-matrix-outbox-test-{}-{}",
            std::process::id(),
            TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        let outbox = Outbox::new(path.clone()).await.unwrap();
        let event = IngestEvent {
            account_id: "@verity:example.test".to_string(),
            source_id: "!room:example.test".to_string(),
            event_id: "$one".to_string(),
            target_event_id: None,
            kind: "message".to_string(),
            sender: "@person:example.test".to_string(),
            occurred_at: Utc::now(),
            body: Some("hello".to_string()),
            attachment: None,
        };
        assert_eq!(
            outbox.file(&event).file_name().unwrap(),
            "077d441c3d24e4f5b8c82e99f6b76731e4f660ded5e3a631bf8767ea84de179c.json"
        );
        outbox.enqueue(&event).await.unwrap();
        let reopened = Outbox::new(path.clone()).await.unwrap();
        let bytes = fs::read(reopened.file(&event)).await.unwrap();
        let stored: IngestEvent = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(stored.event_id, event.event_id);
        assert_eq!(
            std::fs::metadata(reopened.file(&event))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        fs::remove_dir_all(path).await.unwrap();
    }

    #[test]
    fn media_source_survives_outbox_serialization() {
        let attachment = MediaAttachment {
            file_name: "notes.pdf".into(),
            source: MediaSource::Plain("mxc://example.test/notes".into()),
            declared_size: Some(42),
        };
        let encoded = serde_json::to_vec(&attachment).unwrap();
        let decoded: MediaAttachment = serde_json::from_slice(&encoded).unwrap();
        assert_eq!(decoded.file_name, "notes.pdf");
        assert_eq!(
            serde_json::to_value(decoded.source).unwrap(),
            serde_json::to_value(attachment.source).unwrap()
        );
    }

    #[test]
    fn long_message_has_a_visible_truncation_marker() {
        let result = bounded_body(&"x".repeat(8_001));
        assert!(result.contains("[Message truncated after 8000 characters]"));
        assert_eq!(result.matches('x').count(), 8_000);
    }
}
