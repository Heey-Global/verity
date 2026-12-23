import type { Backend } from '@verity/session';
import { type ProjectRecord } from '@verity/store';
import { mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createCachedProjectTokenMint,
  createGitHubAppProjectTokenMint,
} from './github-app-token.js';
import {
  app,
  bus,
  conductor,
  ctx,
  startSession,
  worktreeRoot,
} from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

describe('POST /sessions with project field (#174)', () => {
  const mockProject: ProjectRecord = {
    id: 'p1',
    name: 'Fixture project',
    owner: 'heey-global',
    repo: 'verity',
    containerName: 'dev-heey-global-verity',
    imageRef: null,
    state: 'active',
    provisionError: null,
    provisionWarning: null,
    hiddenAt: null,
    latestReleaseTag: null,
    latestReleaseName: null,
    latestReleaseUrl: null,
    latestReleasePublishedAt: null,
    createdAt: new Date('2026-06-26T00:00:00.000Z'),
    updatedAt: new Date('2026-06-26T00:00:00.000Z'),
    stateChangedAt: new Date('2026-06-26T00:00:00.000Z'),
  };

  function fakeProvisioner() {
    return {
      provision: vi.fn(async (projectId: string): Promise<ProjectRecord> => ({
        ...mockProject,
        id: projectId,
      })),
    };
  }

  const fakeProjectBackend = (_project: unknown, selected: Backend) => selected;
  const fakeProjectWorktrees = () => ({
    add: vi.fn(
      async (branch: string) =>
        `/data/dev/heey-global-verity/.verity-sessions/${branch.replace(/\//g, '-')}`,
    ),
    remove: vi.fn(async () => undefined),
  });
  type ProjectSettingsPatchForTest = {
    dopplerTokenRef?: string | null;
    defaultBranch?: string | null;
    defaultModel?: string | null;
    allowedAgents?: ('claude' | 'codex' | 'opencode')[] | null;
  };
  const updateProjectSettings = (projectId: string, patch: ProjectSettingsPatchForTest) =>
    (
      ctx.store as unknown as {
        updateProjectSettings: (
          projectId: string,
          patch: ProjectSettingsPatchForTest,
        ) => Promise<unknown>;
      }
    ).updateProjectSettings(projectId, patch);

  it('503s when no provisioner is configured and project is specified', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions',
      payload: { prompt: 'go', project: 'heey-global/verity' },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'multi-repo provisioning is not configured' });
  });

  it('404s Verity Control project spawns until advanced mode is enabled', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions',
      payload: { project: 'verity/control', name: 'Server admin' },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'project verity/control is not in the fleet registry' });
    expect(startSession).not.toHaveBeenCalled();
  });

  it('creates Verity Control sessions without multi-repo provisioning', async () => {
    await ctx.store.updateVeritySettings({
      advancedModeEnabled: true,
      codexAuthJson: '{"tokens":{"access_token":"codex-fixture"}}',
    });

    const res = await app.inject({
      method: 'POST',
      url: '/sessions',
      payload: { project: 'verity/control', name: 'Server admin', model: 'codex/default' },
    });

    expect(res.statusCode).toBe(201);
    const { sessionId }: { sessionId: string } = res.json();
    const session = await ctx.store.getSession(sessionId);
    expect(session).toMatchObject({
      sessionId,
      name: 'Server admin',
      projectId: 'verity-control',
      model: 'codex/default',
    });
    expect(session?.worktree.startsWith(worktreeRoot)).toBe(true);
    expect(startSession).not.toHaveBeenCalled();
    expect(await ctx.store.getEvents(sessionId)).toEqual([]);
    expect(await ctx.store.consumePendingNotes(sessionId)).toEqual([]);
  });

  it('enforces allowed agents before allocating a Verity Control worktree', async () => {
    await ctx.store.updateVeritySettings({ advancedModeEnabled: true });
    await app.inject({ method: 'GET', url: '/projects' });
    await ctx.store.updateProjectSettings('verity-control', { allowedAgents: ['claude'] });
    const before = readdirSync(worktreeRoot);
    const res = await app.inject({
      method: 'POST',
      url: '/sessions',
      payload: { project: 'verity/control', model: 'codex/default' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'Codex is not allowed in this project.' });
    expect(readdirSync(worktreeRoot)).toEqual(before);
  });

  it('503s when project clone root is missing and project is specified', async () => {
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: fakeProvisioner(),
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', project: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ error: 'multi-repo provisioning is not configured' });
    } finally {
      await a.close();
    }
  });

  it('rejects an invalid project format with 400', async () => {
    const p = fakeProvisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: p,
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', project: '../etc/passwd' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid request' });
      expect(p.provision).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('404s when the project is not in the fleet registry', async () => {
    const p = fakeProvisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: p,
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', project: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({
        error: 'project heey-global/verity is not in the fleet registry',
      });
      expect(p.provision).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('404s when a project id is not in the fleet registry', async () => {
    const p = fakeProvisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: p,
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { projectId: 'missing-project' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({
        error: 'project missing-project is not in the fleet registry',
      });
      expect(p.provision).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  // A soft-deleted project keeps its row so the installation sync can't
  // resurrect it — but spawning against it would re-provision the very project
  // the operator deleted (`state='absent'` goes straight to the provisioner)
  // and leave the new session bound to a project nothing lists.
  it('404s a spawn for a soft-deleted project instead of re-provisioning it', async () => {
    await ctx.store.upsertProject({
      id: 'p-spawn-hidden',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'absent',
    });
    await ctx.store.hideProject('p-spawn-hidden');
    const p = fakeProvisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: p,
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { projectId: 'p-spawn-hidden' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({
        error: 'project p-spawn-hidden is not in the fleet registry',
      });
      expect(p.provision).not.toHaveBeenCalled();
      expect(await ctx.store.listSessions()).toHaveLength(0);
    } finally {
      await a.close();
    }
  });

  // The check above reads the project a worktree-creation before the insert, so
  // a delete that lands in between slips past it. `createSession` is where the
  // two are ordered against each other — it refuses a hidden project — and the
  // spawn has to answer with the same 404 rather than a 500, having cleaned up
  // the worktree the project delete has no session row to find.
  it('404s a spawn whose project is deleted while it provisions', async () => {
    await ctx.store.upsertProject({
      id: 'p-spawn-raced',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const worktree = '/data/dev/heey-global-verity/.verity-sessions/agent-raced';
    const projectWorktrees = fakeProjectWorktrees();
    projectWorktrees.add.mockImplementationOnce(async () => {
      await ctx.store.hideProject('p-spawn-raced');
      return worktree;
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: fakeProvisioner(),
      projectCloneRoot: '/data/dev/',
      projectBackend: fakeProjectBackend,
      projectWorktrees: () => projectWorktrees,
      worktrees: { add: vi.fn(async () => '/wt/raced'), remove: vi.fn(async () => {}) },
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', projectId: 'p-spawn-raced' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({
        error: 'project p-spawn-raced is not in the fleet registry',
      });
      expect(await ctx.store.listSessions()).toHaveLength(0);
      expect(projectWorktrees.remove).toHaveBeenCalledWith(worktree);
    } finally {
      await a.close();
    }
  });

  it('rejects OpenCode-routed models for project sessions before provisioning', async () => {
    const p = fakeProvisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: p,
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: {
          prompt: 'go',
          project: 'heey-global/verity',
          model: 'deepinfra/moonshotai/Kimi-K2.6',
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error:
          'project sessions currently support Claude, Codex, and configured OpenCode models only',
      });
      expect(p.provision).not.toHaveBeenCalled();
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('returns 202 awaitingProvisioning when the project is not active', async () => {
    // Upsert a project in 'absent' state
    await ctx.store.upsertProject({
      id: 'p-absent',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'absent',
    });
    const p = fakeProvisioner();
    p.provision.mockResolvedValue({
      id: 'p-absent',
      name: 'Fixture project',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      imageRef: null,
      state: 'absent',
      provisionError: null,
      provisionWarning: null,
      hiddenAt: null,
      latestReleaseTag: null,
      latestReleaseName: null,
      latestReleaseUrl: null,
      latestReleasePublishedAt: null,
      createdAt: new Date('2026-06-26T00:00:00.000Z'),
      updatedAt: new Date('2026-06-26T00:00:00.000Z'),
      stateChangedAt: new Date('2026-06-26T00:00:00.000Z'),
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: p,
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', project: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(202);
      const body = res.json();
      expect(body.awaitingProvisioning).toBe(true);
      expect(body.project).toMatchObject({
        id: 'p-absent',
        owner: 'heey-global',
        repo: 'verity',
        state: 'absent',
      });
      // Serialized like every other project payload. The raw row was handed out
      // here instead, which put internal columns on the wire and produced a body
      // no client schema accepts, so the app reported a schema dump where
      // "provisioning, try again shortly" belongs.
      expect(body.project).not.toHaveProperty('hiddenAt');
      expect(body.project).not.toHaveProperty('sleepCompatibilityFingerprint');
      expect(body.project).toHaveProperty('sandboxUpdate');
      expect(body.project).toHaveProperty('toolkitDrift', null);
      // The provisioner was fired asynchronously (fire-and-forget)
      expect(p.provision).toHaveBeenCalledWith('p-absent', {
        confirmWarnings: false,
        initiator: { kind: 'user', userId: null },
      });
      // No session was started (we returned early)
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('creates normally and binds session to project when state is active', async () => {
    await ctx.store.upsertProject({
      id: 'p-active',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const projectWorktrees = fakeProjectWorktrees();
    projectWorktrees.add.mockResolvedValueOnce(
      '/data/dev/heey-global-verity/.verity-sessions/agent-abc',
    );
    const refreshProjectToken = vi.fn(async () => undefined);
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: fakeProvisioner(),
      projectCloneRoot: '/data/dev/',
      projectBackend: fakeProjectBackend,
      refreshProjectToken,
      projectWorktrees: () => projectWorktrees,
      worktrees: { add: vi.fn(async () => '/wt/s-proj'), remove: vi.fn(async () => {}) },
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', project: 'heey-global/verity' },
      });
      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      expect(projectWorktrees.add).toHaveBeenCalled();
      expect(refreshProjectToken).toHaveBeenCalledWith(expect.objectContaining({ id: 'p-active' }));
      expect(refreshProjectToken.mock.invocationCallOrder[0]).toBeLessThan(
        projectWorktrees.add.mock.invocationCallOrder[0]!,
      );
      const session = await ctx.store.getSession(sessionId);
      expect(session?.projectId).toBe('p-active');
      expect(session?.worktree).toBe('/data/dev/heey-global-verity/.verity-sessions/agent-abc');
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('creates a persisted Forgejo session alongside GitHub without contacting GitHub', async () => {
    await ctx.store.forgeConnections.upsert({
      id: 'forgejo-session',
      provider: 'forgejo',
      baseUrl: 'https://forge.example:3000',
      label: 'Forgejo',
      personalToken: 'forgejo-fixture',
      githubAppId: null,
      githubAppInstallationId: null,
      githubAppPrivateKey: null,
    });
    await ctx.store.upsertProject({
      id: 'p-active',
      kind: 'forgejo',
      forgeConnectionId: 'forgejo-session',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.upsertProject({
      id: 'parallel-github',
      owner: 'heey-global',
      repo: 'github-repo',
      containerName: 'dev-github-repo',
      state: 'active',
      kind: 'github',
    });
    const githubFetch = vi.fn(async () => ({ ok: false, status: 422, json: async () => ({}) }));
    const cachedMint = createCachedProjectTokenMint(
      createGitHubAppProjectTokenMint({
        appId: '123',
        defaultInstallationId: '456',
        privateKeyPath: '/unused/github.pem',
        fetch: githubFetch,
      }),
    );
    const projectWorktrees = fakeProjectWorktrees();
    projectWorktrees.add.mockResolvedValueOnce(
      '/data/dev/heey-global-verity/.verity-sessions/agent-abc',
    );
    const refreshProjectToken = vi.fn(async (project: Parameters<typeof cachedMint>[0]) => {
      await cachedMint.strict(project);
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: fakeProvisioner(),
      projectCloneRoot: '/data/dev/',
      projectBackend: fakeProjectBackend,
      refreshProjectToken,
      projectWorktrees: () => projectWorktrees,
      worktrees: { add: vi.fn(async () => '/wt/s-proj'), remove: vi.fn(async () => {}) },
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', projectId: 'p-active' },
      });
      expect(res.statusCode).toBe(201);
      expect(githubFetch).not.toHaveBeenCalled();
      const { sessionId }: { sessionId: string } = res.json();
      expect(projectWorktrees.add).toHaveBeenCalled();
      expect(refreshProjectToken).toHaveBeenCalledWith(expect.objectContaining({ id: 'p-active' }));
      expect(refreshProjectToken.mock.invocationCallOrder[0]).toBeLessThan(
        projectWorktrees.add.mock.invocationCallOrder[0]!,
      );
      const session = await ctx.store.getSession(sessionId);
      expect(session?.projectId).toBe('p-active');
      expect(session?.worktree).toBe('/data/dev/heey-global-verity/.verity-sessions/agent-abc');
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  // A Sandbox in a sleep lifecycle state is provisioned, not missing: its clone and
  // worktrees are on the host, and `publicProject` even reports it to clients as
  // `active`. Routing the spawn to the provisioner claimed the row for `cloning` —
  // which drops the compatibility fingerprint the wake needs — and rebuilt the very
  // container the sleep was retaining, while the app got a 202 for a project it was
  // told is up. All three states are covered because all three reach this branch and
  // all three own a container the provisioner would destroy.
  it.each(['sleeping', 'sleeping_starting', 'waking'] as const)(
    'spawns into a %s project without provisioning it',
    async (state) => {
      const projectId = `p-${state}`;
      await ctx.store.upsertProject({
        id: projectId,
        owner: 'heey-global',
        repo: 'verity',
        containerName: 'dev-heey-global-verity',
        state: 'active',
      });
      await ctx.store.updateProjectSleepState(projectId, state, {
        sleepCompatibilityFingerprint: 'fingerprint-1',
        sleepingSince: state === 'sleeping' ? new Date('2026-06-26T00:00:00.000Z') : null,
        wakeStartedAt: state === 'waking' ? new Date('2026-06-26T00:01:00.000Z') : null,
      });
      const p = fakeProvisioner();
      const projectWorktrees = fakeProjectWorktrees();
      const a = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        provisioner: p,
        projectCloneRoot: '/data/dev/',
        projectBackend: fakeProjectBackend,
        projectWorktrees: () => projectWorktrees,
        worktrees: { add: vi.fn(async () => '/wt/s-asleep'), remove: vi.fn(async () => {}) },
      });
      try {
        const res = await a.inject({
          method: 'POST',
          url: '/sessions',
          payload: { prompt: 'go', projectId },
        });
        expect(res.statusCode).toBe(201);
        const { sessionId }: { sessionId: string } = res.json();
        const session = await ctx.store.getSession(sessionId);
        expect(session?.projectId).toBe(projectId);
        // The worktree comes from the project's clone on the host, which the sleep
        // never touched — a spawn needs no running container. Assert the call and a
        // concrete path under that clone: comparing against an absent mock result is
        // `undefined === undefined`, which would hold for a session that got no
        // worktree at all.
        expect(projectWorktrees.add).toHaveBeenCalledTimes(1);
        expect(session?.worktree).toMatch(/^\/data\/dev\/heey-global-verity\/\.verity-sessions\/./);
        expect(session?.worktree).toBe(await projectWorktrees.add.mock.results[0]?.value);
        expect(p.provision).not.toHaveBeenCalled();
        // The spawn leaves the Sandbox where it found it — the first turn is what
        // wakes it, and the fingerprint that wake depends on is still there.
        const after = await ctx.store.getProject(projectId);
        expect(after?.state).toBe(state);
        expect(after?.sleepCompatibilityFingerprint).toBe('fingerprint-1');
      } finally {
        await a.close();
      }
    },
  );

  it('creates a session for a local project addressed by project id', async () => {
    await ctx.store.createProject({
      id: 'p-local-active',
      kind: 'local',
      owner: '__local__',
      repo: 'my-project',
      cloneDir: '__local__-my-project',
      containerName: 'verity-__local__--my-project',
      state: 'active',
    });
    const dataRoot = mkdtempSync(join(worktreeRoot, 'local-documents-'));
    const projectWorktrees = fakeProjectWorktrees();
    projectWorktrees.add.mockResolvedValueOnce(
      '/data/dev/__local__-my-project/.verity-sessions/agent-local',
    );
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: fakeProvisioner(),
      dataRoot,
      projectCloneRoot: join(dataRoot, 'workspaces'),
      projectBackend: fakeProjectBackend,
      projectWorktrees: () => projectWorktrees,
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { projectId: 'p-local-active' },
      });

      expect(res.statusCode).toBe(201);
      expect(projectWorktrees.add).toHaveBeenCalledOnce();
      const { sessionId }: { sessionId: string } = res.json();
      expect(await ctx.store.getSession(sessionId)).toMatchObject({
        sessionId,
        projectId: 'p-local-active',
        worktree: '/data/dev/__local__-my-project/.verity-sessions/agent-local',
      });
    } finally {
      await a.close();
    }
  });

  // A member sees only the sessions of projects they can read, and may start one
  // only where they can work; a legacy session outside any project stays hidden,
  // and nobody may start a new one there.
  it("lists and starts sessions only within a member's projects", async () => {
    for (const id of ['p-mine', 'p-other']) {
      await ctx.store.upsertProject({
        id,
        owner: 'heey-global',
        repo: id,
        containerName: `dev-${id}`,
        state: 'active',
      });
    }
    await ctx.db
      .insertInto('users')
      .values({ id: 'reader', role: 'member', status: 'active' })
      .execute();
    await ctx.db
      .insertInto('project_memberships')
      .values({
        project_id: 'p-mine',
        user_id: 'reader',
        can_read: true,
        can_execute: false,
        can_manage: false,
      })
      .execute();
    await ctx.store.createSession({
      sessionId: 's-mine',
      worktree: '/wt/s-mine',
      model: 'm',
      projectId: 'p-mine',
    });
    await ctx.store.createSession({
      sessionId: 's-other',
      worktree: '/wt/s-other',
      model: 'm',
      projectId: 'p-other',
    });
    await ctx.store.createSession({ sessionId: 's-none', worktree: '/wt/s-none', model: 'm' });
    const asReader = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: fakeProvisioner(),
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
      projectWorktrees: () => fakeProjectWorktrees(),
      worktrees: { add: vi.fn(async () => '/wt/new'), remove: vi.fn(async () => {}) },
    });
    asReader.addHook('onRequest', async (request) => {
      request.localUserId = 'reader';
    });
    try {
      const listed = await asReader.inject({ method: 'GET', url: '/sessions' });
      expect(listed.json<{ sessionId: string }[]>().map((session) => session.sessionId)).toEqual([
        's-mine',
      ]);
      const inProject = await asReader.inject({
        method: 'POST',
        url: '/sessions',
        payload: { projectId: 'p-mine' },
      });
      expect(inProject.statusCode).toBe(403);
      const elsewhere = await asReader.inject({
        method: 'POST',
        url: '/sessions',
        payload: { projectId: 'p-other' },
      });
      expect(elsewhere.statusCode).toBe(404);
      const outside = await asReader.inject({ method: 'POST', url: '/sessions', payload: {} });
      expect(outside.statusCode).toBe(400);
      expect(outside.json()).toEqual({ error: 'Sessions need a project' });
    } finally {
      await asReader.close();
    }
  });

  it('uses the project default model when no model is supplied', async () => {
    await ctx.store.upsertProject({
      id: 'p-default-model',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    // The person's own project default, used because they have a Codex account.
    await ctx.store.updateVeritySettings({ codexAuthJson: '{"tokens":{"access_token":"codex"}}' });
    await ctx.store.userProviderConnections.setProjectDefaultModel(
      '00000000-0000-4000-8000-000000000001',
      'p-default-model',
      'codex/default',
    );
    const projectWorktrees = fakeProjectWorktrees();
    projectWorktrees.add.mockResolvedValueOnce(
      '/data/dev/heey-global-verity/.verity-sessions/agent-default-model',
    );
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: fakeProvisioner(),
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
      projectWorktrees: () => projectWorktrees,
      worktrees: { add: vi.fn(async () => '/wt/s-default-model'), remove: vi.fn(async () => {}) },
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', project: 'heey-global/verity' },
      });

      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      expect((await ctx.store.getSession(sessionId))?.model).toBe('codex/default');
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('lets an explicit project spawn model override the project default model', async () => {
    await ctx.store.upsertProject({
      id: 'p-default-model-override',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await updateProjectSettings('p-default-model-override', { defaultModel: 'codex/default' });
    const projectWorktrees = fakeProjectWorktrees();
    projectWorktrees.add.mockResolvedValueOnce(
      '/data/dev/heey-global-verity/.verity-sessions/agent-default-model-override',
    );
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: fakeProvisioner(),
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
      projectWorktrees: () => projectWorktrees,
      worktrees: {
        add: vi.fn(async () => '/wt/s-default-model-override'),
        remove: vi.fn(async () => {}),
      },
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: {
          prompt: 'go',
          project: 'heey-global/verity',
          model: 'claude-sonnet-4-6',
        },
      });

      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      expect((await ctx.store.getSession(sessionId))?.model).toBe('claude-sonnet-4-6');
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  describe('allowed agents', () => {
    const codexModels = ['codex/default', 'codex/gpt-5.6-sol', 'codex/gpt-5.6-terra'];
    async function restrictedProjectServer(
      projectId: string,
      agents: ('claude' | 'codex' | 'opencode')[],
      listModels: () => Promise<string[]> = () => Promise.resolve(codexModels),
    ) {
      await ctx.store.updateVeritySettings({
        claudeCodeOauthCredentialsJson: '{"claudeAiOauth":{"accessToken":"claude-token"}}',
        codexAuthJson: '{"tokens":{"access_token":"codex"}}',
      });
      await ctx.store.upsertProject({
        id: projectId,
        owner: 'heey-global',
        repo: 'verity',
        containerName: 'dev-heey-global-verity',
        state: 'active',
      });
      await updateProjectSettings(projectId, { allowedAgents: agents });
      const projectWorktrees = fakeProjectWorktrees();
      const server = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        provisioner: fakeProvisioner(),
        projectCloneRoot: '/data/dev',
        projectBackend: fakeProjectBackend,
        projectWorktrees: () => projectWorktrees,
        listModels,
        worktrees: { add: vi.fn(async () => '/wt/unused'), remove: vi.fn(async () => {}) },
      });
      return { server, projectWorktrees };
    }

    it.each(['empty', 'unavailable', 'claude-connected'])(
      'keeps the allowed Codex fallback when its catalog is %s',
      async (catalog) => {
        const { server } = await restrictedProjectServer(
          'p-agents-codex-fallback',
          ['codex'],
          async () => {
            if (catalog === 'unavailable') throw new Error('Catalog unavailable');
            return [];
          },
        );
        if (catalog !== 'claude-connected') {
          await ctx.store.updateVeritySettings({ claudeCodeOauthCredentialsJson: null });
        }
        try {
          const res = await server.inject({
            method: 'POST',
            url: '/sessions',
            payload: { project: 'heey-global/verity' },
          });
          expect(res.statusCode).toBe(201);
          expect(
            (await ctx.store.getSession(res.json<{ sessionId: string }>().sessionId))?.model,
          ).toBe('codex/default');
        } finally {
          await server.close();
        }
      },
    );

    it('rejects an explicit model whose agent the project excludes, before any worktree exists', async () => {
      const { server, projectWorktrees } = await restrictedProjectServer('p-agents-explicit', [
        'codex',
      ]);
      try {
        const res = await server.inject({
          method: 'POST',
          url: '/sessions',
          payload: { prompt: 'go', project: 'heey-global/verity', model: 'claude-sonnet-5-5' },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: 'Claude is not allowed in this project.' });
        expect(projectWorktrees.add).not.toHaveBeenCalled();
      } finally {
        await server.close();
      }
    });

    it('skips a remembered model on an excluded agent and starts on the first allowed model', async () => {
      const { server } = await restrictedProjectServer('p-agents-remembered', ['codex']);
      // The project's last session ran on Claude, which a spawn would otherwise reuse.
      await ctx.store.createSession({
        sessionId: 's-agents-remembered-prior',
        worktree: '/wt/prior',
        model: 'claude-opus-5-5',
        projectId: 'p-agents-remembered',
      });
      try {
        const res = await server.inject({
          method: 'POST',
          url: '/sessions',
          payload: { prompt: 'go', project: 'heey-global/verity' },
        });
        expect(res.statusCode).toBe(201);
        const { sessionId }: { sessionId: string } = res.json();
        expect((await ctx.store.getSession(sessionId))?.model).toBe('codex/gpt-5.6-sol');
      } finally {
        await server.close();
      }
    });

    it('fails instead of falling back when no allowed agent is connected', async () => {
      const { server, projectWorktrees } = await restrictedProjectServer('p-agents-none', [
        'opencode',
      ]);
      try {
        const res = await server.inject({
          method: 'POST',
          url: '/sessions',
          payload: { prompt: 'go', project: 'heey-global/verity' },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json<{ error: string }>().error).toContain('No allowed agent is connected');
        expect(projectWorktrees.add).not.toHaveBeenCalled();
      } finally {
        await server.close();
      }
    });
  });

  it('passes the project default branch into project worktree creation', async () => {
    await ctx.store.upsertProject({
      id: 'p-default-branch',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await updateProjectSettings('p-default-branch', { defaultBranch: 'release/2026.06' });
    const projectWorktrees = fakeProjectWorktrees();
    projectWorktrees.add.mockResolvedValueOnce(
      '/data/dev/heey-global-verity/.verity-sessions/agent-default-branch',
    );
    const projectWorktreeFactory = vi.fn(() => projectWorktrees);
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: fakeProvisioner(),
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
      projectWorktrees: projectWorktreeFactory,
      worktrees: { add: vi.fn(async () => '/wt/s-default-branch'), remove: vi.fn(async () => {}) },
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', project: 'heey-global/verity' },
      });

      expect(res.statusCode).toBe(201);
      expect(projectWorktreeFactory).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'p-default-branch' }),
        '/data/dev/heey-global-verity',
        { baseBranch: 'release/2026.06', refreshBase: true },
      );
    } finally {
      await a.close();
    }
  });

  it('allows Codex models for active project spawns', async () => {
    await ctx.store.upsertProject({
      id: 'p-codex-spawn',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const projectWorktrees = fakeProjectWorktrees();
    projectWorktrees.add.mockResolvedValueOnce(
      '/data/dev/heey-global-verity/.verity-sessions/agent-codex-spawn',
    );
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: fakeProvisioner(),
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
      projectWorktrees: () => projectWorktrees,
      worktrees: { add: vi.fn(async () => '/wt/s-codex-spawn'), remove: vi.fn(async () => {}) },
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', project: 'heey-global/verity', model: 'codex/default' },
      });

      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      const session = await ctx.store.getSession(sessionId);
      expect(session?.projectId).toBe('p-codex-spawn');
      expect(session?.model).toBe('codex/default');
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('rejects a project value that is an empty string with 400', async () => {
    const p = fakeProvisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: p,
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', project: '' },
      });
      expect(res.statusCode).toBe(400);
    } finally {
      await a.close();
    }
  });

  it('normalises a URL-style project input (https://github.com/heey-global/verity)', async () => {
    await ctx.store.upsertProject({
      id: 'p-url',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const projectWorktrees = fakeProjectWorktrees();
    projectWorktrees.add.mockResolvedValueOnce(
      '/data/dev/heey-global-verity/.verity-sessions/agent-url',
    );
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: fakeProvisioner(),
      projectCloneRoot: '/data/dev',
      projectBackend: fakeProjectBackend,
      projectWorktrees: () => projectWorktrees,
      worktrees: { add: vi.fn(async () => '/wt/s-url'), remove: vi.fn(async () => {}) },
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', project: 'https://github.com/heey-global/verity' },
      });
      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      const session = await ctx.store.getSession(sessionId);
      expect(session?.projectId).toBe('p-url');
    } finally {
      await a.close();
    }
  });
});
