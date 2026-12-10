import { AmbiguousGitHubRepositoryError, type ProjectRecord } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import { createAuthTokenRegistry } from './auth.js';
import { GitHubAppTokenMintError, GitHubRepositoryIdRefusedError } from './github-app-token.js';
import { CONTAINER_STOPPED_REASON } from './project-state.js';
import { AmbiguousGitPushError, ProvisioningError } from './provisioner.js';
import {
  app,
  bus,
  conductor,
  ctx,
  worktreeRoot,
  ZERO_USAGE,
} from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

describe('POST /projects', () => {
  it('creates a manually-added project from owner/repo', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { repo: 'heey-global/dev-server' },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      project: {
        owner: 'heey-global',
        repo: 'dev-server',
        containerName: 'verity-heey-global--dev-server',
        imageRef: null,
        state: 'absent',
        provisionError: null,
        provisionWarning: null,
        hiddenAt: null,
        latestReleaseTag: null,
        latestReleaseName: null,
        latestReleaseUrl: null,
        latestReleasePublishedAt: null,
      },
    });
    expect(await ctx.store.getProjectByOwnerRepo('heey-global', 'dev-server')).toMatchObject({
      repo: 'dev-server',
      state: 'absent',
    });
  });

  it('accepts GitHub URL input and image overrides', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { repo: 'https://github.com/heey-global/verity.git', imageRef: 'image:test' },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      project: {
        owner: 'heey-global',
        repo: 'verity',
        imageRef: 'image:test',
      },
    });
  });

  it('400s invalid project identifiers', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { repo: '../..' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid project' });
  });

  it('creates a project with no GitHub repository from a typed name', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { kind: 'local', name: '  My New Project  ' },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      project: {
        name: 'My New Project',
        kind: 'local',
        owner: '__local__',
        repo: 'my-new-project',
        containerName: 'verity-__local__--my-new-project',
        state: 'absent',
      },
    });
    // Pinned at creation so linking to GitHub later cannot move the clone out
    // from under the session worktrees persisted inside it.
    expect(await ctx.store.getProjectByOwnerRepo('__local__', 'my-new-project')).toMatchObject({
      kind: 'local',
      cloneDir: '__local__-my-new-project',
    });
  });

  it('names a repository project as asked and otherwise after its repository', async () => {
    const named = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { repo: 'heey-global/named', name: 'Verity Plattform' },
    });
    expect(named.statusCode).toBe(201);
    expect(named.json()).toMatchObject({
      project: { name: 'Verity Plattform', owner: 'heey-global', repo: 'named' },
    });
    const unnamed = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { repo: 'heey-global/unnamed' },
    });
    expect(unnamed.json()).toMatchObject({ project: { name: 'unnamed' } });
  });

  it('keeps umlauts in the name and spells them out in the directory', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { kind: 'local', name: 'Übersetzungen & Größen' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      project: { name: 'Übersetzungen & Größen', repo: 'ubersetzungen-grossen' },
    });
  });

  it('gives a name without a usable character a directory of its own', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { kind: 'local', name: '!!!' },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ project: { name: '!!!', repo: 'project' } });
  });

  it('400s an empty project name', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { kind: 'local', name: '   ' },
    });
    expect(res.statusCode).toBe(400);
  });

  // Names may repeat; a local add must still never double as a restore: adopting
  // a same-named row would hand back someone else's clone and sessions. So the
  // second project gets its own, numbered directory.
  it('creates a second project of the same name in a directory of its own', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { kind: 'local', name: 'twice' },
    });
    expect(first.statusCode).toBe(201);

    const second = await app.inject({
      method: 'POST',
      url: '/projects',
      payload: { kind: 'local', name: 'Twice' },
    });
    expect(second.statusCode).toBe(201);
    expect(second.json()).toMatchObject({
      project: { name: 'Twice', repo: 'twice-2', cloneDir: '__local__-twice-2' },
    });
    expect(second.json().project.id).not.toBe(first.json().project.id);
  });

  it('gives each of two concurrent local creates of one name its own directory', async () => {
    const [first, second] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/projects',
        payload: { kind: 'local', name: 'Concurrent' },
      }),
      app.inject({
        method: 'POST',
        url: '/projects',
        payload: { kind: 'local', name: 'Concurrent' },
      }),
    ]);
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    const matches = (await ctx.store.listProjects({ includeHidden: true })).filter(
      (project) => project.owner === '__local__' && project.name === 'Concurrent',
    );
    expect(matches.map((project) => project.repo).sort()).toEqual(['concurrent', 'concurrent-2']);
  });
});

