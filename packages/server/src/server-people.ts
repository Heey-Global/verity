import {
  controlOpenCodeModelRefusal,
  openCodeAccessFor,
  openCodeModelIds,
  openCodeProvidersFor,
  parseOpenCodeModel,
} from './opencode-access.js';
import { installSharedOpenCode } from './shared-opencode-routes.js';
import {
  installManagedProviderAccounts,
  type ManagedProviderAccounts,
} from './managed-provider-accounts.js';
import { installDopplerBindings } from './project-doppler-binding-routes.js';
import type { administratorProviderConnections } from './administrator-provider-connections.js';
import { fetchOpenCodeModels } from './opencode-model-catalog.js';
import { registerProviderConnectionRoutes } from './provider-connection-routes.js';
import { registerProjectTeamRoutes } from './project-team-routes.js';
import { memberSecretCleanup } from './safe-secret-share-routes.js';
import { registerTeamJoinRoutes } from './team-join-routes.js';
import { createMemberRevocation } from './member-revocation.js';
import { listDopplerProjectSecretNames } from './doppler-secret-resolver.js';
import { readDopplerWorkplace } from './doppler-token.js';
import { registerDopplerConnectionRoutes } from './doppler-connection-routes.js';
import { registerUserProfileRoutes } from './user-profile-routes.js';
import { registerGitHubUserRoutes } from './github-user-routes.js';
import { mintPersonalSigningKey, registerGitIdentityRoutes } from './git-identity-routes.js';
import { createGitHubUserAuthorization } from './github-user-authorization.js';
import { CODEX_DEFAULT_MODEL, isCodexModel } from '@verity/session';
import type { EventStore, ProviderConnectionKind } from '@verity/store';
import { createClaudeUsageService } from './claudeUsage.js';
import { createCodexUsageService } from './codexUsage.js';
import { serverSignInRecorder } from './provider-sign-in-recorder.js';
import type { AccountLimitsProbe } from './provider-limits-route.js';

type ProviderLimitsProbe = AccountLimitsProbe['probe'];
import { createLiveMeetingAnalysisQuery } from './live-meeting-analysis-query.js';
import { selectedOpenCodeModels } from './opencode-model-selection.js';
import { isModelAllowedForProject } from './project-agent-policy.js';
import { preselectModel } from './session-create-route.js';
import { legacyAdministratorId } from './view-state-routes.js';
import { personModelRefusal, SESSION_ACCOUNT_UNAVAILABLE } from './turn-sandbox.js';
import {
  isProjectSessionModel,
  veritySettingsStore,
  projectSettingsStore,
} from './server-support.js';
import type { ServerContext } from './server-context.js';
import type { AgentLoginService } from './agent-login.js';

// People in shared projects, as the Server wires them (ADR 0023): each person's own
// accounts, models and settings routes. Installed from buildServer
// (docs/adr/0029-module-boundaries-and-file-size.md).

type AvailableModels = import('./server-models.js').ServerModels['availableModels'];

/**
 * Each account's own quota probe (ADR 0023 §3, §3a): the instance probes serve
 * the administrator's instance login, every account of anyone gets a probe of
 * its own for as long as it exists. Windows carry their account only when the
 * person holds more than one account of the provider.
 */
