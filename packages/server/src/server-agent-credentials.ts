import { administratorProviderConnections } from './administrator-provider-connections.js';
import type { FastifyInstance } from 'fastify';
import { SealedError, type ProviderConnectionKind, type VeritySettingsPatch } from '@verity/store';
import { createProcessAgentLoginService } from './agent-login.js';
import { managedProviderAccounts } from './managed-provider-accounts.js';
import {
  createClaudeOAuthTokenProvider,
  createClaudeUsageService,
  type ClaudeOAuthTokenProvider,
} from './claudeUsage.js';
import { registerProviderLimitsRoute } from './provider-limits-route.js';
import { personalUsageProbes } from './server-people.js';
import { serverSignInRecorder } from './provider-sign-in-recorder.js';
import { providerAccountLabel } from './provider-account-label.js';
import { createCodexUsageService } from './codexUsage.js';
import type { ServerContext } from './server-context.js';
import { hasVeritySettingsStore, veritySettingsStore } from './server-support.js';

/** Own the server login service and credential persistence boundaries. */
export function createServerAgentCredentials(ctx: ServerContext) {
  const { deps, lifecycle } = ctx;
  const storeAgentCredentials = async (patch: VeritySettingsPatch): Promise<void> => {
    const persist = async (): Promise<void> => {
      if (deps.secretCipher?.isSealed() === true) throw new SealedError();
      await veritySettingsStore(deps.eventStore).updateVeritySettings(patch);
    };
    if (deps.persistAgentCredentials !== undefined) {
      await deps.persistAgentCredentials(patch, persist);
    } else {
      await persist();
    }
  };
  const administratorAccounts = administratorProviderConnections(
    deps.eventStore,
    storeAgentCredentials,
    deps.onOpenCodeSettingsChanged,
  );
  const persistPersonal = (
    userId: string,
    provider: ProviderConnectionKind,
    write: () => Promise<void>,
    connectionId?: string | null,
  ): Promise<void> =>
    deps.persistPersonalProviderCredentials?.(userId, provider, write, connectionId) ?? write();
  const managedAccounts = managedProviderAccounts({
    store: deps.eventStore,
    persist: persistPersonal,
    ownsInstance: (userId) => administratorAccounts.owns(userId),
    audit: (event) => deps.audit?.recorder.managedAccount(event) ?? Promise.resolve(),
  });
  const agentLogin =
    deps.agentLogin ??
    createProcessAgentLoginService({
      updateSettings: storeAgentCredentials,
      storePersonal: async (userId, provider, credential, target) => {
        if (deps.secretCipher?.isSealed() === true) throw new SealedError();
        const connections = deps.eventStore.userProviderConnections;
        if (target?.kind === 'managed') {
          // Still theirs to sign in when the login finishes.
          if (!(await deps.eventStore.isActiveAdministrator(userId)))
            throw new Error('only an administrator can sign in a managed account');
          await managedAccounts.signedIn(userId, provider, credential, target.connectionId);
          return;
        }
        const label = providerAccountLabel(provider, credential);
        if (target?.kind === 'add') {
          // Another account of theirs (ADR 0023 §3a). The administrator's turns
          // keep the instance login until they choose this one.
          await persistPersonal(
            userId,
            provider,
            async () => {
              await connections.add(
                userId,
                provider,
                { credential, label },
                administratorAccounts.owns(userId) ? 'never' : 'ifNone',
              );
            },
            null,
          );
          return;
        }
        if (target?.kind === 'replace') {
          await persistPersonal(
            userId,
            provider,
            async () => {
              // Checked in the person's queue, so a removal cannot slip in between.
              const current = await connections.getById(target.connectionId);
              if (
                current?.kind !== 'personal' ||
                current.userId !== userId ||
                current.provider !== provider
              )
                throw new Error('this account is not yours to sign in again');
              await connections.updateCredential(target.connectionId, { credential });
              // A name the person gave the account stays theirs.
              if (label !== null && current.label === null)
                await connections.rename(target.connectionId, label);
            },
            target.connectionId,
          );
          return;
        }
        await persistPersonal(userId, provider, () =>
          administratorAccounts.owns(userId)
            ? administratorAccounts.set(provider, { credential })
            : connections.set(userId, provider, { credential }),
        );
      },
    });
  lifecycle.onClose(() => agentLogin.close());
  // Anthropic refusing or accepting an account's login while its token is resolved.
  const stopSignIn = deps.onProviderSignIn?.(serverSignInRecorder(ctx));
  if (stopSignIn !== undefined) lifecycle.onClose(stopSignIn);
  return {
    storeAgentCredentials,
    persistPersonal,
    agentLogin,
    administratorAccounts,
    managedAccounts,
  };
}

/** Create usage probes at their original point in server initialization. */
export function createServerUsage(
  app: FastifyInstance,
  ctx: ServerContext,
  storeAgentCredentials: (patch: VeritySettingsPatch) => Promise<void>,
) {
  const { deps } = ctx;
  const dbClaudeOAuthTokenProvider: ClaudeOAuthTokenProvider = hasVeritySettingsStore(
    deps.eventStore,
  )
    ? createClaudeOAuthTokenProvider({
        env: {},
        credentialsPath: '/dev/null',
        credentialsJsonProvider: async () => {
          const credentialsJson = (await deps.eventStore.getVeritySettings())
            ?.claudeCodeOauthCredentialsJson;
          return typeof credentialsJson === 'string' && credentialsJson.trim().length > 0
            ? credentialsJson
            : undefined;
        },
        credentialsJsonUpdater: async (credentialsJson) => {
          await storeAgentCredentials({ claudeCodeOauthCredentialsJson: credentialsJson });
        },
      })
    : () => Promise.resolve(undefined);
  const defaultClaudeOAuthTokenProvider = async (): Promise<string | undefined> => {
    try {
      return await dbClaudeOAuthTokenProvider();
    } catch {
      // Sealed or temporarily unavailable settings make the usage probe inert
      // until a later poll can read the DB settings again. Do not fall back to
      // process env / ~/.claude here: the server-side meter should reflect the
      // centrally stored Verity login, not stale runtime state.
      return undefined;
    }
  };
  const claudeUsage =
    deps.claudeUsage ??
    createClaudeUsageService({
      log: app.log,
      tokenProvider: deps.claudeOAuthTokenProvider ?? defaultClaudeOAuthTokenProvider,
    });
  const codexUsage =
    deps.codexUsage ??
    createCodexUsageService({
      log: app.log,
      credentialProvider: deps.codexGatewayCredentialProvider,
    });
  return { dbClaudeOAuthTokenProvider, claudeUsage, codexUsage };
}

/** Register usage limits after HTTP guards, keeping probes scoped to the viewer. */
export function installProviderUsage(
  app: FastifyInstance,
  ctx: ServerContext,
  usage: Pick<ReturnType<typeof createServerUsage>, 'claudeUsage' | 'codexUsage'>,
): void {
  // Both probes are cached, backed off and never throw. An unconfigured provider
  // simply contributes nothing.
  registerProviderLimitsRoute(app, {
    claudeUsage: usage.claudeUsage,
    codexUsage: usage.codexUsage,
    // Each person sees the quota of their own accounts.
    probesFor: personalUsageProbes(ctx, usage),
  });
}