describe('GET /projects/:id (#174)', () => {
  it('404s an unknown project id', async () => {
    const res = await app.inject({ method: 'GET', url: '/projects/missing' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'project missing not found' });
  });

  // Detail owns the Repair action, so it must not serve a stale `active` for a
  // container that has already died — that showed "Pause" for a dead sandbox until
  // the next overview poll happened to reconcile it.
  it('serves the live container state, not the cached row', async () => {
    await ctx.store.upsertProject({
      id: 'p-stale',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const reconcileProjectState = vi.fn(async (project: ProjectRecord) => ({
      ...project,
      state: 'failed' as const,
      provisionError: CONTAINER_STOPPED_REASON,
    }));
    const fresh = buildServer({ eventStore: ctx.store, bus, conductor, reconcileProjectState });

    const res = await fresh.inject({ method: 'GET', url: '/projects/p-stale' });

    expect(res.statusCode).toBe(200);
    expect(reconcileProjectState).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p-stale', state: 'active' }),
    );
    expect(res.json()).toMatchObject({
      project: { id: 'p-stale', state: 'failed', provisionError: CONTAINER_STOPPED_REASON },
    });
    await fresh.close();
  });

  it('falls back to the cached row when the container check fails', async () => {
    await ctx.store.upsertProject({
      id: 'p-docker-down',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const fresh = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      reconcileProjectState: () => Promise.reject(new Error('docker unreachable')),
    });

    const res = await fresh.inject({ method: 'GET', url: '/projects/p-docker-down' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ project: { id: 'p-docker-down', state: 'active' } });
    await fresh.close();
  });

  it('returns project detail with only sessions bound to that project', async () => {
    await ctx.store.upsertProject({
      id: 'p-detail',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.upsertProject({
      id: 'p-other',
      owner: 'heey-global',
      repo: 'dev-server',
      containerName: 'dev-heey-global-dev-server',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-project',
      worktree: worktreeRoot,
      model: 'm',
      projectId: 'p-detail',
    });
    await ctx.store.updateProjectSettings('p-detail', {
      dopplerTokenRef: 'doppler://verity/prod',
      defaultBranch: 'main',
    });
    // The default model is each person's own; this request is the administrator's.
    await ctx.store.userProviderConnections.setProjectDefaultModel(
      '00000000-0000-4000-8000-000000000001',
      'p-detail',
      'claude-sonnet-4-6',
    );
    await ctx.store.appendEvent('s-project', { t: 'status', state: 'running' });
    await ctx.store.createSession({
      sessionId: 's-other',
      worktree: '/wt/other',
      model: 'm',
      projectId: 'p-other',
    });
    await ctx.store.createSession({ sessionId: 's-none', worktree: '/wt/none', model: 'm' });

    const res = await app.inject({ method: 'GET', url: '/projects/p-detail' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      project: {
        id: 'p-detail',
        owner: 'heey-global',
        repo: 'verity',
        state: 'active',
      },
      settings: {
        projectId: 'p-detail',
        defaultBranch: 'main',
        defaultModel: 'claude-sonnet-4-6',
      },
      sessions: [
        {
          sessionId: 's-project',
          projectId: 'p-detail',
          status: 'running',
          usage: ZERO_USAGE,
          resumable: true,
        },
      ],
    });
    expect(JSON.stringify(res.json())).not.toContain('doppler://verity/prod');
  });

  // Each person keeps their own default model for a project; setting it needs no
  // management right, and nobody else's view of the project changes.
  it("keeps each person's own project default model", async () => {
    await ctx.store.upsertProject({
      id: 'p-own-default',
      owner: 'heey-global',
      repo: 'own-default',
      containerName: 'dev-heey-global-own-default',
      state: 'active',
    });
    await ctx.db
      .insertInto('users')
      .values({ id: 'lena', role: 'member', status: 'active' })
      .execute();
    const asLena = buildServer({ eventStore: ctx.store, bus, conductor });
    asLena.addHook('onRequest', async (request) => {
      request.localUserId = 'lena';
    });
    try {
      const set = await asLena.inject({
        method: 'PUT',
        url: '/projects/p-own-default/default-model',
        payload: { model: 'codex/gpt-5.5' },
      });
      expect(set.statusCode).toBe(200);
      expect(set.json()).toEqual({ defaultModel: 'codex/gpt-5.5' });
      const hers = await asLena.inject({ method: 'GET', url: '/projects/p-own-default' });
      expect(
        hers.json<{ settings: { defaultModel: string | null } | null }>().settings,
      ).toMatchObject({ defaultModel: 'codex/gpt-5.5' });
      const admins = await app.inject({ method: 'GET', url: '/projects/p-own-default' });
      expect(
        admins.json<{ settings: { defaultModel?: string | null } | null }>().settings
          ?.defaultModel ?? null,
      ).toBeNull();
    } finally {
      await asLena.close();
    }
  });

  it('returns null settings before a project has saved settings', async () => {
    await ctx.store.upsertProject({
      id: 'p-no-settings',
      owner: 'heey-global',
      repo: 'empty',
      containerName: 'dev-heey-global-empty',
      state: 'absent',
    });

    const res = await app.inject({ method: 'GET', url: '/projects/p-no-settings' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ settings: null, sessions: [] });
  });
});

describe('POST /projects/:id/link-github', () => {
  const createLocal = async (id: string, state: 'absent' | 'active' = 'absent'): Promise<void> => {
    await ctx.store.upsertProject({
      id,
      owner: '__local__',
      repo: 'my-project',
      containerName: 'verity-__local__--my-project',
      kind: 'local',
      cloneDir: 'local-my-project',
      state,
    });
  };

  function fakeProvisioner(overrides: Record<string, unknown> = {}) {
    return {
      provision: vi.fn(),
      linkCloneToGitHub: vi.fn(async () => ({})),
      withProjectExclusiveMutation: async <T>(_projectId: string, mutation: () => Promise<T>) =>
        mutation(),
      recreateContainer: vi.fn(
        async (projectId: string) => (await ctx.store.getProject(projectId))!,
      ),
      ...overrides,
    };
  }

  it('links through the selected Forgejo connection without adopting another connection repository', async () => {
    await createLocal('p-forge-link');
    for (const id of ['forge-first', 'forge-second'])
      await ctx.store.forgeConnections.upsert({
        id,
        provider: 'forgejo',
        baseUrl: 'https://forge.test/prefix',
        label: id,
        personalToken: 'fixture',
        githubAppId: null,
        githubAppInstallationId: null,
        githubAppPrivateKey: null,
      });
    await ctx.store.createProject({
      id: 'other-forge-project',
      kind: 'forgejo',
      forgeConnectionId: 'forge-second',
      owner: 'owner',
      repo: 'repo',
      containerName: 'other-forge',
      state: 'active',
    });
    const registry = await createAuthTokenRegistry(ctx.store, { enabled: true });
    const { token } = await registry.mint('forge-admin');
    const provisioner = fakeProvisioner();
    const ghTokenMint = vi.fn(() => Promise.resolve('server-only-fixture'));
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint,
      authRegistry: registry,
      forgejoEnabled: true,
    });
    try {
      const response = await a.inject({
        method: 'POST',
        url: '/projects/p-forge-link/link',
        headers: { authorization: `Bearer ${token}` },
        payload: { repo: 'https://forge.test/prefix/owner/repo.git', connectionId: 'forge-first' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        project: {
          kind: 'forgejo',
          forgeConnectionId: 'forge-first',
          owner: 'owner',
          repo: 'repo',
          cloneDir: 'local-my-project',
        },
      });
      expect(ghTokenMint).toHaveBeenCalledWith({
        owner: 'owner',
        repo: 'repo',
        forgeConnectionId: 'forge-first',
        kind: 'forgejo',
      });
      expect((await ctx.store.getProject('other-forge-project'))?.forgeConnectionId).toBe(
        'forge-second',
      );
    } finally {
      await a.close();
    }
  });

  it('503s when the provisioner cannot link', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects/p1/link-github',
      payload: { repo: 'heey-global/verity' },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'linking a project to GitHub is not configured' });
  });

  // A picker can list a repository the installation does not cover. If the
  // mint's refusal is swallowed, the operator sees "authentication unavailable"
  // with nothing in the log saying the repository is outside the installation.
  it.each([
    [422, 409, /refused a token for heey-global\/sellfast \(HTTP 422\).*repository access/],
    [401, 502, /rejected the Verity GitHub App \(HTTP 401\)/],
    [500, 502, /could not issue a token for heey-global\/sellfast \(HTTP 500\)/],
    // 0: a failure that is not a GitHub refusal; its message stays in the log.
    [0, 502, /^Could not get a GitHub token for heey-global\/sellfast\. Check the server log/],
    // -1: a recorded repository ID GitHub refuses; -2: several IDs under the name.
    [-1, 409, /repository ID 4242, which Verity has recorded for heey-global\/sellfast/],
    [-2, 409, /more than one GitHub repository recorded under heey-global\/sellfast/],
  ])(
    'reports GitHub refusing the target token (HTTP %i) instead of a bare 503',
    async (githubStatus, statusCode, message) => {
      await createLocal(`p-link-refused-${String(githubStatus)}`);
      const provisioner = fakeProvisioner();
      const a = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        provisioner,
        ghTokenMint: () =>
          Promise.reject(
            githubStatus === 0
              ? new Error('cannot read /internal/key-path')
              : githubStatus === -1
                ? new GitHubRepositoryIdRefusedError('4242')
                : githubStatus === -2
                  ? new AmbiguousGitHubRepositoryError('heey-global', 'sellfast')
                  : new GitHubAppTokenMintError(githubStatus),
          ),
      });
      try {
        const res = await a.inject({
          method: 'POST',
          url: `/projects/p-link-refused-${String(githubStatus)}/link-github`,
          payload: { repo: 'heey-global/sellfast' },
        });
        expect(res.statusCode).toBe(statusCode);
        expect(res.json<{ error: string }>().error).toMatch(message);
        expect(res.body).not.toContain('/internal/key-path');
        expect(provisioner.linkCloneToGitHub).not.toHaveBeenCalled();
        // The target was never reserved, so a retry after fixing GitHub can claim it.
        expect(await ctx.store.getProject(`p-link-refused-${String(githubStatus)}`)).toMatchObject({
          kind: 'local',
        });
      } finally {
        await a.close();
      }
    },
  );

  it('pushes the clone, rewrites the identity, and recreates the sandbox', async () => {
    await createLocal('p-link', 'active');
    const provisioner = fakeProvisioner();
    const ghTokenMint = vi.fn(async () => 'gh-token');
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint,
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-link/link-github',
        payload: { repo: 'https://github.com/heey-global/verity.git' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        project: { id: 'p-link', owner: 'heey-global', repo: 'verity', kind: 'github' },
      });
      // Scoped to the TARGET repo, not the project\u2019s current local identity.
      expect(ghTokenMint).toHaveBeenCalledWith({ owner: 'heey-global', repo: 'verity' });
      expect(provisioner.linkCloneToGitHub).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'p-link', kind: 'local' }),
        { owner: 'heey-global', repo: 'verity' },
        'gh-token',
      );
      expect(provisioner.recreateContainer).toHaveBeenCalledWith('p-link', {
        confirmWarnings: true,
        initiator: { kind: 'user', userId: null },
      });
      // The clone never moves: session worktree paths are persisted under it.
      expect(await ctx.store.getProject('p-link')).toMatchObject({
        kind: 'github',
        cloneDir: 'local-my-project',
      });
    } finally {
      await a.close();
    }
  });

  it('returns the pull request the history arrived on, so the operator merges it', async () => {
    await createLocal('p-link-pr', 'active');
    const provisioner = fakeProvisioner({
      linkCloneToGitHub: vi.fn(async () => ({
        importBranch: 'verity/import-main',
        pullRequest: { number: 12, url: 'https://github.com/heey-global/verity/pull/12' },
      })),
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: async () => 'gh-token',
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-link-pr/link-github',
        payload: { repo: 'heey-global/verity' },
      });

      expect(res.statusCode).toBe(200);
      // Without this the app reports "connected" while the files sit on a branch
      // nobody has been told about.
      expect(res.json()).toMatchObject({
        project: { id: 'p-link-pr', kind: 'github' },
        importBranch: 'verity/import-main',
        pullRequest: { number: 12, url: 'https://github.com/heey-global/verity/pull/12' },
      });
    } finally {
      await a.close();
    }
  });

  it('reports a branch whose pull request could not be opened', async () => {
    await createLocal('p-link-nopr', 'active');
    const provisioner = fakeProvisioner({
      linkCloneToGitHub: vi.fn(async () => ({
        importBranch: 'verity/import-main',
        pullRequestError: 'GitHub declined to open the pull request: rules',
      })),
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: async () => 'gh-token',
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-link-nopr/link-github',
        payload: { repo: 'heey-global/verity' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        importBranch: 'verity/import-main',
        pullRequestError: 'GitHub declined to open the pull request: rules',
      });
      expect(res.json()).not.toHaveProperty('pullRequest');
    } finally {
      await a.close();
    }
  });

  it('does not recreate a sandbox that was never started', async () => {
    await createLocal('p-absent');
    const provisioner = fakeProvisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: async () => 'gh-token',
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-absent/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(200);
      expect(provisioner.recreateContainer).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('503s before reserving or pushing when target-scoped authentication is unavailable', async () => {
    await createLocal('p-no-auth');
    const provisioner = fakeProvisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, provisioner });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-no-auth/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({
        error: 'GitHub authentication is unavailable for this repository',
      });
      expect(provisioner.linkCloneToGitHub).not.toHaveBeenCalled();
      await expect(
        ctx.db
          .selectFrom('project_identity_claims')
          .selectAll()
          .where('owner', '=', 'heey-global')
          .where('repo', '=', 'verity')
          .execute(),
      ).resolves.toEqual([]);
    } finally {
      await a.close();
    }
  });

  it('keeps the local identity when publishing the clone fails', async () => {
    await createLocal('p-push-fails');
    const provisioner = fakeProvisioner({
      linkCloneToGitHub: vi.fn(async () => {
        throw new ProvisioningError('the GitHub repository is not empty');
      }),
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: async () => 'gh-token',
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-push-fails/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'the GitHub repository is not empty' });
      expect(await ctx.store.getProject('p-push-fails')).toMatchObject({
        owner: '__local__',
        repo: 'my-project',
        kind: 'local',
      });
    } finally {
      await a.close();
    }
  });

  it('keeps the local slug reserved until a failed publication finishes', async () => {
    await createLocal('p-race');
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const provisioner = fakeProvisioner({
      linkCloneToGitHub: vi.fn(async () => {
        entered();
        await gate;
        throw new ProvisioningError('publication failed');
      }),
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: async () => 'gh-token',
    });
    try {
      const linking = a.inject({
        method: 'POST',
        url: '/projects/p-race/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      await started;
      const concurrentCreate = await a.inject({
        method: 'POST',
        url: '/projects',
        payload: { kind: 'local', name: 'My Project' },
      });
      // Same name, but the reserved directory stays with the project being linked.
      expect(concurrentCreate.statusCode).toBe(201);
      expect(concurrentCreate.json()).toMatchObject({
        project: { name: 'My Project', repo: 'my-project-2' },
      });
      release();
      expect((await linking).statusCode).toBe(409);
      expect(await ctx.store.getProject('p-race')).toMatchObject({
        owner: '__local__',
        repo: 'my-project',
        kind: 'local',
      });
    } finally {
      await a.close();
    }
  });

  it('retries finalization after publication succeeded but persistence failed', async () => {
    await createLocal('p-finalize');
    const provisioner = fakeProvisioner();
    const originalLink = ctx.store.linkProjectToGitHub.bind(ctx.store);
    const persistenceFailure = new Error('simulated database outage');
    const linkSpy = vi
      .spyOn(ctx.store, 'linkProjectToGitHub')
      .mockRejectedValueOnce(persistenceFailure)
      .mockImplementation(originalLink);
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: async () => 'gh-token',
    });
    try {
      const first = await a.inject({
        method: 'POST',
        url: '/projects/p-finalize/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      expect(first.statusCode).toBe(409);
      expect(first.json().error).toMatch(/published.*retry/);
      expect(await ctx.store.getProject('p-finalize')).toMatchObject({ kind: 'local' });

      const retry = await a.inject({
        method: 'POST',
        url: '/projects/p-finalize/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      expect(retry.statusCode).toBe(200);
      expect(await ctx.store.getProject('p-finalize')).toMatchObject({
        kind: 'github',
        owner: 'heey-global',
        repo: 'verity',
      });
    } finally {
      linkSpy.mockRestore();
      await a.close();
    }
  });

  it('404s an unknown project', async () => {
    const provisioner = fakeProvisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: async () => 'gh-token',
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/unknown/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(404);
      expect(provisioner.linkCloneToGitHub).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('409s when the project mutation barrier finds an active turn', async () => {
    await createLocal('p-busy');
    const provisioner = fakeProvisioner({
      withProjectExclusiveMutation: vi.fn(async () => {
        throw new ProvisioningError('project p-busy has a turn in flight');
      }),
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: async () => 'gh-token',
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-busy/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toMatch(/turn in flight/);
      expect(provisioner.linkCloneToGitHub).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('409s a project that already has a GitHub repository', async () => {
    await ctx.store.upsertProject({
      id: 'p-github',
      owner: 'heey-global',
      repo: 'dev-server',
      containerName: 'verity-heey-global--dev-server',
      state: 'active',
    });
    const provisioner = fakeProvisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, provisioner });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-github/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({
        error: 'this project is already backed by a GitHub repository',
      });
      expect(provisioner.linkCloneToGitHub).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('400s an invalid or reserved link target', async () => {
    await createLocal('p-bad');
    const provisioner = fakeProvisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, provisioner });
    try {
      for (const repo of ['../..', '__local__/other']) {
        const res = await a.inject({
          method: 'POST',
          url: '/projects/p-bad/link-github',
          payload: { repo },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: 'invalid repository' });
      }
      expect(provisioner.linkCloneToGitHub).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  // A repository may back several projects: linking to one that already has a
  // project creates a separate project instead of refusing or merging.
  it('links a local project to a repository another project already uses', async () => {
    await ctx.store.upsertProject({
      id: 'p-existing',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'verity-heey-global--verity',
      state: 'active',
    });
    await createLocal('p-dup');
    const provisioner = fakeProvisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: vi.fn(async () => 'gh-token'),
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-dup/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        project: { id: 'p-dup', owner: 'heey-global', repo: 'verity', repositoryInstance: 2 },
      });
      expect(provisioner.linkCloneToGitHub).toHaveBeenCalled();
      expect(await ctx.store.getProject('p-existing')).toMatchObject({
        owner: 'heey-global',
        repo: 'verity',
        state: 'active',
        repositoryInstance: 1,
      });
    } finally {
      await a.close();
    }
  });

  // The installation sync registers every repository the GitHub App can see —
  // including one created seconds ago for exactly this purpose. Reporting that
  // bookkeeping row as "already registered" made linking unreachable for every
  // repository the route could actually push to.
  it('adopts the installation-sync placeholder for the target repository', async () => {
    await ctx.store.upsertProject({
      id: 'p-placeholder',
      owner: 'heey-global',
      repo: 'immobilien',
      containerName: 'verity-heey-global--immobilien',
      state: 'absent',
    });
    await createLocal('p-adopt', 'active');
    const provisioner = fakeProvisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: vi.fn(async () => 'gh-token'),
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-adopt/link-github',
        payload: { repo: 'heey-global/immobilien' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        project: { id: 'p-adopt', owner: 'heey-global', repo: 'immobilien', kind: 'github' },
      });
      expect(provisioner.linkCloneToGitHub).toHaveBeenCalled();
      expect(await ctx.store.getProject('p-placeholder')).toBeUndefined();
    } finally {
      await a.close();
    }
  });

  // The narrow half of adoption: a project someone actually worked in is never
  // deleted out from under its sessions; the link becomes a separate project.
  it('keeps a worked-in project of the target repository and links alongside it', async () => {
    await ctx.store.upsertProject({
      id: 'p-worked-in',
      owner: 'example-org',
      repo: 'sample-app',
      containerName: 'verity-example-org--sample-app',
      state: 'absent',
    });
    await ctx.store.createSession({
      sessionId: 's-worked-in',
      worktree: '/wt/worked-in',
      model: 'claude-sonnet-4-6',
      projectId: 'p-worked-in',
    });
    await createLocal('p-collide', 'active');
    const provisioner = fakeProvisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: vi.fn(async () => 'gh-token'),
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-collide/link-github',
        payload: { repo: 'example-org/sample-app' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ project: { id: 'p-collide', repositoryInstance: 2 } });
      expect(await ctx.store.getProject('p-worked-in')).toBeDefined();
      expect((await ctx.store.getSession('s-worked-in'))?.projectId).toBe('p-worked-in');
    } finally {
      await a.close();
    }
  });

  // A failed push must leave the project local and retryable rather than pointing
  // at a repository it never reached. A sync placeholder remains intact too:
  // reservation only borrows its claim until publication succeeds.
  it('keeps the project local when the push fails', async () => {
    await ctx.store.upsertProject({
      id: 'p-fail-placeholder',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'verity-heey-global--verity',
      state: 'absent',
    });
    await createLocal('p-fail');
    const provisioner = fakeProvisioner({
      linkCloneToGitHub: vi.fn(async () => {
        throw new ProvisioningError('pushing main to heey-global/verity failed');
      }),
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: async () => 'gh-token',
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-fail/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'pushing main to heey-global/verity failed' });
      expect(await ctx.store.getProject('p-fail')).toMatchObject({
        kind: 'local',
        owner: '__local__',
        repo: 'my-project',
      });
      expect(await ctx.store.getProject('p-fail-placeholder')).toBeDefined();
      expect(
        await ctx.db
          .selectFrom('project_identity_claims')
          .select('project_id')
          .where('owner', '=', 'heey-global')
          .where('repo', '=', 'verity')
          .executeTakeFirst(),
      ).toEqual({ project_id: 'p-fail-placeholder' });
    } finally {
      await a.close();
    }
  });

  it('releases the durable target claim after a generic pre-push failure', async () => {
    await createLocal('p-git-fails');
    const provisioner = fakeProvisioner({
      linkCloneToGitHub: vi.fn(async () => {
        throw new Error('git setup failed');
      }),
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: async () => 'gh-token',
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-git-fails/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(500);
      await expect(
        ctx.db
          .selectFrom('project_identity_claims')
          .selectAll()
          .where('owner', '=', 'heey-global')
          .where('repo', '=', 'verity')
          .execute(),
      ).resolves.toEqual([]);
    } finally {
      await a.close();
    }
  });

  it('retains the durable target claim after an ambiguous push result', async () => {
    await createLocal('p-ambiguous');
    const provisioner = fakeProvisioner({
      linkCloneToGitHub: vi.fn(async () => {
        throw new AmbiguousGitPushError('push result is ambiguous');
      }),
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      ghTokenMint: async () => 'gh-token',
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/projects/p-ambiguous/link-github',
        payload: { repo: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(409);
      await expect(
        ctx.db
          .selectFrom('project_identity_claims')
          .select('project_id')
          .where('owner', '=', 'heey-global')
          .where('repo', '=', 'verity')
          .executeTakeFirst(),
      ).resolves.toEqual({ project_id: 'p-ambiguous' });

      const differentTarget = await a.inject({
        method: 'POST',
        url: '/projects/p-ambiguous/link-github',
        payload: { repo: 'heey-global/other' },
      });
      expect(differentTarget.statusCode).toBe(409);
      expect(provisioner.linkCloneToGitHub).toHaveBeenCalledTimes(1);
      await expect(
        ctx.db
          .selectFrom('project_identity_claims')
          .select(['owner', 'repo'])
          .where('project_id', '=', 'p-ambiguous')
          .where('owner', '<>', '__local__')
          .execute(),
      ).resolves.toEqual([{ owner: 'heey-global', repo: 'verity' }]);
    } finally {
      await a.close();
    }
  });
});