export function personalUsageProbes(
  ctx: ServerContext,
  instance: { claudeUsage: ProviderLimitsProbe; codexUsage: ProviderLimitsProbe },
) {
  const { app, deps } = ctx;
  const byAccount = new Map<string, { probe: ProviderLimitsProbe; userId: string }>();
  const signIn = serverSignInRecorder(ctx);
  const probeOf = (userId: string, connectionId: string, provider: 'claude' | 'codex') => {
    const known = byAccount.get(connectionId);
    if (known?.userId === userId) return known.probe;
    const probe =
      provider === 'claude'
        ? createClaudeUsageService({
            log: app.log,
            tokenProvider: () =>
              deps.personalClaudeAccessToken?.(userId, connectionId).catch(() => undefined) ??
              Promise.resolve(undefined),
          })
        : createCodexUsageService({
            log: app.log,
            credentialProvider: deps.codexGatewayCredentialFor?.(userId, connectionId),
            onSignIn: (state, observedAt) => signIn(connectionId, state, observedAt),
          });
    byAccount.set(connectionId, { probe, userId });
    return probe;
  };
  return async (viewer: string): Promise<AccountLimitsProbe[] | undefined> => {
    const administrator = viewer === legacyAdministratorId;
    const own = (await deps.eventStore.userProviderConnections.status(viewer)).filter(
      (connection) => connection.provider !== 'opencode',
    );
    // The administrator without accounts of their own: the instance probes.
    if (administrator && own.length === 0) return undefined;
    // Probes of accounts that are gone, or serve someone else now, go with them.
    for (const [id, entry] of byAccount)
      if (entry.userId === viewer && !own.some((connection) => connection.id === id))
        byAccount.delete(id);
    const probes: AccountLimitsProbe[] = [];
    for (const provider of ['claude', 'codex'] as const) {
      const accounts = own.filter((connection) => connection.provider === provider);
      const labelled = accounts.length + (administrator ? 1 : 0) > 1;
      if (administrator)
        probes.push({
          probe: provider === 'claude' ? instance.claudeUsage : instance.codexUsage,
          ...(labelled
            ? {
                account: {
                  label: null,
                  managed: false,
                  isDefault: !accounts.some((connection) => connection.isDefault),
                },
              }
            : {}),
        });
      for (const connection of accounts)
        probes.push({
          probe: probeOf(viewer, connection.id, provider),
          ...(labelled
            ? {
                account: {
                  id: connection.id,
                  label: connection.label,
                  managed: connection.kind === 'managed',
                  isDefault: connection.isDefault,
                },
              }
            : {}),
        });
    }
    return probes;
  };
}

/**
 * Which provider accounts serve a person's turns (ADR 0023 §3): their own, and
 * the instance logins only for the administrator they belonged to. Without a
 * person — background work — the instance logins, as before.
 */
export async function modelAccounts(store: EventStore, viewer: string | undefined) {
  const settings = (await veritySettingsStore(store).getVeritySettingsRaw()) ?? null;
  const usesInstance = viewer === undefined || viewer === legacyAdministratorId;
  const own = viewer === undefined ? [] : await store.userProviderConnections.status(viewer);
  const owns = (provider: string) => own.some((connection) => connection.provider === provider);
  const instanceOpenCode =
    settings?.opencodeBaseUrl?.trim() && settings.opencodeApiKey?.trim()
      ? selectedOpenCodeModels(settings)
      : [];
  const providers = viewer === undefined ? [] : await openCodeProvidersFor(store, viewer);
  const legacyModels = usesInstance
    ? instanceOpenCode
    : (providers[0]?.models ?? '').split('\n').filter(Boolean);
  const legacyIds = openCodeModelIds({ models: legacyModels.join('\n') });
  const primary =
    usesInstance && legacyIds.length > 0
      ? legacyIds[0]
      : providers[0] === undefined
        ? legacyIds[0]
        : (openCodeModelIds(providers[0])[0] ?? legacyIds[0]);
  return {
    claude:
      owns('claude') ||
      (usesInstance && (settings?.claudeCodeOauthCredentialsJson ?? '').trim().length > 0),
    codex: owns('codex') || (usesInstance && (settings?.codexAuthJson ?? '').trim().length > 0),
    openCode: usesInstance
      ? [...legacyIds, ...providers.flatMap(openCodeModelIds)]
      : [...providers.flatMap(openCodeModelIds), ...legacyIds],
    openCodeDefault: primary,
  };
}

