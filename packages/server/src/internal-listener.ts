import { projectSocketBindingName } from './project-relay-identity.js';
export { projectSocketBindingName } from './project-relay-identity.js';
import {
  chmodSync,
  chownSync,
  linkSync,
  lstatSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  type Stats,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import { createConnection, type Socket } from 'node:net';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { BrokeredForgeProxy } from './brokered-forge-proxy.js';

/**
 * Network-level isolation for the `/internal/*` control-plane routes (audit H1
 * follow-up). The commit-signing broker (`POST /internal/git/sign`) is protected
 * by a broker token, but it rode the SAME Fastify listener as the operator API —
 * so on a LAN-published deployment it was technically answerable from the LAN
 * (token-gated, but reachable). This module lets Verity serve `/internal/*` on a
 * SECOND, non-published HTTP listener that shares the Fastify request handler:
 * the public API port then 404s `/internal/*` (see `internalPathGuard` in
 * server.ts), and the broker is reachable only container-to-container over the
 * internal Docker network. Opt-in via `VERITY_INTERNAL_PORT`.
 */

// Marker stamped on every socket the internal listener accepts, so the origin
// guard can tell an internal connection from one that landed on the public API
// port. Symbol-keyed: it can't be forged from a header/query or collide with any
// real socket property — the only way to get it set is to connect to the internal
// listener, which is not published to the host.
const INTERNAL_SOCKET = Symbol('verityInternalSocket');
const INTERNAL_GENERATION_SIGNAL = Symbol('verityInternalGenerationSignal');

export interface InternalConnectionIdentity {
  readonly projectId: string;
  /** The person whose sandbox the socket belongs to (ADR 0023 §4). Every route
   *  acting for a person takes it from here, never from the request. */
  readonly userId: string;
  /** The project's original sandbox, which also serves work without a person. */
  readonly projectDefault: boolean;
  readonly containerGeneration: string;
}

/** A container generation of one sandbox. Generations are fresh per container, so
 *  this names a sandbox's relay, sockets and egress without naming its person. */
export type SandboxGenerationRef = Pick<
  InternalConnectionIdentity,
  'projectId' | 'containerGeneration'
>;

type InternalSocketTag = true | InternalConnectionIdentity;
type Taggable = Record<symbol, InternalSocketTag>;

/** Tag every socket this HTTP server accepts as internal. */
export function markInternalConnections(
  server: HttpServer,
  identity: InternalConnectionIdentity | undefined = undefined,
  generationSignal?: AbortSignal,
): void {
  server.on('connection', (socket) => {
    (socket as unknown as Taggable)[INTERNAL_SOCKET] = identity ?? true;
    if (generationSignal !== undefined)
      (socket as unknown as Record<symbol, AbortSignal>)[INTERNAL_GENERATION_SIGNAL] =
        generationSignal;
  });
}

/**
 * True iff `request` arrived on a socket accepted by the internal listener. Wired
 * as buildServer's `internalPathGuard` so `/internal/*` is reachable ONLY over the
 * internal (non-published) port, never the public/LAN-published API listener.
 */
export function requestArrivedInternally(request: FastifyRequest): boolean {
  return (request.raw.socket as unknown as Taggable)[INTERNAL_SOCKET] !== undefined;
}

/** Trusted project identity bound by a project-specific Unix listener. Headers,
 * query parameters and request bodies cannot set or override this value. */
export function internalConnectionIdentity(
  request: FastifyRequest,
): InternalConnectionIdentity | undefined {
  const tag = (request.raw.socket as unknown as Taggable)[INTERNAL_SOCKET];
  return tag === true ? undefined : tag;
}

/** Host-owned lifetime of this exact listener generation; requests cannot supply it. */
export function internalConnectionGenerationSignal(
  request: FastifyRequest,
): AbortSignal | undefined {
  return (request.raw.socket as unknown as Record<symbol, AbortSignal>)[INTERNAL_GENERATION_SIGNAL];
}

export interface InternalListener {
  /** The port actually bound (useful when starting on port 0 in tests). */
  readonly port: number;
  close(): Promise<void>;
}

export interface ProjectInternalUnixListener {
  readonly socketPath: string;
  readonly identity: InternalConnectionIdentity;
  close(): Promise<void>;
}

export interface ProjectInternalUnixListenerOptions {
  /** Existing, Verity-owned root under which the binding directory is derived. */
  readonly socketRoot: string;
  readonly identity: InternalConnectionIdentity;
  /** Verity-owned uid for the non-writable directory/socket owner. */
  readonly ownerUid: number;
  /** Dedicated relay group; group members may connect but cannot replace files. */
  readonly relayGid: number;
  readonly forgeProxy?: BrokeredForgeProxy | undefined;
}

/** Remove a socket path only while it still names the inode this lifecycle
 * bound. A successor may bind the same pathname between `server.close()` and
 * outgoing cleanup during an update handoff; path-only unlinking would delete
 * that successor's live socket. */
export function unlinkOwnedUnixSocket(
  socketPath: string,
  owner: Pick<Stats, 'dev' | 'ino' | 'ctimeMs'>,
): void {
  const quarantine = `${socketPath}.closing-${randomUUID()}`;
  try {
    // Rename first: unlike lstat-then-unlink, this atomically removes exactly one
    // directory entry. Verify the moved inode before deleting it, and restore a
    // successor entry if it was not ours.
    renameSync(socketPath, quarantine);
    const current = lstatSync(quarantine);
    if (
      current.isSocket() &&
      !current.isSymbolicLink() &&
      current.dev === owner.dev &&
      current.ino === owner.ino &&
      current.ctimeMs === owner.ctimeMs
    ) {
      unlinkSync(quarantine);
    } else {
      try {
        linkSync(quarantine, socketPath);
        unlinkSync(quarantine);
      } catch (error) {
        // A successor claimed the public path after the quarantine rename. Never
        // overwrite it; retain the displaced inode for manual recovery.
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Called by the relay itself, never forwarded for the Sandbox: the controlled DNS
 *  answerer's lookup under the project fence (socket identity only), which keeps
 *  Sandbox name lookups behind the answerer's own bounds. */
export const RELAY_ANSWERER_ROUTES: ReadonlySet<string> = new Set(['POST /internal/dns']);

/** Exported so the relay-drift test can hold the sidecar's forwarding allowlist to
 *  it: the relay is the only hop a Sandbox has to this socket. */
export const PROJECT_UDS_ROUTES: ReadonlySet<string> = new Set([
  'POST /internal/git/sign',
  'POST /internal/project/memory',
  // `verity-repo`: pull requests and issues through the project's code host.
  'POST /internal/project/repo',
  // `verity-code-review`: the Server's code review with its receipt (docs/code-review-receipts.md).
  'POST /internal/project/review',
  'POST /internal/package-install',
  'POST /internal/dependency-storage',
  'GET /internal/package-artifacts/*',
  'HEAD /internal/package-artifacts/*',
  'HEAD /internal/package-artifacts/authority',
  'POST /internal/package-artifacts/npm/-/npm/v1/security/advisories/bulk',
  // `verity-dev-server`: managed dev servers (concept 2.6), same capability as memory.
  'POST /internal/dev-servers',
  // The loopback MCP gateway (ADR 0014 D1). It rides the project-bound socket for the same
  // reason the others do: the project identity the handler binds its per-turn bearer to is
  // the one the connection proved, not one the request body could claim.
  'POST /internal/mcp',
  // The Streamable HTTP server-message stream, which this gateway does not offer. Admitted
  // only so the 405 that says so comes from the gateway route rather than from a route table
  // that would answer 404 — a difference the MCP client transport acts on.
  'GET /internal/mcp',
  'POST /internal/mcp-proxy',
  'GET /internal/mcp-proxy',
  'DELETE /internal/mcp-proxy',
  ...RELAY_ANSWERER_ROUTES,
]);

/**
 * Start an inactive-by-default, project-bound broker listener on a Unix socket.
 * The listener enforces its route set before Fastify sees the request; route
 * handlers independently bind the presented capability to `identity.projectId`.
 * Commit signing is admitted only with its project-scoped capability.
 */
export async function startProjectInternalUnixListener(
  app: FastifyInstance,
  options: ProjectInternalUnixListenerOptions,
): Promise<ProjectInternalUnixListener> {
  const { socketRoot, identity, ownerUid, relayGid } = options;
  if (identity.projectId.trim() === '' || identity.containerGeneration.trim() === '') {
    throw new Error('project Unix listener requires project and container-generation identity');
  }
  if (
    !Number.isSafeInteger(ownerUid) ||
    ownerUid < 0 ||
    !Number.isSafeInteger(relayGid) ||
    relayGid < 0
  ) {
    throw new Error('project Unix listener requires a valid owner uid and relay gid');
  }
  const rootStat = lstatSync(socketRoot);
  if (
    !rootStat.isDirectory() ||
    rootStat.isSymbolicLink() ||
    rootStat.uid !== ownerUid ||
    (rootStat.mode & 0o022) !== 0
  ) {
    throw new Error('project Unix listener requires a trusted Verity-owned socket root');
  }
  const socketDirectory = join(socketRoot, projectSocketBindingName(identity));
  let createdDirectory = false;
  try {
    mkdirSync(socketDirectory, { mode: 0o710 });
    createdDirectory = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  if (createdDirectory) {
    chownSync(socketDirectory, ownerUid, relayGid);
    chmodSync(socketDirectory, 0o710);
  } else {
    const directoryStat = lstatSync(socketDirectory);
    if (
      !directoryStat.isDirectory() ||
      directoryStat.isSymbolicLink() ||
      directoryStat.uid !== ownerUid ||
      directoryStat.gid !== relayGid ||
      (directoryStat.mode & 0o777) !== 0o710
    ) {
      throw new Error('project Unix listener refuses an untrusted existing project directory');
    }
  }

  const socketPath = join(socketDirectory, 'broker.sock');
  let existing: Stats | undefined;
  try {
    existing = lstatSync(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (existing !== undefined) {
    if (!existing.isSocket() || existing.isSymbolicLink()) {
      throw new Error('project Unix listener refuses a non-socket broker path');
    }
    if (await unixSocketAcceptsConnections(socketPath)) {
      throw new Error('project Unix listener socket is already active');
    }
    unlinkSync(socketPath);
  }

  const generation = new AbortController();
  const connections = new Set<Socket>();
  const server = createServer((req, res) => {
    const pathname = (req.url ?? '').split('?', 1)[0] ?? '';
    if (
      !PROJECT_UDS_ROUTES.has(`${req.method ?? ''} ${pathname}`) &&
      !(
        (req.method === 'GET' || req.method === 'HEAD') &&
        /^\/internal\/package-artifacts\/(?:npm|pypi\/simple|file)\/[^?#]+$/u.test(pathname)
      )
    ) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"not found"}');
      return;
    }
    app.routing(req, res);
  });
  server.on('connect', (request, socket, head) => {
    if (options.forgeProxy === undefined) socket.destroy();
    else options.forgeProxy.connect(request, socket, head, identity, generation.signal);
  });
  markInternalConnections(server, identity, generation.signal);
  server.on('connection', (socket) => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => reject(err);
    server.once('error', onError);
    server.listen(socketPath, () => {
      server.removeListener('error', onError);
      resolve();
    });
  });
  try {
    chownSync(socketPath, ownerUid, relayGid);
    chmodSync(socketPath, 0o660);
  } catch (error) {
    for (const socket of connections) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw error;
  }
  const boundSocket = lstatSync(socketPath);
  return {
    socketPath,
    identity,
    close: async () => {
      // Revoke upstream work before waiting for sockets or server teardown.
      generation.abort(new Error('Project listener generation retired'));
      for (const socket of connections) socket.destroy();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      unlinkOwnedUnixSocket(socketPath, boundSocket);
    },
  };
}

function unixSocketAcceptsConnections(socketPath: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPath });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      socket.destroy();
      if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') resolve(false);
      else reject(error);
    });
  });
}

/**
 * Start a second HTTP listener that shares `app`'s request handler but is NOT
 * published to the host. Every accepted socket is tagged so
 * {@link requestArrivedInternally} passes. `app` must be ready (its `routing`
 * dispatch is only available post-`ready`/`listen`).
 */
export async function startInternalListener(
  app: FastifyInstance,
  port: number,
  host = '0.0.0.0',
): Promise<InternalListener> {
  const server = createServer((req, res) => {
    app.routing(req, res);
  });
  markInternalConnections(server);
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => reject(err);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.removeListener('error', onError);
      resolve();
    });
  });
  const address = server.address();
  const boundPort = typeof address === 'object' && address !== null ? address.port : port;
  return {
    port: boundPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
