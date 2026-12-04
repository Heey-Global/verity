import { createConnection, createServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';

import { z } from 'zod';

import { BrokeredJwtError } from './brokered-jwt.js';
import { closeUnixServer, listenUnix, prepareControlSocketPath } from './control-socket.js';
import {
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
/** How long the Safe holds a built credential while the Server commits the approval. */
const DECISION_TIMEOUT_MS = 30_000;
const JWT_MESSAGE = /^[A-Za-z0-9 _.,:;()'`/-]{1,300}$/u;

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
    kind: z.enum(['rejected', 'jwt']),
    message: z.string().regex(JWT_MESSAGE).optional(),
  })
  .strict();

/** Where one referenced secret is read from, with the person's Doppler token. */
export type SecretHttpSource = z.infer<typeof secretSourceSchema>;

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
  resolveSecret?: (source: SecretHttpSource & { projectId: string }) => Promise<Uint8Array>;
  /** Test seam; production uses the guarded HTTPS transport. */
  transport?: RestrictedHttpJsonTransport;
}): Promise<SecretHttpServer> {
  const resolveSecret =
    options.resolveSecret ??
    ((source) =>
      resolveDopplerProjectSecret({
        projectId: source.projectId,
        dopplerProject: source.dopplerProject,
        dopplerConfig: source.dopplerConfig,
        secretName: source.secretName,
        token: Buffer.from(source.token, 'utf8'),
      }));
  const transport = options.transport ?? createNodeRestrictedHttpJsonTransport();
  await prepareControlSocketPath({
    socketPath: options.socketPath,
    label: 'Secret HTTP',
    probe: { type: 'probe' },
  });
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    void serveConnection(socket, resolveSecret, transport);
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

async function serveConnection(
  socket: Socket,
  resolveSecret: (source: SecretHttpSource & { projectId: string }) => Promise<Uint8Array>,
  transport: RestrictedHttpJsonTransport,
): Promise<void> {
  const frames = frameReader(socket);
  const aborted = new AbortController();
  socket.once('close', () => aborted.abort());
  try {
    const parsed = useHttpFrameSchema.safeParse(
      await withTimeout(frames.next(), REQUEST_FRAME_TIMEOUT_MS),
    );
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
        return resolveSecret({ ...source, projectId: frame.projectId });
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
    writeFrame(
      socket,
      error instanceof BrokeredJwtError && JWT_MESSAGE.test(error.message)
        ? { type: 'error', kind: 'jwt', message: error.message }
        : { type: 'error', kind: 'rejected' },
      true,
    );
  }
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
        error.code === 'ENOENT' || error.code === 'ECONNREFUSED' || error.code === 'ENOTSOCK'
          ? new SecretSafeUnavailableError()
          : new RestrictedHttpJsonRejectedError(),
      );
    };
    socket.once('error', onError);
  });
}
