import { createHash } from 'node:crypto';
import { Agent, request as httpsRequest } from 'node:https';
import { setTimeout } from 'node:timers/promises';
import {
  MAX_REMOTE_CATALOG_BYTES,
  MAX_REMOTE_OBJECT_BYTES,
  REMOTE_BACKUP_PATH,
  RemoteBackupError,
  commitAnswerSchema,
  missingAnswerSchema,
  objectIdSchema,
  remoteErrorCode,
  remoteIdSchema,
  repositoryAnswerSchema,
  type CommitAnswer,
  type CommitRequest,
  type RepositoryAnswer,
} from './contract.js';

export const UPLOAD_CONCURRENCY = 4;
/** With waits of 1 and 4 seconds in between. */
const ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 2 * 60 * 1000;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const TOKEN_MARGIN_MS = 60 * 1000;

/** Issued over the control connection for one repository; the subscription key stays there. */
export interface RemoteBackupGrant {
  origin: string;
  token: string;
  expiresAt: number;
}
export interface RemoteBackupClientOptions {
  repositoryId: string;
  grant: (signal: AbortSignal) => Promise<RemoteBackupGrant>;
  /** A private CA and a shorter wait, for tests. */
  ca?: string | Buffer;
  retryDelayMs?: number;
}

interface Answer {
  status: number;
  body: Buffer;
}

