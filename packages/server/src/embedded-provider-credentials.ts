import { resolve } from 'node:path';
import { legacyAdministratorId } from './view-state-routes.js';
import { existsSync, readdirSync } from 'node:fs';
import { SealedError, type EventStore } from '@verity/store';
import { createPersonalProviderCredentials } from './personal-provider-credentials.js';
import {
  openCodeAccessByPerson,
  openCodeProvidersFor,
  type OpenCodeAccess,
} from './opencode-access.js';
import { sandboxPersonTag } from './sandbox-identity.js';
import {
  materializeOpenCodeSettings,
  materializePersonalOpenCodeSettings,
  personalOpenCodeSubdir,
} from './provisioner.js';
import { startClaudeCredentialSync } from './embedded-support.js';
import { readCodexAccessToken } from '@verity/vault';
import type { CodexUsageCredentialProvider } from './codexUsage.js';
import type { EmbeddedServerConfig } from './embedded-types.js';
import type { ServerDeps } from './server-deps.js';

type PersonalCredentials = ReturnType<typeof createPersonalProviderCredentials>;
type ClaudeSync = ReturnType<typeof startClaudeCredentialSync>;

type OpenCodeSettingsStore = Parameters<typeof openCodeProvidersFor>[0] &
  Pick<EventStore, 'getVeritySettings'>;

interface InstanceProjection {
  done?: Promise<void>;
}

const instanceProjection = new Map<string, InstanceProjection>();

export function refreshInstanceOpenCodeConfig(
  store: OpenCodeSettingsStore,
  secretRoot: string,
  port: number | undefined,
): Promise<void> {
  const path = resolve(secretRoot);
  const projection: InstanceProjection = {};
  instanceProjection.set(path, projection);
  projection.done = (async () => {
    const accounts = await openCodeProvidersFor(store, legacyAdministratorId);
    const settings = await store.getVeritySettings();
    const latest = instanceProjection.get(path);
    if (latest !== projection) return latest?.done;
    materializeOpenCodeSettings(settings, secretRoot, port, undefined, accounts);
  })().finally(() => {
    if (instanceProjection.get(path) === projection) instanceProjection.delete(path);
  });
  return projection.done;
}

/** Project changed personal OpenCode logins into their existing directory mounts. */
export function createEmbeddedPersonalProviderCredentials({
  store,
  secretRoot,
  config,
}: {
  store: Parameters<typeof createPersonalProviderCredentials>[0]['store'] &
    Pick<EventStore, 'getVeritySettings'>;
  secretRoot: string;
  config: Pick<EmbeddedServerConfig, 'claudeConnectorPort'>;
}): PersonalCredentials {
  const personalProviderCredentials = createPersonalProviderCredentials({
    store,
    onError: (error) => {
      if (error instanceof SealedError) return;
      // Never include credential contents in this diagnostic.
      console.warn(`verity: a personal provider login could not be refreshed: ${String(error)}`);
    },
  });
  // A person's sandbox reads its OpenCode models from its own file; rewrite every
  // person's file when anyone's logins change, so a connected, changed or removed
  // provider reaches their running sandbox (the directory bind sees the swap).
  let projection = 0;
  personalProviderCredentials.onChanged(() => {
    const currentProjection = ++projection;
    void (async () => {
      await refreshInstanceOpenCodeConfig(store, secretRoot, config.claudeConnectorPort);
      const connections = await openCodeAccessByPerson(store);
      const written = new Set<string>();
      const byUser = new Map<string, OpenCodeAccess[]>();
      for (const connection of connections) {
        if (!(await store.isActiveLocalUser(connection.userId))) continue;
        const accounts = byUser.get(connection.userId) ?? [];
        accounts.push(connection);
        byUser.set(connection.userId, accounts);
      }
      if (currentProjection !== projection) return;
      for (const [userId, accounts] of byUser) {
        const tag = sandboxPersonTag(userId);
        materializePersonalOpenCodeSettings(accounts, secretRoot, tag, config.claudeConnectorPort);
        written.add(personalOpenCodeSubdir(tag));
      }
      const prefix = personalOpenCodeSubdir('');
      for (const entry of existsSync(secretRoot) ? readdirSync(secretRoot) : []) {
        if (entry.startsWith(prefix) && !written.has(entry))
          materializePersonalOpenCodeSettings(
            [],
            secretRoot,
            entry.slice(prefix.length),
            config.claudeConnectorPort,
          );
      }
    })().catch((error: unknown) => {
      if (error instanceof SealedError) return;
      console.warn(`verity: personal OpenCode configuration not refreshed: ${String(error)}`);
    });
  });
  return personalProviderCredentials;
}

