import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { chmod, rm } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { requestRunnerSupervisor } from '@verity/session';
import { CONTROL_PLANE_PROJECT_ID } from './control-plane-project.js';
import {
  deriveOpenCodeTurnBadge,
  openCodeTurnGrantSocketPath,
  openCodeTurnBadgeDigest,
  type OpenCodeTurnGrant,
  type ControlProviderTurnGrant,
} from '@verity/vault';

import { controlProviderAccountsAvailable } from './control-runner-provider-status.js';

/**
 * Per-turn sandbox credentials ("the turn's badge").
 *
 * A project's sandbox container is shared by every session in the project, so
 * the container-wide capabilities it holds (signing, forge push, package
 * install) can only ever say "this project". Turns of different people run in
 * that same container at the same time. A route that must act for one person —
 * their GitHub token, their signing key, their AI account — needs to know which
 * turn, and therefore whose turn, is calling.
 *
 * Each supervised turn is issued one of these when it starts and loses it when
 * it settles. The sandbox presents it as `VERITY_TURN_CAPABILITY`; a route
 * resolves it to the project, session, turn and the user the turn runs for.
 * Only a digest is kept, so a dump of this registry cannot be replayed.
 *
 * A container-wide capability stays valid alongside it and keeps meaning
 * "the project, no person": a route may serve project-default behaviour for it
 * but must never select a personal credential from it.
 */
interface TurnCredentialBinding {
  readonly projectId: string;
  readonly sessionId: string;
  readonly turnId: string;
  /** The person the turn runs for; null for a turn without an initiator. */
  readonly userId: string | null;
  readonly openCodeConnectionId?: string;
  readonly providerOnly?: boolean;
  readonly controlProvider?: Pick<ControlProviderTurnGrant, 'provider' | 'connectionId'>;
}

export interface TurnCredentials {
  issue(binding: TurnCredentialBinding): string;
  /** The binding only for a live credential presented from its own project. */
  resolve(input: { projectId: string; token: string }): TurnCredentialBinding | undefined;
  release(token: string): void;
  /** Drop every credential of a project, e.g. when its container is retired. */
  revokeProject(projectId: string): void;
  /** Drop every credential of one person's turns in a project, e.g. when they
   *  are removed from it: a turn still running must not keep acting for them. */
  revokeUser(projectId: string, userId: string): void;
}

interface OpenCodeTurnAuthorizer {
  permitsOpenCode(grant: OpenCodeTurnGrant): boolean;
  controlProviderUser(grant: ControlProviderTurnGrant): Promise<string | null | undefined>;
}

/** The longest a supervised turn may run (24 h) plus slack for its settle path. */
const DEFAULT_TTL_MS = 25 * 60 * 60_000;
const DEFAULT_CAPACITY = 4_096;
const TOKEN_BYTES = 32;
/** 32 bytes as unpadded base64url: the exact shape the sandbox helpers accept. */
export const TURN_CAPABILITY_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

const tokenDigest = openCodeTurnBadgeDigest;

export function createDeploymentTurnCredentials(config: {
  turnCredentialStatePath?: string | undefined;
  agentGatewayControlSocket?: string | undefined;
  runnerSupervisor?: boolean | undefined;
  dataVolumeRoot?: string | undefined;
}): TurnCredentials & {
  namedOpenCodeEnabled: boolean;
  controlProviderAccountsAvailable(): Promise<boolean>;
  start(): Promise<void>;
  close(): Promise<void>;
} {
  const namedOpenCodeEnabled =
    config.runnerSupervisor === true && config.agentGatewayControlSocket !== undefined;
  const registry = createTurnCredentials({
    ...(config.turnCredentialStatePath === undefined
      ? {}
      : { persistPath: config.turnCredentialStatePath }),
    namedOpenCodeEnabled,
    async restoredControlTurnIsLive(turnId, sessionId) {
      if (config.dataVolumeRoot === undefined) return false;
      const socket = join(
        config.dataVolumeRoot,
        'runners',
        CONTROL_PLANE_PROJECT_ID,
        'supervisor.sock',
      );
      try {
        const response = await requestRunnerSupervisor(socket, { kind: 'get-turn', turnId }, 500);
        const state = response.state as
          { status?: string; turnId?: string; sessionId?: string } | undefined;
        return (
          response.workerStatus === 'live' &&
          state?.status === 'running' &&
          state.turnId === turnId &&
          state.sessionId === sessionId
        );
      } catch {
        return false;
      }
    },
  });
  let close: (() => Promise<void>) | undefined;
  return {
    ...registry,
    namedOpenCodeEnabled,
    controlProviderAccountsAvailable: () => controlProviderAccountsAvailable(config),
    async start() {
      if (config.runnerSupervisor === true && config.agentGatewayControlSocket !== undefined)
        close = await listenForOpenCodeTurnGrants(
          openCodeTurnGrantSocketPath(config.agentGatewayControlSocket),
          registry,
        );
    },
    async close() {
      await close?.();
      close = undefined;
    },
  };
}

