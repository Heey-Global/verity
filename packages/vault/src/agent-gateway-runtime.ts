import {
  controlProviderTurnUser,
  hasOpenCodeTurnGrant,
  openCodeTurnGrantSocketPath,
  type ControlProvider,
} from './opencode-turn-grants.js';
import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';

import {
  startAgentGatewayControlServer,
  type AgentGatewayConfiguration,
  type AgentGatewayStatus,
  type CodexCredentialUpdate,
} from './agent-gateway-control.js';
import type { Socket } from 'node:net';
import {
  secretHttpSocketPath,
  startSecretHttpServer,
  type SecretHttpServer,
} from './secret-http-service.js';
import { loadSafeKeyring, type SafeKeyring } from './safe-keyring.js';
import type {
  PlaceholderGateway,
  PlaceholderGatewayOptions,
} from './secret-placeholder-gateway.js';
import { createPlaceholderGatewayController } from './secret-placeholder-runtime.js';
import { safeKeyEscrowPinPath } from './safe-key-escrow.js';
import { safeApprovalStatePath } from './safe-approval-devices.js';
import { safeReleaseLogPath } from './safe-release-log.js';
import { AgentGatewayPersonalCredentials } from './agent-gateway-personal.js';
import {
  buildClaudeEgressPeerBindings,
  identifyClaudeEgressPeer,
  normalizeFingerprint,
  type ClaudeEgressPeerIdentity,
} from './claude-egress-mtls.js';
import {
  authenticateClaudeEgressPeer,
  claudeEgressMtlsServerOptions,
  startClaudeEgressMtlsGateway,
  type ClaudeEgressMtlsGateway,
  type ClaudeEgressMtlsGatewayOptions,
} from './claude-egress-mtls.js';
import { ClaudeEgressCredentialUnavailableError } from './claude-egress-policy.js';
import type {
  ClaudeEgressRequestEnd,
  ClaudeEgressRequestObserver,
} from './claude-egress-gateway.js';
import { AgentGatewaySpill } from './agent-gateway-spill.js';
import { CodexCredentialAuthority } from './codex-credential-authority.js';
import { CodexCredentialUnavailableError } from './codex-sign-in-error.js';
import { CodexCredentialSpill } from './codex-credential-spill.js';
import {
  startCodexEgressGateway,
  type CodexEgressGateway,
  type CodexEgressGatewayOptions,
  type CodexEgressRequestEnd,
  type CodexEgressRequestObserver,
} from './codex-egress-gateway.js';

export const CONTROL_PLANE_GATEWAY_PROJECT_ID = 'verity-control';

export interface AgentGatewayRuntime {
  readonly healthPort: number;
  status(): AgentGatewayStatus;
  close(): Promise<void>;
}