/** Start the shared Claude refresh queue at its original bootstrap point. */
export function createEmbeddedClaudeCredentialSync(
  store: Parameters<typeof startClaudeCredentialSync>[0],
  secretRoot: string,
): ClaudeSync {
  return startClaudeCredentialSync(store, secretRoot, (error) => {
    if (error instanceof SealedError) return;
    // Never include credential contents in this diagnostic.
    console.warn(`verity: failed to synchronize rotated Claude credentials: ${String(error)}`);
  });
}

type CredentialBindings = Pick<
  ServerDeps,
  | 'onOpenCodeSettingsChanged'
  | 'persistAgentCredentials'
  | 'claudeOAuthTokenProvider'
  | 'personalClaudeAccessToken'
  | 'persistPersonalProviderCredentials'
  | 'codexGatewayCredentialProvider'
  | 'codexGatewayCredentialFor'
  | 'onProviderSignIn'
>;

/** Bind settings writes and usage probes to the existing credential refresh authorities. */
export function createEmbeddedProviderCredentialBindings({
  secretRoot,
  store,
  config,
  claudeCredentialSync,
  personalProviderCredentials,
  refreshAgentGatewayCredential,
  codexModelCatalog,
  codexGatewayCredentialProvider,
  codexGatewayControlSocket,
}: {
  secretRoot: string;
  store: OpenCodeSettingsStore;
  config: Pick<EmbeddedServerConfig, 'claudeConnectorPort'>;
  claudeCredentialSync: Pick<ClaudeSync, 'persistCredentials' | 'getAccessToken'>;
  personalProviderCredentials: Pick<
    PersonalCredentials,
    'claudeAccessToken' | 'persist' | 'onSignIn'
  >;
  refreshAgentGatewayCredential: () => Promise<void>;
  codexModelCatalog: { refresh: () => Promise<void> } | undefined;
  codexGatewayCredentialProvider: CodexUsageCredentialProvider | undefined;
  codexGatewayControlSocket: string | undefined;
}): CredentialBindings {
  return {
    onOpenCodeSettingsChanged: async () => {
      await refreshInstanceOpenCodeConfig(store, secretRoot, config.claudeConnectorPort);
      await refreshAgentGatewayCredential();
    },
    persistAgentCredentials: async (patch, persist) => {
      await claudeCredentialSync.persistCredentials(patch, persist);
      if (patch.codexAuthJson !== undefined) await codexModelCatalog?.refresh();
    },
    claudeOAuthTokenProvider: claudeCredentialSync.getAccessToken,
    personalClaudeAccessToken: (userId: string, connectionId?: string) =>
      personalProviderCredentials.claudeAccessToken(userId, connectionId),
    persistPersonalProviderCredentials: (userId, provider, write, connectionId) =>
      personalProviderCredentials.persist(userId, provider, write, connectionId),
    onProviderSignIn: (listener) => personalProviderCredentials.onSignIn(listener),
    // The Codex quota probe reads its token from the gateway, the single refresh
    // authority for the rotating Codex login (ADR 0010) — deliberately not from the
    // stored `codexAuthJson`, which would make the Server a second writer. Without a
    // gateway the probe stays inert and the meter keeps its per-session signal.
    ...(codexGatewayCredentialProvider === undefined ? {} : { codexGatewayCredentialProvider }),
    ...(codexGatewayControlSocket === undefined
      ? {}
      : {
          codexGatewayCredentialFor:
            (userId: string, connectionId?: string): CodexUsageCredentialProvider =>
            () =>
              readCodexAccessToken(codexGatewayControlSocket, userId, connectionId),
        }),
  };
}
