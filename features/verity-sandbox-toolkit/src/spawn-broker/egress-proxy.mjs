import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

/**
 * Egress proxy for a trusted CLI run that holds secret placeholders (ADR 0036).
 *
 * The Server hands such a run placeholders instead of values; only the Safe, reached
 * through the sandbox egress connector, exchanges them. The process therefore has to
 * send its HTTPS through that connector and trust the project CA the Safe terminates
 * TLS with. Every value set here comes from this container's own configuration, never
 * from the request: a request can only ask for the proxy, not point it elsewhere.
 */

/** The connector release that tunnels CONNECT to the Safe (protocol version 2). */
export const EGRESS_PROXY_CONNECTOR_PROTOCOL_VERSION = 2;

/** Refused with its own failure code, so the Server can say why without a value. */
export const EGRESS_PROXY_UNAVAILABLE_ERROR =
  'trusted CLI egress proxy is unavailable in this Sandbox';

/**
 * The generic proxy and trust variables. A placeholder run refuses a secret aimed at
 * one of them, so a secret named `HTTPS_PROXY` cannot replace the connector. Tool
 * specific settings such as `npm_config_https_proxy` are not covered; a placeholder
 * they send elsewhere is still useless outside the project's egress channel. Runs
 * without placeholders keep accepting these names, as they always have.
 */
export const EGRESS_PROXY_ENV_NAMES = new Set([
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
  'NODE_USE_ENV_PROXY',
  'NODE_EXTRA_CA_CERTS',
  'NODE_OPTIONS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE',
]);

/** Debian's bundle first; the others cover images built on other distributions. */
const SYSTEM_CA_BUNDLES = [
  '/etc/ssl/certs/ca-certificates.crt',
  '/etc/pki/tls/certs/ca-bundle.crt',
  '/etc/ssl/cert.pem',
];

// OpenSSL's TRUSTED form appears in some distributions' system bundles.
const PEM_CERTIFICATE =
  /-----BEGIN (TRUSTED )?CERTIFICATE-----[\s\S]+?-----END \1CERTIFICATE-----/u;
const PEM_CERTIFICATES = new RegExp(PEM_CERTIFICATE.source, 'gu');

/** Only the certificate blocks of `pem`: the bundle is world-readable, and a file that
 *  also carried a key or anything else must not pass that on to every run. */
function certificates(pem) {
  return (pem.match(PEM_CERTIFICATES) ?? []).join('\n');
}

const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;

const TRUSTED_CLI_SECRET_DIR = '/run/verity-runner/secrets';

/**
 * Everything a placeholder run needs, checked before anything is spawned: the local
 * connector speaks a protocol that tunnels CONNECT to the Safe, the project CA is
 * readable, and a bundle of the system roots plus that CA is on disk. Any gap throws
 * {@link EGRESS_PROXY_UNAVAILABLE_ERROR}; there is no fallback that would start the
 * process without the proxy and let it send its placeholders straight to a provider.
 */
export async function prepareTrustedCliEgressProxy(connectorUrl, options = {}) {
  const env = options.env ?? process.env;
  const caFile = env.VERITY_CLAUDE_EGRESS_CA;
  if (connectorUrl === undefined || typeof caFile !== 'string' || !isAbsolute(caFile))
    throw new Error(EGRESS_PROXY_UNAVAILABLE_ERROR);
  let protocolVersion;
  try {
    const response = await (options.fetch ?? globalThis.fetch)(`${connectorUrl}/__verity/ready`, {
      signal: globalThis.AbortSignal.timeout(options.connectorTimeoutMs ?? 2_000),
      redirect: 'error',
    });
    const body = response.ok ? JSON.parse(await response.text()) : undefined;
    if (body?.ready === true) protocolVersion = body.protocolVersion;
  } catch {
    // Unreachable or not JSON: the same refusal as an older connector.
  }
  if (
    typeof protocolVersion !== 'number' ||
    protocolVersion < EGRESS_PROXY_CONNECTOR_PROTOCOL_VERSION
  )
    throw new Error(EGRESS_PROXY_UNAVAILABLE_ERROR);
  const ca = await readFile(caFile, 'utf8').catch(() => '');
  if (!PEM_CERTIFICATE.test(ca)) throw new Error(EGRESS_PROXY_UNAVAILABLE_ERROR);
  let bundleFile;
  try {
    bundleFile = await writeCaBundle(ca, options);
  } catch {
    // An errno here would carry a path; the refusal says enough.
    throw new Error(EGRESS_PROXY_UNAVAILABLE_ERROR);
  }
  return { proxyUrl: connectorUrl, caFile, bundleFile };
}

/**
 * `SSL_CERT_FILE` replaces the trust store of OpenSSL-based tools instead of adding to
 * it, so it gets the system roots and the project CA together; otherwise every host
 * the connector sends direct would fail verification. The bundle holds only public
 * certificates. It is rewritten through a rename on every run, so concurrent runs and
 * a rotated CA never see a half-written file, and it lives in the root-owned 0711
 * secret directory, where the run can read it by name but nobody else can replace it.
 */
async function writeCaBundle(ca, options) {
  let roots;
  for (const path of options.systemCaBundles ?? SYSTEM_CA_BUNDLES) {
    roots = await readFile(path, 'utf8').catch(() => undefined);
    if (roots !== undefined && PEM_CERTIFICATE.test(roots)) break;
    roots = undefined;
  }
  if (roots === undefined) throw new Error('no system CA bundle');
  const bundle = `${certificates(roots)}\n${certificates(ca)}\n`;
  if (Buffer.byteLength(bundle) > MAX_BUNDLE_BYTES) throw new Error('CA bundle too large');
  const root = options.secretDir ?? TRUSTED_CLI_SECRET_DIR;
  // Prepared exactly as `materializeTrustedCliSecrets` prepares it for file secrets.
  await mkdir(root, { recursive: true, mode: 0o711 });
  await chmod(root, 0o711);
  const bundleFile = join(root, 'egress-ca-bundle.pem');
  const temporary = join(root, `.egress-ca-bundle.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, bundle, { mode: 0o644, flag: 'wx' });
    await chmod(temporary, 0o644);
    await rename(temporary, bundleFile);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  return bundleFile;
}

/**
 * The environment a placeholder run gets on top of its fixed launch environment.
 * Only HTTPS goes through the connector: it tunnels CONNECT, and plain HTTP to it would
 * reach the model-egress forwarder instead. Loopback stays direct so local services
 * keep working, and the connector refuses loopback tunnels anyway.
 */
export function trustedCliEgressProxyEnv(proxy) {
  const noProxy = 'localhost,127.0.0.1,::1';
  return {
    HTTPS_PROXY: proxy.proxyUrl,
    https_proxy: proxy.proxyUrl,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
    // Without it Node's own `https` and `fetch` ignore the proxy variables.
    NODE_USE_ENV_PROXY: '1',
    // The bundle, not the container's CA file: the broker reads that one as root, and
    // Node silently ignores an extra CA file the process itself cannot read.
    NODE_EXTRA_CA_CERTS: proxy.bundleFile,
    SSL_CERT_FILE: proxy.bundleFile,
    // Python `requests` reads its own variable and otherwise trusts only `certifi`.
    REQUESTS_CA_BUNDLE: proxy.bundleFile,
    CURL_CA_BUNDLE: proxy.bundleFile,
  };
}