/** Only this library-independent digest decides whether an object is the one asked for. */
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export class RemoteBackupClient {
  private readonly agent: Agent;
  private current: RemoteBackupGrant | undefined;
  private requested: Promise<RemoteBackupGrant> | undefined;
  constructor(private readonly options: RemoteBackupClientOptions) {
    remoteIdSchema.parse(options.repositoryId);
    // Offering one group makes a peer without it fail the handshake: there is no session
    // to fall back to, and nothing to check afterwards.
    this.agent = new Agent({
      keepAlive: true,
      maxSockets: UPLOAD_CONCURRENCY,
      minVersion: 'TLSv1.3',
      ecdhCurve: 'X25519MLKEM768',
      ...(options.ca === undefined ? {} : { ca: options.ca }),
    });
  }
  close(): void {
    this.agent.destroy();
  }

  async repository(signal: AbortSignal): Promise<RepositoryAnswer> {
    return this.json('GET', '', signal, repositoryAnswerSchema);
  }
  /** Which of these the service does not hold yet; answers outside the question are refused. */
  async missing(ids: string[], signal: AbortSignal): Promise<Set<string>> {
    const { missing } = await this.json('POST', '/objects/missing', signal, missingAnswerSchema, {
      ids,
    });
    const asked = new Set(ids);
    if (missing.some((id) => !asked.has(id))) throw new RemoteBackupError('invalid_answer');
    return new Set(missing);
  }
  async putObject(id: string, bytes: Uint8Array, signal: AbortSignal): Promise<void> {
    if (digest(bytes) !== id || bytes.byteLength > MAX_REMOTE_OBJECT_BYTES)
      throw new Error('Remote backup object mismatch');
    await this.send('PUT', `/objects/${id}`, signal, bytes);
  }
  async getObject(id: string, signal: AbortSignal): Promise<Buffer> {
    objectIdSchema.parse(id);
    const { body } = await this.send(
      'GET',
      `/objects/${id}`,
      signal,
      undefined,
      MAX_REMOTE_OBJECT_BYTES,
    );
    if (digest(body) !== id) throw new RemoteBackupError('invalid_answer');
    return body;
  }
  async putReferences(
    entry: string,
    part: number,
    ids: Uint8Array,
    signal: AbortSignal,
  ): Promise<void> {
    await this.send('PUT', `/entries/${entry}/references/${String(part)}`, signal, ids);
  }
  async putCatalog(entry: string, bytes: Uint8Array, signal: AbortSignal): Promise<void> {
    await this.send('PUT', `/entries/${entry}/catalog`, signal, bytes);
  }
  async getCatalog(entry: string, signal: AbortSignal): Promise<Buffer> {
    remoteIdSchema.parse(entry);
    return (
      await this.send(
        'GET',
        `/entries/${entry}/catalog`,
        signal,
        undefined,
        MAX_REMOTE_CATALOG_BYTES,
      )
    ).body;
  }
  /** Makes the entry visible. Repeating it with the same content returns the same answer. */
  async commit(entry: string, body: CommitRequest, signal: AbortSignal): Promise<CommitAnswer> {
    return this.json('POST', `/entries/${entry}/commit`, signal, commitAnswerSchema, body);
  }

  private async json<T>(
    method: string,
    path: string,
    signal: AbortSignal,
    schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } },
    body?: object,
  ): Promise<T> {
    const answer = await this.send(
      method,
      path,
      signal,
      body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
      MAX_JSON_BYTES,
      'application/json',
    );
    const parsed = schema.safeParse(parseJson(answer.body));
    if (!parsed.success) throw new RemoteBackupError('invalid_answer');
    return parsed.data;
  }

  private async send(
    method: string,
    path: string,
    signal: AbortSignal,
    body?: Uint8Array,
    limit = 65536,
    type = 'application/octet-stream',
  ): Promise<Answer> {
    let refused: string | undefined;
    for (let attempt = 0; ; attempt++) {
      const grant = await this.grant(signal, refused);
      const answer = await this.persist(signal, () =>
        this.exchange(grant, method, path, signal, body, limit, type),
      );
      if (answer.status >= 200 && answer.status < 300) return answer;
      const code = remoteErrorCode(parseJson(answer.body), answer.status);
      // A token can lapse during a long upload; the next one settles whether it is more.
      if (code !== 'unauthorized' || attempt > 0) throw new RemoteBackupError(code);
      refused = grant.token;
    }
  }

  /** Every request can be repeated, so one lost connection does not end a long upload. */
  private async persist(signal: AbortSignal, exchange: () => Promise<Answer>): Promise<Answer> {
    for (let attempt = 1; ; attempt++) {
      const answer = await exchange().catch((error: unknown) => {
        const lost = error instanceof RemoteBackupError && error.code === 'unreachable';
        if (!lost || attempt >= ATTEMPTS) throw error;
        return undefined;
      });
      if (answer && (![429, 502, 503, 504].includes(answer.status) || attempt >= ATTEMPTS))
        return answer;
      await setTimeout((this.options.retryDelayMs ?? 1000) * 4 ** (attempt - 1), undefined, {
        signal,
      });
    }
  }

  /** Parallel requests share one token request, also after a refused token. */
  private async grant(signal: AbortSignal, refused?: string): Promise<RemoteBackupGrant> {
    const { current } = this;
    if (current && current.token !== refused && current.expiresAt - TOKEN_MARGIN_MS > Date.now())
      return current;
    this.requested ??= this.options
      .grant(signal)
      .then((grant) => {
        const url = new URL(grant.origin);
        if (url.protocol !== 'https:' || url.origin !== grant.origin)
          throw new RemoteBackupError('invalid_answer');
        this.current = grant;
        return grant;
      })
      .finally(() => {
        this.requested = undefined;
      });
    return this.requested;
  }

  private exchange(
    grant: RemoteBackupGrant,
    method: string,
    path: string,
    signal: AbortSignal,
    body: Uint8Array | undefined,
    limit: number,
    type: string,
  ): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const fail = (error: unknown) => {
        if (signal.aborted) return reject(abortReason(signal));
        if (error instanceof RemoteBackupError) return reject(error);
        reject(new RemoteBackupError(transportCode(error), { cause: error }));
      };
      const request = httpsRequest(
        `${grant.origin}${REMOTE_BACKUP_PATH}/repositories/${this.options.repositoryId}${path}`,
        {
          method,
          agent: this.agent,
          signal,
          timeout: REQUEST_TIMEOUT_MS,
          headers: {
            authorization: `Bearer ${grant.token}`,
            ...(body === undefined
              ? {}
              : { 'content-type': type, 'content-length': body.byteLength }),
          },
        },
        (response) => {
          const parts: Buffer[] = [];
          let size = 0;
          response.on('data', (part: Buffer) => {
            size += part.length;
            if (size > limit) response.destroy(new RemoteBackupError('invalid_answer'));
            else parts.push(part);
          });
          response.on('error', fail);
          response.on('end', () =>
            resolve({ status: response.statusCode ?? 0, body: Buffer.concat(parts, size) }),
          );
        },
      );
      request.on('timeout', () => request.destroy(new RemoteBackupError('unreachable')));
      request.on('error', fail);
      request.end(body);
    });
  }
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('Remote backup aborted');
}
function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
}
/** TLS failures are configuration problems a retry does not fix; the rest is the network. */
function transportCode(error: unknown): 'insecure_transport' | 'unreachable' {
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? '';
  return /^(ERR_SSL|ERR_TLS|EPROTO|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_)/.test(code)
    ? 'insecure_transport'
    : 'unreachable';
}