/** Who works in a shared project, by name, and which model each person's turns use. */
export function sharedProjectPeople(
  ctx: ServerContext,
  { availableModels }: { availableModels: AvailableModels },
) {
  const { deps } = ctx;
  /** Whether anyone besides the administrator may work in the project. */
  const sharedProject = async (projectId: string | null): Promise<boolean> =>
    projectId !== null &&
    (await deps.eventStore.listProjectUserIds(projectId, 'execute')).some(
      (userId) => userId !== legacyAdministratorId,
    );
  /**
   * The model `viewer`'s turns in a shared session run on (ADR 0023 §3): their
   * own choice in this session, else the session's model when their accounts
   * serve it, else their own project default, last model or first model.
   * Undefined outside shared projects, where the session's model applies as
   * before.
   */
  const personSessionModel = async (
    session: { sessionId: string; projectId: string | null; model: string },
    viewer: string,
  ): Promise<string | undefined> => {
    if (!(await sharedProject(session.projectId))) return undefined;
    const projectId = session.projectId!;
    const control = (await deps.eventStore.getProject(projectId))?.kind === 'control_plane';
    const [available, settings] = await Promise.all([
      availableModels({ allowLegacyCodexFallback: true, viewer, instanceControl: control }),
      projectSettingsStore(deps.eventStore).getProjectSettings(projectId),
    ]);
    const usable = (model: string): boolean =>
      available.models.includes(model) &&
      isProjectSessionModel(model) &&
      isModelAllowedForProject(model, settings);
    const preferences = deps.eventStore.userProviderConnections;
    const chosen = await preferences.sessionModel(session.sessionId, viewer);
    // Keep an explicit account choice after revocation so turn preparation can
    // show the reason instead of sending the prompt to a different provider.
    if (
      chosen !== null &&
      parseOpenCodeModel(chosen)?.connectionId !== undefined &&
      isModelAllowedForProject(chosen, settings)
    )
      return chosen;
    if (viewer === legacyAdministratorId && session.model.startsWith('verity/'))
      return chosen !== null && usable(chosen) ? chosen : session.model;
    if (
      parseOpenCodeModel(session.model)?.connectionId !== undefined &&
      isModelAllowedForProject(session.model, settings) &&
      (await deps.eventStore.sessionPeople.creator(session.sessionId)) === viewer
    )
      return chosen !== null && usable(chosen) ? chosen : session.model;
    return preselectModel(
      [
        chosen,
        session.model,
        await preferences.projectDefaultModel(viewer, projectId),
        await preferences.lastModel(viewer, projectId),
        available.default ?? null,
      ],
      usable,
    );
  };
  /**
   * Who may work in a shared project, by name: what the app labels each person's
   * messages with. Undefined in a project only one person works in, whose
   * transcript stays unlabelled.
   */
  const projectPeopleNames = async (
    projectId: string | null,
  ): Promise<Record<string, string> | undefined> => {
    if (!(await sharedProject(projectId))) return undefined;
    const ids = [
      ...new Set([
        legacyAdministratorId,
        ...(await deps.eventStore.listProjectUserIds(projectId!, 'read')),
      ]),
    ];
    const chosen = await deps.eventStore.userDisplayNames(ids);
    const names: Record<string, string> = {};
    for (const id of ids) {
      const author =
        chosen.get(id) ?? (await deps.eventStore.userGitIdentities.author(id))?.authorName;
      names[id] = author?.trim() || (id === legacyAdministratorId ? 'Administrator' : 'Member');
    }
    return names;
  };
  /**
   * In a shared project a model switch is the person's own: it changes the model
   * their turns run on, without interrupting anyone else's. Answers false
   * elsewhere, where the session-wide switch applies.
   */
  const choosePersonModel = async (
    session: { sessionId: string; projectId: string | null },
    viewer: string,
    model: string,
  ): Promise<boolean> => {
    if (!(await sharedProject(session.projectId))) return false;
    const preferences = deps.eventStore.userProviderConnections;
    await preferences.setSessionModel(session.sessionId, viewer, model);
    await preferences.setLastModel(viewer, session.projectId!, model);
    return true;
  };
  /** Why `viewer` may not choose `model` as their own in a shared session. */
  const personalModelRefusal = async (
    session: { projectId: string | null },
    viewer: string,
    model: string,
  ): Promise<string | undefined> => {
    const control =
      session.projectId === null ||
      (await deps.eventStore.getProject(session.projectId))?.kind === 'control_plane';
    if (control && (await deps.turnCredentials?.controlProviderAccountsAvailable?.()) === false)
      return 'The Verity Control Runner is not ready to run this agent.';
    const openCode = parseOpenCodeModel(model);
    if (
      openCode?.connectionId !== undefined &&
      deps.turnCredentials?.namedOpenCodeEnabled === false
    )
      return 'Personal OpenCode accounts require Runner Supervisor and Agent Gateway.';
    const controlRefusal = await controlOpenCodeModelRefusal(
      deps.eventStore,
      model,
      session.projectId,
      viewer,
    );
    if (controlRefusal !== undefined) return controlRefusal;
    if (control && openCode === undefined) {
      if (!isProjectSessionModel(model)) return SESSION_ACCOUNT_UNAVAILABLE;
      const accounts = await modelAccounts(deps.eventStore, viewer);
      return (isCodexModel(model) ? accounts.codex && deps.codexEnabled !== false : accounts.claude)
        ? undefined
        : SESSION_ACCOUNT_UNAVAILABLE;
    }
    if (session.projectId === null && openCode !== undefined) {
      return (await modelAccounts(deps.eventStore, viewer)).openCode.includes(model)
        ? undefined
        : SESSION_ACCOUNT_UNAVAILABLE;
    }
    if (
      session.projectId !== null &&
      (openCode?.connectionId !== undefined || (await sharedProject(session.projectId)))
    ) {
      return personModelRefusal(deps.eventStore, session.projectId, viewer, model);
    }
    return undefined;
  };
  return {
    sharedProject,
    personSessionModel,
    projectPeopleNames,
    choosePersonModel,
    personalModelRefusal,
  };
}

