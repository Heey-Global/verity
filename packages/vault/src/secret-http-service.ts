import { createConnection, createServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';

import { z } from 'zod';

import { BrokeredJwtError } from './brokered-jwt.js';
import { closeUnixServer, listenUnix, prepareControlSocketPath } from './control-socket.js';
import {
  DOPPLER_SECRET_RESOLUTION_PHASES,
  DopplerSecretResolutionError,
  resolveDopplerProjectSecret,
} from './doppler-secret-download.js';
import {
  createNodeRestrictedHttpJsonTransport,
  createRestrictedHttpJsonConnector,
  restrictedHttpRequestHash,
  RestrictedHttpJsonRejectedError,
  type RestrictedHttpJsonResult,
  type RestrictedHttpJsonTransport,
} from './restricted-http-json-connector.js';

/**
 * Brokered HTTP delivery in the Safe service (ADR 0034, rollout step 2).
 *
 * The Server sends one `use-http` frame: the request, the project, and for every secret
 * reference the Doppler config and the person's decrypted Doppler token. The Safe fetches
 * the values, builds the credential header or signs the JWT, and resolves the destination.
 * Only once every address passed the internal-address check does it send `ready`. The
 * Server then commits the one-time approval and rechecks the session's authority, and
 * answers `proceed` or `refuse`. The Safe connects to the checked addresses, redacts the
 * response and returns it. Closing the connection at any point aborts the request.
 *
 * The approval stays in the Server, so a Doppler or DNS failure still leaves it unused,
 * and a retired session still stops a request in flight. The secret values never reach
 * the Server on this path.
 *
 * The same socket serves two more dialogues. `release` fetches one value for the trusted
 * CLI and managed dev servers, whose values have to pass through the Server into the
 * sandbox; Doppler failures come back with their phase, so the agent still learns why.
 * `status` lists the operations this Safe offers, so a Server can refuse clearly instead
 * of sending work to a gateway from an older release.
 *
 * The socket lives next to the gateway control socket, on the volume only the two
 * containers mount. Each connection is independent, so a slow upstream cannot hold up
 * gateway configuration, which is serialized on the control socket.
 */

export const SECRET_HTTP_SOCKET_NAME = 'secret-http.sock';
const FRAME_BYTES = 1024 * 1024;
const REQUEST_FRAME_TIMEOUT_MS = 5_000;
/** Covers three Doppler attempts, the DNS answer, the approval and the 15 s upstream call. */
const CLIENT_TIMEOUT_MS = 120_000;
const MAX_CONNECTIONS = 32;
/**
 * Every Doppler download of one connection shares this budget: a JWT can read four values,
 * each allowed three 15 s attempts, which alone would outlast the Server's wait. The budget
 * starts at connect and still covers one download's full retry schedule (about 46 s). With
 * the 30 s decision window and the 15 s upstream call it stays inside the Server's 120 s,
 * so the Safe ends a slow Doppler itself before the Server gives up: as a Doppler timeout on
 * `release`, and as a rejection on brokered HTTP, which reports every resolution failure so.
 */
const RESOLUTION_BUDGET_MS = 60_000;
/** How long the Safe holds a built credential while the Server commits the approval. */
const DECISION_TIMEOUT_MS = 30_000;
const JWT_MESSAGE = /^[A-Za-z0-9 _.,:;()'`/-]{1,300}$/u;
/** A released value, base64-encoded, stays well inside one frame. */
const RELEASE_VALUE_BYTES = 512 * 1024;
const PROJECT_CONFIGURATION = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}@v[1-9]\d{0,15}$/u;

/** What this Safe offers; a Server checks the operation it needs before decrypting anything. */
const SECRET_SAFE_OPERATIONS = ['use-http', 'release'] as const;
export type SecretSafeOperation = (typeof SECRET_SAFE_OPERATIONS)[number];

/** The Safe's fixed limits; the Server cannot widen them. */
const PROFILE = {
  timeoutMs: 15_000,
  maxRequestBytes: 65_536,
  maxResponseBytes: 65_536,
} as const;

/** The socket path of brokered HTTP delivery, beside the gateway control socket. */
export function secretHttpSocketPath(controlSocketPath: string): string {
  return join(dirname(controlSocketPath), SECRET_HTTP_SOCKET_NAME);
}

const nameSchema = z.string().min(1).max(256);
const secretSourceSchema = z
  .object({
    reference: nameSchema,
    dopplerProject: nameSchema,
    dopplerConfig: nameSchema,
    secretName: nameSchema,
    token: z.string().min(1).max(4096),
  })
  .strict();
const useHttpFrameSchema = z
  .object({
    type: z.literal('use-http'),
    version: z.literal(1),
    projectId: nameSchema,
    request: z.unknown(),
    secrets: z.array(secretSourceSchema).min(1).max(8),
  })
  .strict();
const statusRequestSchema = z.object({ type: z.literal('status') }).strict();
const statusFrameSchema = z
  .object({ type: z.literal('status'), operations: z.array(z.string().max(64)).max(32) })
  .strict();
const releaseFrameSchema = z
  .object({
    type: z.literal('release'),
    version: z.literal(1),
    projectId: nameSchema,
    source: secretSourceSchema.omit({ reference: true }),
  })
  .strict();
const valueFrameSchema = z
  .object({
    type: z.literal('value'),
    value: z
      .base64()
      .min(1)
      .max(Math.ceil(RELEASE_VALUE_BYTES / 3) * 4),
  })
  .strict();
const readyFrameSchema = z
  .object({ type: z.literal('ready'), requestHash: z.string().regex(/^[0-9a-f]{64}$/u) })
  .strict();
const decisionFrameSchema = z.object({ type: z.enum(['proceed', 'refuse']) }).strict();
const resultFrameSchema = z
  .object({
    type: z.literal('result'),
    status: z.number().int().min(100).max(599),
    body: z.unknown(),
    truncated: z.literal(true).optional(),
    note: z.enum(['body withheld (undecodable)', 'body withheld (truncated)']).optional(),
  })
  .strict();
const errorFrameSchema = z
  .object({
    type: z.literal('error'),
    kind: z.enum(['rejected', 'jwt', 'doppler']),
    message: z.string().regex(JWT_MESSAGE).optional(),
    phase: z.enum(DOPPLER_SECRET_RESOLUTION_PHASES).optional(),
    httpStatus: z.number().int().min(100).max(599).optional(),
    projectConfiguration: z.string().regex(PROJECT_CONFIGURATION).optional(),
  })
  .strict();

/** Where one referenced secret is read from, with the person's Doppler token. */
export type SecretHttpSource = z.infer<typeof secretSourceSchema>;
/** One value to release: a {@link SecretHttpSource} without the request's reference. */
export type SecretReleaseSource = Omit<SecretHttpSource, 'reference'>;
/** `signal` fires when the connection's resolution budget runs out or the Server leaves. */
type SafeSecretResolver = (
  source: SecretReleaseSource & { projectId: string },
  signal: AbortSignal,
) => Promise<Uint8Array>;

/**
 * The Safe service cannot be reached on its socket: the gateway container is down, or it
 * predates brokered HTTP delivery. The Server never falls back to resolving values itself.
 */
export class SecretSafeUnavailableError extends DopplerSecretResolutionError {
  constructor() {
    super(
      'Secret resolution failed during Secret Safe connection. No secret value was exposed.',
      'Secret Safe connection',
    );
    this.name = 'SecretSafeUnavailableError';
  }
}

/**
 * The Safe answers, but does not offer the operation: its gateway container is from an
 * older release than the Server. Reported like an unreachable Safe, so nothing falls back.
 */
export class SecretSafeOutdatedError extends SecretSafeUnavailableError {
  constructor(readonly operation: SecretSafeOperation) {
    super();
    this.name = 'SecretSafeOutdatedError';
  }
}

/** Reads consecutive newline-delimited JSON frames from one socket. */
function frameReader(socket: Socket): { next(): Promise<unknown> } {
  let buffered = Buffer.alloc(0);
  let ended: Error | undefined;
  let waiting: { resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined;
  const settle = (): void => {
    if (waiting === undefined) return;
    const newline = buffered.indexOf(0x0a);
    if (newline >= 0) {
      const frame = buffered.subarray(0, newline).toString('utf8');
      buffered = buffered.subarray(newline + 1);
      const { resolve, reject } = waiting;
      waiting = undefined;
      try {
        resolve(JSON.parse(frame) as unknown);
      } catch {
        reject(new RestrictedHttpJsonRejectedError());
      }
      return;
    }
    if (ended !== undefined) {
      const { reject } = waiting;
      waiting = undefined;
      reject(ended);
    }
  };
  socket.on('data', (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    if (buffered.length > FRAME_BYTES) {
      ended = new RestrictedHttpJsonRejectedError();
      socket.destroy();
    }
    settle();
  });
  const end = (): void => {
    ended ??= new RestrictedHttpJsonRejectedError();
    settle();
  };
  socket.once('end', end);
  socket.once('close', end);
  socket.on('error', end);
  return {
    next: () =>
      new Promise((resolve, reject) => {
        waiting = { resolve, reject };
        settle();
      }),
  };
}

function writeFrame(socket: Socket, value: unknown, last = false): void {
  if (socket.destroyed || socket.writableEnded) return;
  const line = `${JSON.stringify(value)}\n`;
  if (last) socket.end(line);
  else socket.write(line);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new RestrictedHttpJsonRejectedError()), timeoutMs);
      timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

export interface SecretHttpServer {
  close(): Promise<void>;
}

/** The Safe side: serves `use-http` dialogues on a `0600` Unix socket. */
export async function startSecretHttpServer(options: {
  socketPath: string;
  /** Test seam; production fetches from Doppler. */
  resolveSecret?: SafeSecretResolver;
  /** Test seam; production uses the guarded HTTPS transport. */
  transport?: RestrictedHttpJsonTransport;
  /** Test seam for the shared Doppler budget of one connection. */
  resolutionBudgetMs?: number;
}): Promise<SecretHttpServer> {
  const resolutionBudgetMs = options.resolutionBudgetMs ?? RESOLUTION_BUDGET_MS;
  const resolveSecret: SafeSecretResolver =
    options.resolveSecret ??
    ((source, signal) =>
      resolveDopplerProjectSecret({
        projectId: source.projectId,
        dopplerProject: source.dopplerProject,
        dopplerConfig: source.dopplerConfig,
        secretName: source.secretName,
        token: Buffer.from(source.token, 'utf8'),
        signal,
      }));
  const transport = options.transport ?? createNodeRestrictedHttpJsonTransport();
  await prepareControlSocketPath({
    socketPath: options.socketPath,
    label: 'Secret HTTP',
    probe: { type: 'status' },
  });
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    void serveConnection(socket, resolveSecret, transport, resolutionBudgetMs);
  });
  server.maxConnections = MAX_CONNECTIONS;
  await listenUnix(server, options.socketPath);
  return {
    async close(): Promise<void> {
      const closed = closeUnixServer(server);
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}

/** The error frame for a failure; only validated, value-free fields leave the Safe. */
function errorFrame(error: unknown): z.infer<typeof errorFrameSchema> {
  if (error instanceof BrokeredJwtError && JWT_MESSAGE.test(error.message)) {
    return { type: 'error', kind: 'jwt', message: error.message };
  }
  if (error instanceof DopplerSecretResolutionError) {
    const frame = errorFrameSchema.safeParse({
      type: 'error',
      kind: 'doppler',
      phase: error.phase,
      httpStatus: error.httpStatus,
      projectConfiguration: error.projectConfiguration,
    });
    if (frame.success) return frame.data;
  }
  return { type: 'error', kind: 'rejected' };
}

async function serveRelease(
  socket: Socket,
  frame: z.infer<typeof releaseFrameSchema>,
  resolveSecret: SafeSecretResolver,
  resolution: AbortSignal,
): Promise<void> {
  let value: Uint8Array | undefined;
  try {
    value = await resolveSecret({ ...frame.source, projectId: frame.projectId }, resolution);
    if (value.length === 0 || value.length > RELEASE_VALUE_BYTES) {
      throw new RestrictedHttpJsonRejectedError();
    }
    // A view, not `Buffer.from(value)`: a copy could land in Node's shared pool, where
    // the wipe below would not reach it.
    const view = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    writeFrame(socket, { type: 'value', value: view.toString('base64') }, true);
  } finally {
    value?.fill(0);
  }
}

async function serveConnection(
  socket: Socket,
  resolveSecret: SafeSecretResolver,
  transport: RestrictedHttpJsonTransport,
  resolutionBudgetMs: number,
): Promise<void> {
  const frames = frameReader(socket);
  const aborted = new AbortController();
  socket.once('close', () => aborted.abort());
  // Created per connection, so the budget starts when the Server connects.
  const resolution = AbortSignal.any([aborted.signal, AbortSignal.timeout(resolutionBudgetMs)]);
  try {
    const first = await withTimeout(frames.next(), REQUEST_FRAME_TIMEOUT_MS);
    if (statusRequestSchema.safeParse(first).success) {
      writeFrame(socket, { type: 'status', operations: [...SECRET_SAFE_OPERATIONS] }, true);
      return;
    }
    const release = releaseFrameSchema.safeParse(first);
    if (release.success) {
      await serveRelease(socket, release.data, resolveSecret, resolution);
      return;
    }
    const parsed = useHttpFrameSchema.safeParse(first);
    if (!parsed.success) throw new RestrictedHttpJsonRejectedError();
    const frame = parsed.data;
    const sources = new Map(frame.secrets.map((source) => [source.reference, source]));
    const connector = createRestrictedHttpJsonConnector({
      profile: {
        id: 'project-http',
        projectId: frame.projectId,
        secretPolicy: { mode: 'per-request-approval' },
        ...PROFILE,
      },
      resolveSecret: async (reference) => {
        const source = sources.get(reference);
        if (source === undefined) throw new RestrictedHttpJsonRejectedError();
        return resolveSecret({ ...source, projectId: frame.projectId }, resolution);
      },
      // Called by the transport after the address check, right before connecting.
      consumeApproval: async (requestHash) => {
        writeFrame(socket, { type: 'ready', requestHash });
        const decision = decisionFrameSchema.safeParse(
          await withTimeout(frames.next(), DECISION_TIMEOUT_MS),
        );
        return decision.success && decision.data.type === 'proceed';
      },
      transport: (request) =>
        transport({
          ...request,
          signal:
            request.signal === undefined
              ? aborted.signal
              : AbortSignal.any([request.signal, aborted.signal]),
        }),
    });
    const result = await connector.execute(frame.request);
    writeFrame(socket, { type: 'result', ...result }, true);
  } catch (error) {
    writeFrame(socket, errorFrame(error), true);
  }
}

/** Sends one frame and reads the single answer; any transport failure throws `failure()`. */
async function exchange(
  socketPath: string,
  frame: unknown,
  options: { timeoutMs: number; signal?: AbortSignal | undefined; failure: () => Error },
): Promise<unknown> {
  const socket = await connect(socketPath);
  const abort = (): void => {
    socket.destroy();
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    if (options.signal?.aborted === true) throw options.failure();
    const frames = frameReader(socket);
    writeFrame(socket, frame);
    return await withTimeout(frames.next(), options.timeoutMs);
  } catch {
    throw options.failure();
  } finally {
    options.signal?.removeEventListener('abort', abort);
    socket.destroy();
  }
}

/**
 * Asks the Safe whether it offers `operation`. Throws {@link SecretSafeUnavailableError}
 * when it cannot be reached and {@link SecretSafeOutdatedError} when it answers without
 * offering it. Call this before decrypting anything the operation would need.
 */
export async function assertSecretSafeOperation(
  socketPath: string,
  operation: SecretSafeOperation,
  options: { timeoutMs?: number } = {},
): Promise<void> {
  const answer = await exchange(
    socketPath,
    { type: 'status' },
    {
      timeoutMs: options.timeoutMs ?? REQUEST_FRAME_TIMEOUT_MS,
      failure: () => new SecretSafeUnavailableError(),
    },
  );
  const status = statusFrameSchema.safeParse(answer);
  // A Safe that predates `status` answers it with a rejection.
  if (!status.success || !status.data.operations.includes(operation)) {
    throw new SecretSafeOutdatedError(operation);
  }
}

/**
 * Fetches one value through the Safe for delivery into a sandbox (trusted CLI, managed dev
 * server). Doppler failures surface as {@link DopplerSecretResolutionError} with the phase
 * the Safe reported; the caller owns and wipes the returned buffer.
 */
export async function releaseSecretValue(options: {
  socketPath: string;
  projectId: string;
  source: SecretReleaseSource;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<Uint8Array> {
  const generic = (): DopplerSecretResolutionError =>
    new DopplerSecretResolutionError('Secret resolution failed. No secret value was exposed.');
  // A Safe that drops the connection or never answers is reported like an unreachable one,
  // so the operator learns to look at the gateway rather than at Doppler.
  const answer = await exchange(
    options.socketPath,
    { type: 'release', version: 1, projectId: options.projectId, source: options.source },
    {
      timeoutMs: options.timeoutMs ?? CLIENT_TIMEOUT_MS,
      signal: options.signal,
      failure: () => new SecretSafeUnavailableError(),
    },
  );
  const value = valueFrameSchema.safeParse(answer);
  if (value.success) return Buffer.from(value.data.value, 'base64');
  const failure = errorFrameSchema.safeParse(answer);
  if (failure.success && failure.data.kind === 'doppler' && failure.data.phase !== undefined) {
    const { phase, httpStatus, projectConfiguration } = failure.data;
    const status = httpStatus === undefined ? '' : ` (HTTP ${String(httpStatus)})`;
    const configuration =
      projectConfiguration === undefined
        ? ''
        : `, project configuration \`${projectConfiguration}\``;
    throw new DopplerSecretResolutionError(
      `Secret resolution failed during ${phase}${status}${configuration}. No secret value was exposed.`,
      phase,
      httpStatus,
      projectConfiguration,
    );
  }
  throw generic();
}

/**
 * The Server side of one brokered HTTP call. `authorize` runs when the Safe is ready to
 * connect; it commits the approval and returns whether the request may proceed. Failures
 * surface as the errors the in-process connector raised: a rejection, a JWT key mismatch,
 * or {@link SecretSafeUnavailableError} when the Safe cannot be reached at all.
 */
export async function useSecretHttp(options: {
  socketPath: string;
  projectId: string;
  request: unknown;
  secrets: readonly SecretHttpSource[];
  authorize: (requestHash: string) => Promise<boolean>;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<RestrictedHttpJsonResult> {
  const expectedHash = restrictedHttpRequestHash(options.request);
  const socket = await connect(options.socketPath);
  const frames = frameReader(socket);
  const abort = (): void => {
    socket.destroy();
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    if (options.signal?.aborted === true) throw new RestrictedHttpJsonRejectedError();
    return await withTimeout(
      (async () => {
        writeFrame(socket, {
          type: 'use-http',
          version: 1,
          projectId: options.projectId,
          request: options.request,
          secrets: options.secrets,
        });
        let frame = await frames.next();
        const ready = readyFrameSchema.safeParse(frame);
        // A result is accepted only after this side sent `proceed`: the approval is the
        // Server's to commit, and a Safe that skipped asking for it gets nothing through.
        let proceeded = false;
        if (ready.success) {
          try {
            proceeded =
              ready.data.requestHash === expectedHash &&
              options.signal?.aborted !== true &&
              !socket.destroyed &&
              (await options.authorize(expectedHash));
          } finally {
            writeFrame(socket, { type: proceeded ? 'proceed' : 'refuse' });
          }
          if (!proceeded) throw new RestrictedHttpJsonRejectedError();
          frame = await frames.next();
        }
        const result = resultFrameSchema.safeParse(frame);
        if (result.success && proceeded) {
          const { status, body, truncated, note } = result.data;
          return {
            status,
            body,
            ...(truncated === undefined ? {} : { truncated }),
            ...(note === undefined ? {} : { note }),
          };
        }
        const failure = errorFrameSchema.safeParse(frame);
        if (failure.success && failure.data.kind === 'jwt' && failure.data.message !== undefined) {
          throw new BrokeredJwtError(failure.data.message);
        }
        throw new RestrictedHttpJsonRejectedError();
      })(),
      options.timeoutMs ?? CLIENT_TIMEOUT_MS,
    );
  } catch (error) {
    if (error instanceof BrokeredJwtError) throw error;
    throw new RestrictedHttpJsonRejectedError();
  } finally {
    options.signal?.removeEventListener('abort', abort);
    socket.destroy();
  }
}

function connect(socketPath: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    socket.once('connect', () => {
      socket.off('error', onError);
      resolve(socket);
    });
    const onError = (error: NodeJS.ErrnoException): void => {
      socket.destroy();
      reject(
        ['ENOENT', 'ECONNREFUSED', 'ENOTSOCK', 'EACCES', 'EPERM'].includes(error.code ?? '')
          ? new SecretSafeUnavailableError()
          : new RestrictedHttpJsonRejectedError(),
      );
    };
    socket.once('error', onError);
  });
}