export async function startAgentGatewayRuntime(options: {
  controlSocketPath: string;
  healthPort: number;
  healthHost?: string;
  claudePort: number;
  claudeHost?: string;
  claudeListenerAuthority: string;
  spillPath: string;
  codexPort?: number;
  codexHost?: string;
  codexListenerAuthority?: string;
  codexSpillPath?: string;
  startClaudeGateway?: (
    options: ClaudeEgressMtlsGatewayOptions,
  ) => Promise<ClaudeEgressMtlsGateway>;
  /** Override where finished Claude egress requests are recorded (tests, or a
   *  deployment that must not write them at all: pass `() => {}`). */
  onClaudeRequestEnd?: ClaudeEgressRequestObserver;
  /** Override where finished Codex egress requests are recorded. */
  onCodexRequestEnd?: CodexEgressRequestObserver;
  startCodexGateway?: (options: CodexEgressGatewayOptions) => Promise<CodexEgressGateway>;
  /** Test seams of the Secret Safe service: a fake Doppler and a fake upstream. */
  secretHttp?: Pick<Parameters<typeof startSecretHttpServer>[0], 'resolveSecret' | 'transport'>;
  /** The Safe's master key on the state volume (ADR 0035); omitted, built-in storage is off. */
  safeMasterKeyPath?: string;
  /** Create the master key only on a mounted state volume; `main.ts` sets it by default. */
  requireMountedSafeState?: boolean;
  /** Where the placeholder gateway listens (ADR 0036); omitted, it never starts. */
  placeholderPort?: number;
  placeholderHost?: string;
  startPlaceholderGateway?: (options: PlaceholderGatewayOptions) => Promise<PlaceholderGateway>;
}): Promise<AgentGatewayRuntime> {
  let configuration: AgentGatewayConfiguration | undefined;
  let accessToken: string | undefined;
  let spillKey: string | undefined;
  let listener: ClaudeEgressMtlsGateway | undefined;
  let codexAuthority: CodexCredentialAuthority | undefined;
  let codexSpillKey: string | undefined;
  let codexListener: CodexEgressGateway | undefined;
  let codexSourceRevision: string | undefined;
  let pendingCodexUpdate: CodexCredentialUpdate | undefined;
  let claudeRequired = false;
  let codexRequired = false;
  let opencodeRequired = false;
  let opencodeCredential: { baseUrl: string; apiKey: string } | undefined;
  let peerBindings = new Map<string, ClaudeEgressPeerIdentity>();
  const spill = new AgentGatewaySpill(options.spillPath);
  const codexSpill = new CodexCredentialSpill(
    options.codexSpillPath ?? `${options.spillPath}.codex`,
  );
  const codexSpillPath = options.codexSpillPath ?? `${options.spillPath}.codex`;
  const personal = new AgentGatewayPersonalCredentials(
    (spillKey) =>
      `${codexSpillPath}.p-${createHash('sha256').update(spillKey, 'utf8').digest('hex').slice(0, 16)}`,
  );
  const controlGrantSocket = openCodeTurnGrantSocketPath(options.controlSocketPath);
  const controlUser = (
    provider: ControlProvider,
    connectionId: string | undefined,
    badge: string | undefined,
  ): Promise<string | null | undefined> =>
    connectionId === undefined || badge === undefined
      ? Promise.resolve(undefined)
      : controlProviderTurnUser(controlGrantSocket, {
          projectId: CONTROL_PLANE_GATEWAY_PROJECT_ID,
          provider,
          connectionId,
          badge,
        });
  const providerAccount = async (
    socket: Socket,
    provider: ControlProvider,
    connectionId: string | undefined,
    badge: string | undefined,
  ) => {
    const peer = identifyClaudeEgressPeer(socket, peerBindings);
    if (peer?.projectId !== CONTROL_PLANE_GATEWAY_PROJECT_ID)
      return badge === undefined ? { userId: peer?.userId, connectionId } : undefined;
    const userId = await controlUser(provider, connectionId, badge);
    return userId === undefined
      ? undefined
      : { userId, connectionId: connectionId === 'instance' ? undefined : connectionId };
  };
  const placeholders = createPlaceholderGatewayController({
    port: options.placeholderPort,
    ...(options.placeholderHost === undefined ? {} : { host: options.placeholderHost }),
    ...(options.startPlaceholderGateway === undefined
      ? {}
      : { start: options.startPlaceholderGateway }),
  });
  const projectOfPeer = (fingerprint: string): string | undefined => {
    try {
      return peerBindings.get(normalizeFingerprint(fingerprint))?.projectId;
    } catch {
      return undefined;
    }
  };
  const startGateway = options.startClaudeGateway ?? startClaudeEgressMtlsGateway;
  const startCodexGateway = options.startCodexGateway ?? startCodexEgressGateway;
  const status = (): AgentGatewayStatus => ({
    ready: true,
    configured: configuration !== undefined,
    ...(configuration === undefined ? {} : { revision: configuration.revision }),
    claudePeerCount: configuration?.claude.peerBindings.length ?? 0,
    credentialReady: accessToken !== undefined,
    listenerReady: listener !== undefined,
    ...(listener === undefined ? {} : { claudePort: listener.port }),
    ...(configuration?.codex === undefined &&
    codexAuthority === undefined &&
    codexListener === undefined
      ? {}
      : {
          codexCredentialReady: codexAuthority !== undefined,
          codexListenerReady: codexListener !== undefined,
          ...(codexListener === undefined ? {} : { codexPort: codexListener.port }),
          opencodeReady: opencodeCredential !== undefined,
        }),
    perUserCredentials: true,
    perConnectionCredentials: true,
    controlProviderAccounts: true,
    ...placeholders.status(),
  });
  const control = await startAgentGatewayControlServer({
    socketPath: options.controlSocketPath,
    async configure(next): Promise<void> {
      const nextBindings = buildClaudeEgressPeerBindings(next.claude.peerBindings);
      const previousCodexSnapshot = codexAuthority?.snapshot();
      const previousCodexSpillKey = codexSpillKey;
      const previousCodexSourceRevision = codexSourceRevision;
      const previousPendingCodexUpdate = pendingCodexUpdate;
      let nextCodexAuthority: CodexCredentialAuthority | undefined;
      const nextCodexCredential = next.codex?.credential;
      if (nextCodexCredential !== undefined && nextCodexCredential.authJson !== null) {
        const recovered = await codexSpill.read(nextCodexCredential.unsealKey);
        const sameSource = nextCodexCredential.sourceRevision === codexSourceRevision;
        const recoverable = recovered?.sourceRevision === nextCodexCredential.sourceRevision;
        const explicitAuth = nextCodexCredential.authJson !== undefined;
        const authJson =
          nextCodexCredential.authJson ??
          (sameSource ? codexAuthority?.snapshot() : undefined) ??
          (recoverable ? recovered.authJson : undefined);
        if (authJson !== undefined) {
          if (explicitAuth || (!sameSource && !recoverable)) {
            await codexSpill.write(
              nextCodexCredential.unsealKey,
              nextCodexCredential.sourceRevision,
              authJson,
            );
          }
          nextCodexAuthority = new CodexCredentialAuthority(authJson, {
            persist: async (updated) => {
              await codexSpill.write(
                nextCodexCredential.unsealKey,
                nextCodexCredential.sourceRevision,
                updated,
              );
              pendingCodexUpdate = {
                sourceRevision: nextCodexCredential.sourceRevision,
                updatedRevision: createHash('sha256').update(updated).digest('hex'),
                authJson: updated,
              };
            },
          });
          if (!explicitAuth && recoverable && recovered.authJson !== nextCodexCredential.authJson) {
            pendingCodexUpdate = {
              sourceRevision: recovered.sourceRevision,
              updatedRevision: createHash('sha256').update(recovered.authJson).digest('hex'),
              authJson: recovered.authJson,
            };
          }
        }
      }
      let nextToken = accessToken;
      const credential = next.claude.credential;
      const nextSpillKey = credential?.unsealKey ?? spillKey;
      if (credential === undefined || credential.accessToken === null) {
        nextToken = undefined;
      } else if (credential?.accessToken !== undefined && credential.accessToken !== null) {
        nextToken = credential.accessToken;
      } else if (credential !== undefined) {
        nextToken = await spill.unseal(credential.unsealKey);
      }

      let spillMutated = false;
      const revoking = credential === undefined || credential.accessToken === null;
      if (revoking) {
        await spill.clear();
        spillMutated = true;
        // Revocation is fail-closed and independent of TLS convergence. A reload
        // failure must never resurrect the credential that was just withdrawn.
        accessToken = undefined;
        spillKey = credential?.unsealKey;
      } else if (credential.accessToken !== undefined && credential.accessToken !== null) {
        await spill.unseal(credential.unsealKey, credential.accessToken);
        spillMutated = true;
      }

      const previousBindings = peerBindings;
      const previousToken = accessToken;
      const previousSpillKey = spillKey;
      const previousCodexAuthority = codexAuthority;
      const previousOpenCodeCredential = opencodeCredential;
      try {
        // Listener callbacks close over these mutable authority slots. Install
        // the candidate before a first listener can accept traffic; rollback
        // restores the previous authority if any later configuration step fails.
        codexAuthority = nextCodexAuthority;
        // Installed first: a person whose login was withdrawn must lose it even if
        // a later step of this configuration fails.
        await personal.configure(next.personal);
        opencodeCredential =
          next.opencode?.apiKey == null
            ? undefined
            : { baseUrl: next.opencode.baseUrl, apiKey: next.opencode.apiKey };
        if (
          nextCodexCredential?.sourceRevision !== codexSourceRevision &&
          pendingCodexUpdate?.sourceRevision !== nextCodexCredential?.sourceRevision
        ) {
          pendingCodexUpdate = undefined;
        }
        codexSourceRevision = nextCodexCredential?.sourceRevision;
        codexSpillKey = nextCodexCredential?.unsealKey;
        if (listener !== undefined) listener.reloadTls(next.claude.tls);
        if (codexListener !== undefined)
          codexListener.reloadTls(claudeEgressMtlsServerOptions(next.claude.tls));
        if (listener === undefined && (nextToken !== undefined || personal.count() > 0)) {
          peerBindings = nextBindings;
          accessToken = nextToken;
          listener = await startGateway({
            port: options.claudePort,
            host: options.claudeHost ?? '127.0.0.1',
            listenerAuthority: options.claudeListenerAuthority,
            tls: next.claude.tls,
            authenticatePeer: (socket): string | undefined =>
              authenticateClaudeEgressPeer(socket, peerBindings),
            accessToken: async (_projectId, socket, connectionId, badge): Promise<string> => {
              const account = await providerAccount(socket, 'claude', connectionId, badge);
              const choice =
                account === undefined
                  ? ({ kind: 'none' } as const)
                  : personal.claude(account.userId, account.connectionId);
              if (choice.kind === 'own') return Promise.resolve(choice.value);
              if (choice.kind === 'none') {
                return Promise.reject(
                  new ClaudeEgressCredentialUnavailableError(
                    'Claude egress has no login for this person',
                  ),
                );
              }
              if (accessToken === undefined) {
                return Promise.reject(
                  new ClaudeEgressCredentialUnavailableError(
                    'Claude egress has no OAuth token configured',
                  ),
                );
              }
              return Promise.resolve(accessToken);
            },
            onRequestEnd: options.onClaudeRequestEnd ?? logClaudeEgressRequestEnd,
            // The sandbox's connector already reaches this listener through its relay;
            // a CONNECT here goes to the placeholder gateway with the same peer.
            onConnect: (request, socket, head) => placeholders.acceptTunnel(request, socket, head),
          });
        }
        if (
          codexListener === undefined &&
          (nextCodexAuthority !== undefined ||
            opencodeCredential !== undefined ||
            personal.needsCodexListener()) &&
          options.codexPort !== undefined &&
          options.codexListenerAuthority !== undefined
        ) {
          codexListener = await startCodexGateway({
            port: options.codexPort,
            host: options.codexHost ?? '127.0.0.1',
            listenerAuthority: options.codexListenerAuthority,
            tls: claudeEgressMtlsServerOptions(next.claude.tls),
            authenticatePeer: (socket): string | undefined =>
              authenticateClaudeEgressPeer(socket, peerBindings),
            credential: async (socket, connectionId, badge) => {
              const account = await providerAccount(socket, 'codex', connectionId, badge);
              const choice =
                account === undefined
                  ? ({ kind: 'none' } as const)
                  : personal.codex(account.userId, account.connectionId);
              if (choice.kind === 'own') return choice.value.resolve();
              if (choice.kind === 'none') {
                return Promise.reject(
                  new CodexCredentialUnavailableError('Codex gateway has no login for this person'),
                );
              }
              if (codexAuthority === undefined) {
                return Promise.reject(
                  new CodexCredentialUnavailableError('Codex gateway credential is unavailable'),
                );
              }
              return codexAuthority.resolve();
            },
            refreshAfterUnauthorized: async (previousAccessToken, socket, connectionId, badge) => {
              const account = await providerAccount(socket, 'codex', connectionId, badge);
              const choice =
                account === undefined
                  ? ({ kind: 'none' } as const)
                  : personal.codex(account.userId, account.connectionId);
              if (choice.kind === 'own')
                return choice.value.refreshAfterUnauthorized(previousAccessToken);
              if (choice.kind === 'none') return Promise.resolve();
              return (
                codexAuthority?.refreshAfterUnauthorized(previousAccessToken) ?? Promise.resolve()
              );
            },
            opencodeCredential: async (socket, connectionId, turnBadge) => {
              const peer = identifyClaudeEgressPeer(socket, peerBindings);
              if (peer?.projectId === CONTROL_PLANE_GATEWAY_PROJECT_ID) {
                const userId = await controlUser('opencode', connectionId, turnBadge);
                if (userId === undefined) return undefined;
                if (userId === null) return opencodeCredential;
                const choice = personal.opencode(userId, connectionId);
                return choice.kind === 'own' ? choice.value : undefined;
              }
              if (peer === undefined) return undefined;
              if (connectionId === undefined)
                return personal.servesInstance(peer.userId) ? opencodeCredential : undefined;
              if (
                turnBadge === undefined ||
                peer.userId === null ||
                !(await hasOpenCodeTurnGrant(
                  openCodeTurnGrantSocketPath(options.controlSocketPath),
                  {
                    projectId: peer.projectId,
                    userId: peer.userId,
                    connectionId,
                    badge: turnBadge,
                  },
                ))
              )
                return undefined;
              const choice = personal.opencode(peer.userId, connectionId);
              return choice.kind === 'own' ? choice.value : undefined;
            },
            onRequestEnd: options.onCodexRequestEnd ?? logCodexEgressRequestEnd,
          });
        }
      } catch (error) {
        peerBindings = previousBindings;
        codexAuthority = previousCodexAuthority;
        opencodeCredential = previousOpenCodeCredential;
        codexSpillKey = previousCodexSpillKey;
        codexSourceRevision = previousCodexSourceRevision;
        pendingCodexUpdate = previousPendingCodexUpdate;
        if (!revoking) accessToken = previousToken;
        if (spillMutated && credential !== undefined && !revoking) {
          try {
            if (previousToken === undefined) await spill.clear();
            else if (previousSpillKey !== undefined)
              await spill.unseal(previousSpillKey, previousToken);
            else
              throw new Error('Agent gateway has no prior spill key for rollback', {
                cause: error,
              });
          } catch (rollbackError) {
            throw new AggregateError(
              [error, rollbackError],
              'Agent gateway configuration and spill rollback failed',
              { cause: rollbackError },
            );
          }
        }
        try {
          if (previousCodexSnapshot === undefined) await codexSpill.clear();
          else if (previousCodexSpillKey !== undefined)
            await codexSpill.write(
              previousCodexSpillKey,
              previousCodexSourceRevision ?? '',
              previousCodexSnapshot,
            );
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            'Agent gateway configuration and Codex spill rollback failed',
            { cause: rollbackError },
          );
        }
        throw error;
      }
      if (nextCodexAuthority === undefined) {
        await codexSpill.clear();
        pendingCodexUpdate = undefined;
      }
      if (
        nextCodexAuthority === undefined &&
        opencodeCredential === undefined &&
        !personal.needsCodexListener()
      ) {
        if (codexListener !== undefined) {
          await codexListener.close();
          codexListener = undefined;
        }
      }
      peerBindings = nextBindings;
      accessToken = nextToken;
      spillKey = nextSpillKey;
      // A sandbox whose certificate was rotated or whose project was removed keeps no
      // placeholder until its expiry.
      placeholders.retainPeers(projectOfPeer);
      try {
        await placeholders.configure(next.placeholder, next.claude.tls);
      } catch (error) {
        // Model-account egress must not fail with it; `status` reports the gateway as not
        // ready, so the Server delivers no placeholders and nothing falls back to plaintext.
        await placeholders.configure(undefined, next.claude.tls).catch(() => undefined);
        console.error(
          `verity-agent-gateway: the placeholder gateway could not start (${(error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : 'error')})`,
        );
      }
      // Copy the mutable arrays crossing the process boundary. TLS strings are
      // immutable; the snapshot stays only in gateway memory and is never logged.
      configuration = {
        revision: next.revision,
        claude: {
          tls: { ...next.claude.tls },
          peerBindings: [...next.claude.peerBindings],
        },
        ...(next.codex === undefined
          ? {}
          : {
              codex: {
                credential: {
                  unsealKey: next.codex.credential.unsealKey,
                  sourceRevision: next.codex.credential.sourceRevision,
                },
              },
            }),
        ...(next.opencode === undefined ? {} : { opencode: { ...next.opencode, apiKey: null } }),
      };
      claudeRequired = credential !== undefined && credential.accessToken !== null;
      codexRequired = nextCodexCredential !== undefined && nextCodexCredential.authJson !== null;
      opencodeRequired = next.opencode?.apiKey != null;
    },
    status,
    readCodexCredentialUpdate: () => pendingCodexUpdate ?? personal.readCodexUpdate(),
    // The Server's usage probe reads the account-global quota straight from the
    // ChatGPT backend. It gets a short-lived access token here rather than a copy
    // of the rotating refresh token, so this stays the only writer (ADR 0010).
    readCodexAccessToken: async (userId, connectionId) => {
      // A person's own login, or the instance login when it is theirs.
      // Before the Server sent the personal section, nobody's login is known to
      // be a person's; answer nothing rather than the instance login.
      if (userId !== undefined && !personal.enforced) return undefined;
      const choice = userId === undefined ? undefined : personal.codex(userId, connectionId);
      if (choice?.kind === 'none') return undefined;
      const authority = choice?.kind === 'own' ? choice.value : codexAuthority;
      if (authority === undefined) return undefined;
      try {
        return await authority.resolve();
      } catch (error) {
        // The control answer is deliberately detail-free, so this is the only place
        // the actual reason survives. Without it a wrong banner has nothing behind
        // it to read.
        //
        // The detail is stripped from the socket because the sandbox is on the far
        // side of it; this log is the gateway's own stderr, on the trusted side, so
        // the reason is allowed here and nowhere else. One JSON line, as everything
        // else in this process logs (see `logCodexEgressRequestEnd`), which also
        // makes any text carried up from `fetch` inert rather than log-forging.
        console.warn(
          JSON.stringify({
            event: 'codex-access-token',
            outcome: 'failed',
            signInRejected:
              error instanceof CodexCredentialUnavailableError && error.signInRejected,
            reason: error instanceof Error ? error.message : 'unknown',
          }),
        );
        throw error;
      }
    },
    ackCodexCredentialUpdate(sourceRevision, updatedRevision, userId, connectionId): void {
      if (userId !== undefined) {
        personal.ackCodexUpdate(userId, sourceRevision, updatedRevision, connectionId);
        return;
      }
      if (
        pendingCodexUpdate?.sourceRevision === sourceRevision &&
        pendingCodexUpdate.updatedRevision === updatedRevision
      )
        pendingCodexUpdate = undefined;
    },
  });
  let health: Server | undefined;
  let secretHttp: SecretHttpServer | undefined;
  try {
    // A configured Safe must have its key before it can verify delivery restrictions.
    // The provider gateways can continue independently of the Safe.
    let keyring: SafeKeyring | undefined;
    if (options.safeMasterKeyPath !== undefined) {
      try {
        const loaded = await loadSafeKeyring(options.safeMasterKeyPath, {
          requireMountedState: options.requireMountedSafeState === true,
        });
        keyring = loaded.keyring;
        if (loaded.created) {
          console.warn(
            `verity-agent-gateway: created a new Safe master key at ${options.safeMasterKeyPath}; built-in secrets stored under an earlier key cannot be opened with it`,
          );
        }
      } catch (error) {
        // The code (EACCES, EROFS, …) tells a permission problem from a damaged key; the
        // message is left out, as it could name more of the file system than needed.
        const code = (error as NodeJS.ErrnoException).code ?? 'damaged or unusable key';
        console.error(
          `verity-agent-gateway: Secret Safe delivery is unavailable; the Safe master key at ${options.safeMasterKeyPath} could not be read or created (${code})`,
        );
      }
    }
    // Brokered HTTP delivery, beside the control socket: the Server derives the same path.
    secretHttp = await startSecretHttpServer({
      ...options.secretHttp,
      keyring,
      escrowPinPath:
        keyring === undefined || options.safeMasterKeyPath === undefined
          ? undefined
          : safeKeyEscrowPinPath(options.safeMasterKeyPath),
      releaseLogPath:
        keyring === undefined || options.safeMasterKeyPath === undefined
          ? undefined
          : safeReleaseLogPath(options.safeMasterKeyPath),
      approvalStatePath:
        options.safeMasterKeyPath === undefined
          ? undefined
          : safeApprovalStatePath(options.safeMasterKeyPath),
      placeholders: () => placeholders.registry(),
      placeholderPeerProject: projectOfPeer,
      socketPath: secretHttpSocketPath(options.controlSocketPath),
    });
    health = createServer((request, response) => {
      if (request.method !== 'GET' || request.url !== '/healthz') {
        response.writeHead(404).end();
        return;
      }
      const current = status();
      const providerReady =
        (claudeRequired || codexRequired || opencodeRequired) &&
        (!claudeRequired || (current.credentialReady === true && current.listenerReady === true)) &&
        (!codexRequired ||
          (current.codexCredentialReady === true && current.codexListenerReady === true)) &&
        (!opencodeRequired ||
          (current.opencodeReady === true && current.codexListenerReady === true));
      response.writeHead(current.configured && providerReady ? 200 : 503, {
        'content-type': 'application/json',
      });
      response.end(JSON.stringify(current));
    });
    await listenHealth(health, options.healthPort, options.healthHost ?? '127.0.0.1');
    const address = health.address();
    const healthPort =
      typeof address === 'object' && address !== null ? address.port : options.healthPort;
    return {
      healthPort,
      status,
      async close(): Promise<void> {
        await Promise.all([
          closeHealth(health!),
          control.close(),
          secretHttp?.close(),
          listener?.close(),
          codexListener?.close(),
          placeholders.close(),
        ]);
      },
    };
  } catch (error) {
    await Promise.all([
      control.close(),
      secretHttp?.close(),
      listener?.close(),
      codexListener?.close(),
      placeholders.close(),
    ]);
    throw error;
  }
}

/**
 * Default sink for the gateway process, which logs via stdout/stderr.
 *
 * The record is already data-minimised by {@link ClaudeEgressRequestEnd};
 * emitting it as one JSON line keeps it greppable and makes any residual
 * caller-chosen text inert (JSON escaping), so a report cannot forge log
 * entries. Nothing is accumulated in memory — retention is whatever the
 * container log policy says.
 *
 * A completed request is ordinary traffic and goes to stdout; anything else is
 * a warning, so `docker logs … 2>&1 | grep '"outcome":"aborted"'` answers "did
 * the stream break on our side?" without wading through successful turns.
 */
export function logClaudeEgressRequestEnd(event: ClaudeEgressRequestEnd): void {
  const line = JSON.stringify({ event: 'claude-egress', ...event });
  if (event.outcome === 'completed') console.log(line);
  else console.warn(line);
}

export function logCodexEgressRequestEnd(event: CodexEgressRequestEnd): void {
  const line = JSON.stringify({ event: 'codex-egress', ...event });
  if (event.outcome === 'completed' || event.outcome === 'consumer-closed') console.log(line);
  else console.warn(line);
}

function listenHealth(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function closeHealth(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