/** A private socket in the Server/Gateway control volume. A crashed Server cannot authorize a request. */
export async function listenForOpenCodeTurnGrants(
  path: string,
  registry: OpenCodeTurnAuthorizer,
): Promise<() => Promise<void>> {
  const active = await new Promise<boolean>((resolve, reject) => {
    const probe = createConnection(path);
    probe.once('connect', () => {
      probe.destroy();
      resolve(true);
    });
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') resolve(false);
      else reject(error);
    });
  });
  if (active) throw new Error('An OpenCode turn authorization listener is already running');
  await rm(path, { force: true });
  const server = createServer((socket) => {
    let request = '';
    socket.setEncoding('utf8');
    socket.setTimeout(1_000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    function receive(chunk: string) {
      request += chunk;
      if (request.length > 4_096) {
        socket.destroy();
        return;
      }
      if (!request.endsWith('\n')) return;
      socket.off('data', receive);
      void respond().catch(() => socket.destroy());
    }
    async function respond() {
      let reply = '0';
      try {
        const candidate: unknown = JSON.parse(request);
        if (typeof candidate === 'object' && candidate !== null) {
          const grant = candidate as Partial<OpenCodeTurnGrant & ControlProviderTurnGrant>;
          if (
            typeof grant.digest === 'string' &&
            typeof grant.connectionId === 'string' &&
            typeof grant.projectId === 'string'
          ) {
            if (
              grant.provider === 'claude' ||
              grant.provider === 'codex' ||
              grant.provider === 'opencode'
            ) {
              const userId = await registry.controlProviderUser(grant as ControlProviderTurnGrant);
              if (userId !== undefined) reply = JSON.stringify(userId);
            } else if (typeof grant.userId === 'string') {
              reply = registry.permitsOpenCode(grant as OpenCodeTurnGrant) ? '1' : '0';
            }
          }
        }
      } catch {
        // Malformed queries cannot authorize credentials.
      }
      socket.end(reply);
    }
    socket.on('data', receive);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      resolve();
    });
  });
  try {
    await chmod(path, 0o600);
  } catch (error) {
    server.close();
    throw error;
  }
  server.unref();
  return () =>
    new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
}

