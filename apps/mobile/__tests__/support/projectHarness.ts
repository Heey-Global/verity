// Fixtures for the project settings route suites.
//
// The routes under `app/project/[id]/settings/` each load the same project
// record through `useProjectDetail`, so they share one idea of what a project
// looks like — a fixture that drifts per file is how a screen ends up green
// against a project no server would send. The module mocks (expo-router,
// `lib/client`) come from `settingsHarness`; this file only adds the project.
import type {
  DopplerConnection,
  ProjectDetail,
  ProjectDopplerBinding,
  VerityClient,
} from '@verity/mobile';

/** A neutral project-detail payload. The project is `absent` (paused) so the
 *  Sandbox screen makes no lifecycle calls on mount. */
export function makeDetail(
  overrides: {
    dopplerProject?: string | null;
    dopplerConfig?: string | null;
    defaultModel?: string | null;
    allowedAgents?: ('claude' | 'codex' | 'opencode')[] | null;
    kind?: 'github' | 'forgejo' | 'local';
    description?: string | null;
  } = {},
): ProjectDetail {
  return {
    project: {
      id: 'p/1',
      kind: overrides.kind ?? 'github',
      ...(overrides.kind === 'forgejo' ? { forgeConnectionId: 'forgejo-1' } : {}),
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      imageRef: null,
      state: 'absent',
      provisionError: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    settings: {
      projectId: 'p/1',
      dopplerProject: overrides.dopplerProject ?? null,
      dopplerConfig: overrides.dopplerConfig ?? null,
      defaultBranch: 'main',
      defaultModel: overrides.defaultModel ?? null,
      allowedAgents: overrides.allowedAgents ?? null,
      description: overrides.description ?? null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    sessions: [],
  };
}

/** A current server: reports that it honours `forceRebuild` on recreate-container. */
export const healthWithRebuild = (): jest.Mock =>
  jest
    .fn()
    .mockResolvedValue({ status: 'ok', publicPreviewsEnabled: false, imageRebuildSupported: true });

export type ProjectClientOverrides = {
  detail?: ProjectDetail;
  getVeritySettings?: jest.Mock;
  getGoogleDriveConnection?: jest.Mock;
  getProjectGoogleConnection?: jest.Mock;
  listIntegrations?: jest.Mock;
  getHealth?: jest.Mock;
  setProjectSetupStatus?: jest.Mock;
  updateProjectSettings?: jest.Mock;
  updateProjectProfile?: jest.Mock;
  setOwnProjectDefaultModel?: jest.Mock;
  listDopplerProjects?: jest.Mock;
  listDopplerConfigs?: jest.Mock;
  /** Overrides for `client.doppler` (ADR 0031); the rest keep the defaults below. */
  doppler?: Partial<Record<keyof VerityClient['doppler'], jest.Mock>>;
  deleteProject?: jest.Mock;
  deprovisionProject?: jest.Mock;
  repairProject?: jest.Mock;
  recreateProjectContainer?: jest.Mock;
  listModels?: jest.Mock;
  listAvailableRepositories?: jest.Mock;
  listProjectAvailableRepositories?: jest.Mock;
  linkProjectToGitHub?: jest.Mock;
  disconnectProjectFromGitHub?: jest.Mock;
  linkProject?: jest.Mock;
  listConnections?: jest.Mock;
  listConnectionRepositories?: jest.Mock;
  listHttpMcpConnections?: jest.Mock;
  listProjectMcpBindings?: jest.Mock;
  setProjectMcpBinding?: jest.Mock;
  /** The project's MCP servers the person's own turns may call (`client.projectMcp`). */
  listProjectMcpServers?: jest.Mock;
  /** The signed-in person's own GitHub account (`client.people.myGitHub`). */
  myGitHub?: jest.Mock;
};

/**
 * Build a fake client. Only the methods the settings routes call on mount and on
 * the action under test are implemented; the rest throw if touched so an
 * unexpected call surfaces loudly instead of silently no-op'ing.
 */
export function makeClient(opts: ProjectClientOverrides = {}): VerityClient {
  const notImplemented = (name: string) => () => {
    throw new Error(`unexpected client.${name} call`);
  };
  const detail = opts.detail ?? makeDetail();
  return {
    getVeritySettings:
      opts.getVeritySettings ??
      jest.fn().mockResolvedValue({
        dopplerServiceTokenConfigured: true,
        githubAppId: '123',
        githubAppInstallationId: '456',
        githubAppPrivateKeyConfigured: true,
      }),
    getGoogleDriveConnection:
      opts.getGoogleDriveConnection ?? jest.fn().mockResolvedValue({ connected: true }),
    getProjectGoogleConnection:
      opts.getProjectGoogleConnection ??
      jest.fn().mockResolvedValue({ connected: false, enabled: false }),
    listIntegrations:
      opts.listIntegrations ?? jest.fn().mockResolvedValue({ accounts: [], sources: [] }),
    // The default health answer deliberately omits `imageRebuildSupported`, so
    // every test that wants the Rebuild button has to say so via
    // `healthWithRebuild()` — the capability gate is opt-in, like the server's.
    getHealth:
      opts.getHealth ?? jest.fn().mockResolvedValue({ status: 'ok', publicPreviewsEnabled: false }),
    getProject: jest.fn().mockResolvedValue(detail),
    setProjectSetupStatus:
      opts.setProjectSetupStatus ??
      jest.fn().mockResolvedValue({ ...detail.project, setupStatus: 'complete' }),
    updateProjectSettings:
      opts.updateProjectSettings ??
      jest
        .fn()
        .mockImplementation((_id: string, patch: object) =>
          Promise.resolve({ ...detail.settings, ...patch }),
        ),
    updateProjectProfile:
      opts.updateProjectProfile ??
      jest.fn().mockImplementation((_id: string, patch: object) => Promise.resolve(patch)),
    setOwnProjectDefaultModel:
      opts.setOwnProjectDefaultModel ??
      jest
        .fn()
        .mockImplementation((_id: string, model: string | null) =>
          Promise.resolve({ defaultModel: model }),
        ),
    listDopplerProjects: opts.listDopplerProjects ?? jest.fn(notImplemented('listDopplerProjects')),
    listDopplerConfigs: opts.listDopplerConfigs ?? jest.fn(notImplemented('listDopplerConfigs')),
    doppler: {
      listConnections: jest.fn().mockResolvedValue([dopplerConnection()]),
      listBindings: jest.fn().mockResolvedValue([]),
      personalTokens: jest.fn().mockResolvedValue({ canManageBindings: true, connections: [] }),
      addBinding: jest.fn(notImplemented('doppler.addBinding')),
      setDefaultBinding: jest.fn(notImplemented('doppler.setDefaultBinding')),
      removeBinding: jest.fn(notImplemented('doppler.removeBinding')),
      connectPersonalToken: jest.fn(notImplemented('doppler.connectPersonalToken')),
      disconnectPersonalToken: jest.fn(notImplemented('doppler.disconnectPersonalToken')),
      ...opts.doppler,
    },
    deleteProject: opts.deleteProject ?? jest.fn(notImplemented('deleteProject')),
    deprovisionProject: opts.deprovisionProject ?? jest.fn(notImplemented('deprovisionProject')),
    repairProject: opts.repairProject ?? jest.fn(notImplemented('repairProject')),
    recreateProjectContainer:
      opts.recreateProjectContainer ?? jest.fn(notImplemented('recreateProjectContainer')),
    listModels:
      opts.listModels ??
      jest.fn().mockResolvedValue({
        models: ['claude-sonnet-4-6', 'codex/default', 'deepinfra/zai-org/GLM-5.2'],
        moreModels: ['deepinfra/zai-org/GLM-5.2'],
        default: 'claude-sonnet-4-6',
      }),
    listAvailableRepositories:
      opts.listAvailableRepositories ?? jest.fn(notImplemented('listAvailableRepositories')),
    // A server from before the project's own list: the instance-wide ones serve.
    listProjectAvailableRepositories:
      opts.listProjectAvailableRepositories ?? jest.fn().mockResolvedValue(null),
    disconnectProjectFromGitHub:
      opts.disconnectProjectFromGitHub ?? jest.fn(notImplemented('disconnectProjectFromGitHub')),
    linkProjectToGitHub: opts.linkProjectToGitHub ?? jest.fn(notImplemented('linkProjectToGitHub')),
    linkProject: opts.linkProject ?? jest.fn(notImplemented('linkProject')),
    // A server that predates code-host connections: GitHub only.
    listConnections: opts.listConnections ?? jest.fn().mockResolvedValue(null),
    listConnectionRepositories:
      opts.listConnectionRepositories ?? jest.fn(notImplemented('listConnectionRepositories')),
    listHttpMcpConnections: opts.listHttpMcpConnections ?? jest.fn().mockResolvedValue([]),
    listProjectMcpBindings: opts.listProjectMcpBindings ?? jest.fn().mockResolvedValue([]),
    setProjectMcpBinding:
      opts.setProjectMcpBinding ?? jest.fn(notImplemented('setProjectMcpBinding')),
    disconnectProjectGoogleDriveFolder: jest.fn(
      notImplemented('disconnectProjectGoogleDriveFolder'),
    ),
    projectMcp: {
      listServers: opts.listProjectMcpServers ?? jest.fn().mockResolvedValue([]),
    },
    // Read for people with Manage; a project that was never stopped.
    safeSecrets: {
      emergencyStop: {
        get: jest
          .fn()
          .mockResolvedValue({ projectId: detail.project.id, stopped: false, lastSequence: 0 }),
      },
    },
    people: {
      myGitHub:
        opts.myGitHub ??
        jest.fn().mockResolvedValue({ configured: true, connected: false, login: null }),
    },
  } as unknown as VerityClient;
}

/** `GET /connections` with one Forgejo instance, as the app sees it. */
export const forgejoConnections = (available = true) => ({
  connections: [
    { id: 'forgejo-1', provider: 'forgejo', baseUrl: 'https://git.example.org', label: 'Forgejo' },
  ],
  forgejoProjectsAvailable: available,
});

/** An instance Doppler connection as `GET /doppler/connections` lists it. */
export function dopplerConnection(overrides: Partial<DopplerConnection> = {}): DopplerConnection {
  return {
    id: 'platform',
    label: 'Platform',
    hasToken: true,
    workplaceSlug: null,
    workplaceName: 'Northstar',
    createdAt: '2026-01-01T00:00:00.000Z',
    projectCount: 1,
    ...overrides,
  };
}

/** A project Doppler binding as `GET /projects/:id/doppler/bindings` lists it. */
export function dopplerBinding(
  overrides: Partial<ProjectDopplerBinding> = {},
): ProjectDopplerBinding {
  const binding = {
    id: 'b1',
    connectionId: 'platform',
    connectionLabel: 'Platform',
    dopplerProject: 'portal',
    dopplerConfig: 'prd',
    isDefault: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
  return { ...binding, reference: `${binding.dopplerProject}/${binding.dopplerConfig}` };
}