/** Direct model queries on the accounts of the person the work is for. */
export function peopleDirectQueries(ctx: ServerContext, availableModels: AvailableModels) {
  const { deps } = ctx;
  /**
   * A direct model query on the accounts of the person the work is for (ADR 0023
   * §3): their own Codex login through the gateway and their own OpenCode
   * provider; the instance logins only for the administrator they belonged to,
   * and for work with no person behind it.
   */
  const directQueryFor = (userId: string | undefined) => {
    const instance = userId === undefined || userId === legacyAdministratorId;
    return createLiveMeetingAnalysisQuery({
      codexCredential: instance
        ? deps.codexGatewayCredentialProvider
        : deps.codexGatewayCredentialFor?.(userId),
      codexDefaultModel: async () =>
        (await availableModels({ viewer: userId })).modelOrder?.find(
          (id) => id.startsWith('codex/') && id !== CODEX_DEFAULT_MODEL,
        ),
      openCode: async (connectionId) => {
        if (connectionId === undefined && instance) {
          const settings = await veritySettingsStore(deps.eventStore).getVeritySettings();
          const baseUrl = settings?.opencodeBaseUrl?.trim();
          const apiKey = settings?.opencodeApiKey?.trim();
          return baseUrl && apiKey ? { baseUrl, apiKey } : undefined;
        }
        if (userId === undefined) return undefined;
        const access = await openCodeAccessFor(deps.eventStore, userId, connectionId);
        const ownUrl = access?.baseUrl?.trim();
        return access !== undefined && ownUrl
          ? { baseUrl: ownUrl, apiKey: access.apiKey }
          : undefined;
      },
    });
  };
  /** Whether background work for `userId` may take the Claude path, which runs on
   *  the instance login: only the administrator's or work without a person. */
  const instanceClaudeServes = (userId: string | undefined): boolean =>
    userId === undefined || userId === legacyAdministratorId;
  return { directQueryFor, instanceClaudeServes };
}

/**
 * The routes of a person's own settings (ADR 0023 §3): profile, git identity and
 * signing key, AI provider accounts, Doppler and GitHub, and a project's team.
 */