export function createTurnCredentials(options?: {
  now?: () => number;
  ttlMs?: number;
  capacity?: number;
  /**
   * Where the registry keeps its digests across a restart. Supervised turns
   * outlive a Server restart (the conductor reattaches them); without this their
   * badges would be unknown afterwards and signing or pushing would fail for
   * the rest of the turn. Only digests are written, never a badge.
   */
  persistPath?: string;
  namedOpenCodeEnabled?: boolean;
  restoredControlTurnIsLive?: (turnId: string, sessionId: string) => Promise<boolean>;
}): TurnCredentials & OpenCodeTurnAuthorizer {
  const now = options?.now ?? (() => Date.now());
  const ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
  const capacity = options?.capacity ?? DEFAULT_CAPACITY;
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new Error('invalid turn credential TTL');
  if (!Number.isSafeInteger(capacity) || capacity <= 0)
    throw new Error('invalid turn credential capacity');

  interface Entry extends TurnCredentialBinding {
    readonly expiresAt: number;
    readonly openCodeDigest?: string;
    readonly restored?: true;
  }
  const byDigest = new Map<string, Entry>();
  const openCodeDigests = new Map<string, string>();
  const remove = (digest: string, entry: Entry): boolean => {
    if (entry.openCodeDigest !== undefined) openCodeDigests.delete(entry.openCodeDigest);
    return byDigest.delete(digest);
  };
  const purgeExpired = (instant: number): void => {
    for (const [digest, entry] of byDigest) if (entry.expiresAt <= instant) remove(digest, entry);
  };
  const path = options?.persistPath;
  if (path !== undefined) {
    try {
      const saved = JSON.parse(readFileSync(path, 'utf8')) as unknown;
      if (Array.isArray(saved))
        for (const item of saved as Array<[string, Entry]>) {
          const [digest, entry] = item;
          if (
            typeof digest === 'string' &&
            /^[a-f0-9]{64}$/u.test(digest) &&
            typeof entry?.projectId === 'string' &&
            typeof entry.sessionId === 'string' &&
            typeof entry.turnId === 'string' &&
            (entry.userId === null || typeof entry.userId === 'string') &&
            Number.isSafeInteger(entry.expiresAt) &&
            entry.expiresAt > now() &&
            byDigest.size < capacity &&
            entry.providerOnly !== true
          ) {
            const provider = entry.controlProvider;
            const providerDigest =
              options?.namedOpenCodeEnabled === true &&
              entry.projectId === CONTROL_PLANE_PROJECT_ID &&
              (provider?.provider === 'claude' ||
                provider?.provider === 'codex' ||
                provider?.provider === 'opencode') &&
              (provider.connectionId === 'instance' ||
                (typeof entry.userId === 'string' &&
                  typeof provider.connectionId === 'string' &&
                  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(provider.connectionId))) &&
              typeof entry.openCodeDigest === 'string' &&
              /^[a-f0-9]{64}$/u.test(entry.openCodeDigest)
                ? entry.openCodeDigest
                : undefined;
            if (providerDigest !== undefined) openCodeDigests.set(providerDigest, digest);
            byDigest.set(digest, {
              ...(providerDigest === undefined
                ? {}
                : {
                    controlProvider: provider!,
                    openCodeDigest: providerDigest,
                    restored: true,
                  }),
              projectId: entry.projectId,
              sessionId: entry.sessionId,
              turnId: entry.turnId,
              userId: entry.userId,
              expiresAt: entry.expiresAt,
            });
          }
        }
    } catch {
      // No or unreadable state: start empty, as before persistence.
    }
  }
  const save = (): void => {
    if (path === undefined) return;
    try {
      const temp = `${path}.${process.pid}.tmp`;
      // Persist only supervised session grants. Restored Control grants require
      // a live worker because this process does not own their launch badges.
      const badges = [...byDigest]
        .filter(([, entry]) => !entry.providerOnly)
        .map(([digest, entry]) => [
          digest,
          {
            projectId: entry.projectId,
            sessionId: entry.sessionId,
            turnId: entry.turnId,
            userId: entry.userId,
            ...(entry.controlProvider === undefined
              ? {}
              : {
                  controlProvider: entry.controlProvider,
                  openCodeDigest: entry.openCodeDigest,
                }),
            expiresAt: entry.expiresAt,
          },
        ]);
      writeFileSync(temp, JSON.stringify(badges), { mode: 0o600 });
      renameSync(temp, path);
    } catch {
      // Persistence is best effort: a failed write costs badges only on restart.
    }
  };

  return {
    issue(binding) {
      const instant = now();
      purgeExpired(instant);
      if (byDigest.size >= capacity) throw new Error('turn credential capacity exhausted');
      if (
        binding.openCodeConnectionId !== undefined &&
        (binding.userId === null || options?.namedOpenCodeEnabled !== true)
      )
        throw new Error('Named OpenCode accounts require a personal turn and Agent Gateway.');
      if (
        binding.controlProvider !== undefined &&
        (options?.namedOpenCodeEnabled !== true ||
          (binding.controlProvider.connectionId !== 'instance' && binding.userId === null))
      )
        throw new Error('Control accounts require a supervised turn and Agent Gateway.');
      const token = randomBytes(TOKEN_BYTES).toString('base64url');
      const digest = tokenDigest(token);
      const openCodeDigest =
        binding.openCodeConnectionId === undefined && binding.controlProvider === undefined
          ? undefined
          : openCodeTurnBadgeDigest(deriveOpenCodeTurnBadge(token));
      if (openCodeDigest !== undefined) openCodeDigests.set(openCodeDigest, digest);
      byDigest.set(digest, {
        ...(openCodeDigest === undefined ? {} : { openCodeDigest }),
        ...(binding.providerOnly === true ? { providerOnly: true } : {}),
        projectId: binding.projectId,
        sessionId: binding.sessionId,
        turnId: binding.turnId,
        userId: binding.userId,
        ...(binding.controlProvider === undefined
          ? {}
          : { controlProvider: binding.controlProvider }),
        ...(binding.openCodeConnectionId === undefined
          ? {}
          : { openCodeConnectionId: binding.openCodeConnectionId }),
        expiresAt: instant + ttlMs,
      });
      save();
      return token;
    },
    permitsOpenCode({ digest, projectId, userId, connectionId }) {
      const turnDigest = openCodeDigests.get(digest);
      const entry = turnDigest === undefined ? undefined : byDigest.get(turnDigest);
      return (
        entry !== undefined &&
        entry.expiresAt > now() &&
        entry.projectId === projectId &&
        entry.userId === userId &&
        entry.openCodeConnectionId === connectionId
      );
    },
    async controlProviderUser({ digest, projectId, connectionId, provider }) {
      const turnDigest = openCodeDigests.get(digest);
      if (turnDigest === undefined) return undefined;
      const entry = byDigest.get(turnDigest);
      if (
        entry === undefined ||
        entry.expiresAt <= now() ||
        entry.projectId !== projectId ||
        entry.controlProvider?.connectionId !== connectionId ||
        entry.controlProvider.provider !== provider
      )
        return undefined;
      if (
        entry.restored &&
        (!(await options?.restoredControlTurnIsLive?.(entry.turnId, entry.sessionId)) ||
          byDigest.get(turnDigest) !== entry ||
          entry.expiresAt <= now())
      )
        return undefined;
      return connectionId === 'instance' ? null : (entry.userId ?? undefined);
    },
    resolve({ projectId, token }) {
      if (!TURN_CAPABILITY_PATTERN.test(token)) return undefined;
      const digest = tokenDigest(token);
      const entry = byDigest.get(digest);
      if (entry === undefined || entry.providerOnly === true) return undefined;
      if (entry.expiresAt <= now()) {
        remove(digest, entry);
        return undefined;
      }
      // A credential is only ever good inside the container of its own project.
      if (entry.projectId !== projectId) return undefined;
      return {
        projectId: entry.projectId,
        sessionId: entry.sessionId,
        turnId: entry.turnId,
        userId: entry.userId,
      };
    },
    release(token) {
      if (!TURN_CAPABILITY_PATTERN.test(token)) return;
      const digest = tokenDigest(token);
      const entry = byDigest.get(digest);
      if (entry === undefined) return;
      remove(digest, entry);
      save();
    },
    revokeProject(projectId) {
      let changed = false;
      for (const [digest, entry] of byDigest)
        if (entry.projectId === projectId) changed = remove(digest, entry) || changed;
      if (changed) save();
    },
    revokeUser(projectId, userId) {
      let changed = false;
      for (const [digest, entry] of byDigest)
        if (entry.projectId === projectId && entry.userId === userId)
          changed = remove(digest, entry) || changed;
      if (changed) save();
    },
  };
}

/**
 * Whether a turn's badge may be presented from a sandbox (ADR 0023 §4). A badge
 * naming a person belongs only in that person's own sandbox; a badge without one
 * only in the project's original sandbox, the only place such turns run. Anything
 * else is a badge carried out of the sandbox it was issued into.
 */
export function turnFitsSandbox(
  turn: { readonly userId: string | null },
  sandbox: { readonly userId: string; readonly projectDefault: boolean },
): boolean {
  return turn.userId === null ? sandbox.projectDefault : turn.userId === sandbox.userId;
}