export function installPeople(
  ctx: ServerContext,
  {
    agentLogin,
    persistPersonal,
    administratorAccounts,
    managedAccounts,
  }: {
    agentLogin: AgentLoginService;
    managedAccounts: ManagedProviderAccounts;
    administratorAccounts: ReturnType<typeof administratorProviderConnections>;
    persistPersonal: (
      userId: string,
      provider: ProviderConnectionKind,
      write: () => Promise<void>,
      connectionId?: string | null,
    ) => Promise<void>;
  },
): void {
  const { app, deps, conductor } = ctx;
  registerUserProfileRoutes(app, deps.eventStore.userProfiles);
  const gitIdentityDeps = {
    store: deps.eventStore,
    ...(deps.secretCipher !== undefined ? { secretCipher: deps.secretCipher } : {}),
    ...(deps.sshKeygen !== undefined ? { sshKeygen: deps.sshKeygen } : {}),
  };
  registerGitIdentityRoutes(app, gitIdentityDeps);
  registerProviderConnectionRoutes(app, {
    store: deps.eventStore,
    agentLogin,
    administratorAccounts,
    namedOpenCodeEnabled: deps.turnCredentials?.namedOpenCodeEnabled,
    ...(deps.secretCipher !== undefined ? { secretCipher: deps.secretCipher } : {}),
    listOpenCodeModels: (baseUrl, apiKey) => fetchOpenCodeModels(baseUrl, apiKey),
    persist: persistPersonal,
  });
  installManagedProviderAccounts(app, ctx, { agentLogin, accounts: managedAccounts });
  installSharedOpenCode(app, ctx, {
    persist: persistPersonal,
    listOpenCodeModels: (baseUrl, apiKey) => fetchOpenCodeModels(baseUrl, apiKey),
  });
  const revokeMember = createMemberRevocation({
    store: deps.eventStore,
    dequeue: (sessionId, id) => conductor.dequeue(sessionId, id),
    cancelTurn: (sessionId) => conductor.cancelTurn(sessionId),
    sleepSandbox: deps.provisioner?.sleepPersonalSandbox?.bind(deps.provisioner),
    stopDevServers: (projectId, userId) =>
      deps.managedDevServerManager?.stopForPerson(projectId, userId) ?? Promise.resolve(),
    turnCredentials: deps.turnCredentials,
    signingCapabilities: deps.signingCapabilities,
    ghTokenCapabilities: deps.ghTokenCapabilities,
    claudeEgressIdentity: deps.claudeEgressIdentity,
    onError: (step, error) =>
      app.log.warn({ err: error, step }, "verity: ending a removed member's access was incomplete"),
  });
  registerTeamJoinRoutes(app, { store: deps.eventStore, authRegistry: deps.authRegistry });
  registerProjectTeamRoutes(app, {
    store: deps.eventStore,
    projectName: async (projectId) =>
      (await deps.eventStore.getProject(projectId))?.name ?? undefined,
    ...(deps.teamLinkIdentity === undefined ? {} : { linkIdentity: deps.teamLinkIdentity }),
    ...(deps.teamSharing === undefined ? {} : { teamSharing: deps.teamSharing }),
    deleteMemberSecrets: memberSecretCleanup(deps.eventStore, deps.safeSecrets?.audit),
    onMemberRemoved: async (projectId, userId) => {
      await revokeMember(projectId, userId);
      await deps.onMemberRemoved?.(projectId, userId);
    },
    auditOffer: (event) => deps.audit?.recorder.managedAccountOffered(event) ?? Promise.resolve(),
  });
  registerDopplerConnectionRoutes(app, {
    store: deps.eventStore,
    workplace: deps.dopplerWorkplace ?? readDopplerWorkplace,
    listNames: (input) => listDopplerProjectSecretNames(input),
  });
  installDopplerBindings(app, {
    store: deps.eventStore,
    listNames: (input) => listDopplerProjectSecretNames(input),
    isSealed: () => deps.secretCipher?.isSealed() === true,
    isAdministrator: async (userId) =>
      userId == null || (await deps.eventStore.isActiveAdministrator(userId)),
  });
  registerGitHubUserRoutes(app, {
    authorization:
      deps.githubUserAuthorization ?? createGitHubUserAuthorization({ store: deps.eventStore }),
    store: deps.eventStore,
    // Connecting GitHub is when a person's commits can first become verified:
    // give them a signing key of their own unless they already have one.
    onConnected: async (userId) => {
      if ((await deps.eventStore.userGitIdentities.publicIdentity(userId)).hasSigningKey) return;
      await mintPersonalSigningKey(gitIdentityDeps, userId);
    },
  });
}
