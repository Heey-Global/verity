import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  app,
  bus,
  conductor,
  ctx,
  startSession,
  worktreeRoot,
} from './server-fixture.test-helper.js';
import { buildServer } from './server.js';
import { RepositoryHasNoCommitsError } from './worktree.js';
import { inProject, projectSpawnServer } from './session-project-spawn.test-helper.js';

describe('POST /sessions', () => {
  let spawn: Awaited<ReturnType<typeof projectSpawnServer>>;
  beforeEach(async () => {
    spawn = await projectSpawnServer();
  });
  afterEach(async () => {
    await spawn.server.close();
  });

  // A create naming no project used to start in the server's own repository: an
  // app that dropped the project would silently have its agent edit Verity itself.
  it('refuses a session without a project', async () => {
    const res = await spawn.server.inject({
      method: 'POST',
      url: '/sessions',
      payload: { prompt: 'go' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'Sessions need a project' });
    expect(await ctx.store.listSessions()).toEqual([]);
    expect(spawn.worktrees.add).not.toHaveBeenCalled();
    expect(spawn.serverWorktrees.add).not.toHaveBeenCalled();
  });

  it('provisions a worktree, creates a visible session, and answers 201 without starting an LLM', async () => {
    const res = await spawn.server.inject({
      method: 'POST',
      url: '/sessions',
      payload: { ...inProject, prompt: 'build the thing', model: 'claude-opus-4-8' },
    });

    expect(res.statusCode).toBe(201);
    const { sessionId }: { sessionId: string } = res.json();
    expect(sessionId.length).toBeGreaterThan(0);
    expect(startSession).not.toHaveBeenCalled();
    const session = await ctx.store.getSession(sessionId);
    expect(session).toMatchObject({ sessionId, model: 'claude-opus-4-8', projectId: 'p-spawn' });
    expect(spawn.worktrees.add).toHaveBeenCalledOnce();
    expect(session?.worktree).toBe(await spawn.worktrees.add.mock.results[0]?.value);
  });

  it('creates the session under a client-minted id, so the app can open it first', async () => {
    const sessionId = '3f1c2b7e-9d4a-4c8e-8b1f-2a6d5e4c7b90';

    const res = await spawn.server.inject({
      method: 'POST',
      url: '/sessions',
      payload: { ...inProject, sessionId },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ sessionId });
    expect(await ctx.store.getSession(sessionId)).toMatchObject({ sessionId });
  });

  it('rejects a client id that is not a UUID', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions',
      payload: { sessionId: '../../etc/passwd' },
    });

    expect(res.statusCode).toBe(400);
  });

  it('answers a repeated create with the existing session instead of a second worktree', async () => {
    const sessionId = '5a2e4d1b-7c39-4f6a-9e08-3b1c5d7a2f44';
    const create = () =>
      spawn.server.inject({
        method: 'POST',
        url: '/sessions',
        payload: { ...inProject, sessionId },
      });
    const first = await create();
    expect(first.statusCode).toBe(201);
    const worktree = (await ctx.store.getSession(sessionId))?.worktree;

    // The app re-issues the same create — a reconnect, a re-mounted screen, or a
    // client timeout on the slow spawn.
    const second = await create();

    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ sessionId, existing: true });
    // Same session, same worktree: nothing was provisioned twice.
    expect((await ctx.store.getSession(sessionId))?.worktree).toBe(worktree);
    expect(spawn.worktrees.add).toHaveBeenCalledOnce();
    expect((await ctx.store.listSessions()).filter((s) => s.sessionId === sessionId)).toHaveLength(
      1,
    );
  });

  it('collapses two concurrent creates of one id into a single session', async () => {
    const sessionId = 'b7d6c4a2-1e58-4f3b-8a90-6c2d4e1f5b73';
    const payload = { ...inProject, sessionId };

    const [first, second] = await Promise.all([
      spawn.server.inject({ method: 'POST', url: '/sessions', payload }),
      spawn.server.inject({ method: 'POST', url: '/sessions', payload }),
    ]);

    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 201]);
    expect(first.json()).toMatchObject({ sessionId });
    expect(second.json()).toMatchObject({ sessionId });
    expect(await ctx.store.getSession(sessionId)).toMatchObject({ sessionId });
  });

  it('provisions once even when both creates get past the existence check', async () => {
    const sessionId = 'c9e3a1f7-4b62-4d08-9a35-7f1e2c6b4d80';
    const real = ctx.store.getSession.bind(ctx.store);
    // Two real sockets, not `inject`: injected requests are dispatched one after
    // the other, so the collapse above never actually overlapped and would pass
    // against a route that provisions twice.
    //
    // The barrier then pins the overlap to the exact window that matters instead
    // of leaving it to how fast the store answers: the first lookup is held until
    // the second one arrives, so both are released with the id still looking free.
    // Unless the claim is taken in the same tick as the lookup, both go on to
    // provision — and the loser's cleanup, keyed on the id they share, deletes the
    // winner's session on the way out. The timeout is the release for the fixed
    // route, where the second lookup only happens after the first run finished.
    let release!: () => void;
    let arrived = 0;
    const bothInside = new Promise<void>((resolve) => {
      release = resolve;
      setTimeout(resolve, 50);
    });
    const getSession = vi.spyOn(ctx.store, 'getSession').mockImplementation(async (id: string) => {
      if (id === sessionId && ++arrived <= 2) {
        if (arrived === 2) release();
        await bothInside;
      }
      return real(id);
    });
    await spawn.server.listen({ port: 0, host: '127.0.0.1' });
    const { port } = spawn.server.server.address() as { port: number };
    const create = (): Promise<Response> =>
      fetch(`http://127.0.0.1:${String(port)}/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...inProject, sessionId }),
      });

    try {
      const [first, second] = await Promise.all([create(), create()]);
      const answers = [await first.json(), await second.json()];

      expect([first.status, second.status].sort()).toEqual([200, 201]);
      // The 201 is the run that minted it; the 200 says "already there, do not
      // repeat the first turn" (see the restore path in the app's `/new`).
      expect(answers).toContainEqual({ sessionId });
      expect(answers).toContainEqual({ sessionId, existing: true });
      // Survived its own retry: the session is still there, on one worktree.
      expect(await real(sessionId)).toMatchObject({ sessionId });
      expect(spawn.worktrees.add).toHaveBeenCalledOnce();
      expect(spawn.worktrees.remove).not.toHaveBeenCalled();
    } finally {
      getSession.mockRestore();
    }
  });

  it('creates an empty session body without starting an LLM', async () => {
    const res = await spawn.server.inject({ method: 'POST', url: '/sessions', payload: inProject });

    expect(res.statusCode).toBe(201);
    expect(startSession).not.toHaveBeenCalled();
    const { sessionId }: { sessionId: string } = res.json();
    expect(await ctx.store.getSession(sessionId)).toMatchObject({ sessionId });
  });

  it('uses the prioritized concrete Codex model when Codex is the only configured login', async () => {
    await ctx.store.updateVeritySettings({
      claudeCodeOauthCredentialsJson: null,
      codexAuthJson: '{"tokens":{"access_token":"codex"}}',
    });
    const codexOnly = await projectSpawnServer({
      listModels: () =>
        Promise.resolve(['codex/default', 'codex/gpt-5.6-sol', 'codex/gpt-5.6-terra']),
    });
    try {
      const res = await codexOnly.server.inject({
        method: 'POST',
        url: '/sessions',
        payload: inProject,
      });

      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      expect((await ctx.store.getSession(sessionId))?.model).toBe('codex/gpt-5.6-sol');
    } finally {
      await codexOnly.server.close();
    }
  });

  it('keeps the CLI default as an internal spawn fallback when initial Codex discovery fails', async () => {
    await ctx.store.updateVeritySettings({
      claudeCodeOauthCredentialsJson: null,
      codexAuthJson: '{"tokens":{"access_token":"codex"}}',
    });
    const codexOnly = await projectSpawnServer({
      listModels: () => Promise.reject(new Error('catalog unavailable')),
    });
    try {
      const models = await codexOnly.server.inject({ method: 'GET', url: '/models' });
      expect(models.json()).toEqual({ models: [] });

      const res = await codexOnly.server.inject({
        method: 'POST',
        url: '/sessions',
        payload: inProject,
      });
      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      expect((await ctx.store.getSession(sessionId))?.model).toBe('codex/default');
    } finally {
      await codexOnly.server.close();
    }
  });

  it('reuses the latest session model when it is still available', async () => {
    await ctx.store.updateVeritySettings({
      claudeCodeOauthCredentialsJson: '{"claudeAiOauth":{"accessToken":"claude"}}',
      codexAuthJson: '{"tokens":{"access_token":"codex"}}',
    });
    const bothProviders = await projectSpawnServer({
      listModels: () => Promise.resolve(['codex/gpt-5.6-sol', 'codex/gpt-5.6-terra']),
    });
    const create = (payload: Record<string, unknown>) =>
      bothProviders.server.inject({ method: 'POST', url: '/sessions', payload });
    try {
      const previous = await create({ ...inProject, model: 'codex/gpt-5.6-terra' });
      // Switched after it started: the model a session started with is what is reused.
      await ctx.store.setSessionModel(
        previous.json<{ sessionId: string }>().sessionId,
        'codex/gpt-5.6-sol',
      );
      const res = await create(inProject);
      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      expect((await ctx.store.getSession(sessionId))?.model).toBe('codex/gpt-5.6-terra');
    } finally {
      await bothProviders.server.close();
    }
  });

  it('persists the create name as the session display name (trimmed)', async () => {
    const res = await spawn.server.inject({
      method: 'POST',
      url: '/sessions',
      payload: { ...inProject, name: '  Add settings  ' },
    });
    expect(res.statusCode).toBe(201);
    const { sessionId }: { sessionId: string } = res.json();
    expect((await ctx.store.getSession(sessionId))?.name).toBe('Add settings');
  });

  it('allocates a distinct worktree per call', async () => {
    const create = (prompt: string) =>
      spawn.server.inject({ method: 'POST', url: '/sessions', payload: { ...inProject, prompt } });
    const first = await create('a');
    const second = await create('b');
    const firstBody: { sessionId: string } = first.json();
    const secondBody: { sessionId: string } = second.json();
    const w1 = (await ctx.store.getSession(firstBody.sessionId))?.worktree;
    const w2 = (await ctx.store.getSession(secondBody.sessionId))?.worktree;
    expect(w1).toBeDefined();
    expect(w1).not.toBe(w2);
  });

  it('accepts a whitespace-only create prompt without starting an LLM', async () => {
    const res = await spawn.server.inject({
      method: 'POST',
      url: '/sessions',
      payload: { ...inProject, prompt: '   ' },
    });
    expect(res.statusCode).toBe(201);
    expect(startSession).not.toHaveBeenCalled();
  });

  it("returns a sanitized 500 when the project's worktree root cannot be created", async () => {
    const aFile = join(worktreeRoot, 'a-file');
    writeFileSync(aFile, 'x'); // mkdir under a FILE → ENOTDIR
    const badApp = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: { provision: vi.fn() },
      projectCloneRoot: join(aFile, 'under-a-file'),
      projectBackend: (_project, selected) => selected,
    });
    try {
      const res = await badApp.inject({
        method: 'POST',
        url: '/sessions',
        payload: { ...inProject, prompt: 'go' },
      });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'internal error' });
      expect(startSession).not.toHaveBeenCalled(); // mkdir failed before session create
      expect(await ctx.store.listSessions()).toEqual([]);
    } finally {
      await badApp.close();
    }
  });
});

describe('POST /sessions (injected worktree provisioner)', () => {
  let f: Awaited<ReturnType<typeof projectSpawnServer>>;
  beforeEach(async () => {
    f = await projectSpawnServer();
  });
  afterEach(async () => {
    await f.server.close();
  });
  const create = (payload: Record<string, unknown>) =>
    f.server.inject({ method: 'POST', url: '/sessions', payload: { ...inProject, ...payload } });

  it('provisions via the provisioner, seeds the branch from `name`, and starts in that path', async () => {
    const res = await create({ prompt: 'do it', name: 'Add Settings!' });
    expect(res.statusCode).toBe(201);
    const { sessionId }: { sessionId: string } = res.json();
    expect(f.added[0]).toMatch(/^agent\/add-settings-[0-9a-f]{8}$/); // slugified name + short id
    expect((await ctx.store.getSession(sessionId))?.worktree).toBe(
      `/wt/${f.added[0]!.replace(/\//g, '-')}`,
    );
    expect(startSession).not.toHaveBeenCalled();
    expect(f.removed).toEqual([]); // kept on success
  });

  it('generates a name-less branch when no name is given', async () => {
    await create({ prompt: 'go' });
    expect(f.added[0]).toMatch(/^agent\/[0-9a-f]{8}$/);
  });

  it('accepts raw JSON bodies sent by mobile/web clients', async () => {
    const res = await f.server.inject({
      method: 'POST',
      url: '/sessions',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(inProject),
    });

    expect(res.statusCode).toBe(201);
    const { sessionId }: { sessionId: string } = res.json();
    expect(await ctx.store.getSession(sessionId)).toMatchObject({ sessionId });
    expect(startSession).not.toHaveBeenCalled();
  });

  it('surfaces an empty base repository without starting a session', async () => {
    f.worktrees.add.mockRejectedValueOnce(new RepositoryHasNoCommitsError());
    const res = await create({ prompt: 'go' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error:
        'repository has no commits yet; initialize its default branch before starting a session',
    });
    expect(startSession).not.toHaveBeenCalled();
  });

  it('names a spawn-from-issue branch feat/<issue>-<slug> so the header shows Issue #N (#137)', async () => {
    const res = await create({ prompt: 'work on it', name: 'Add Settings!', issue: 137 });
    expect(res.statusCode).toBe(201);
    // feat/<issue>-<slug>-<shortid> — the leading `feat/137-` is what the client's
    // parseBranchIssue reads to show `Issue #137`.
    expect(f.added[0]).toMatch(/^feat\/137-add-settings-[0-9a-f]{8}$/);
  });

  it('names a spawn-from-issue branch feat/<issue>-<shortid> when no name is given (#137)', async () => {
    await create({ prompt: 'go', issue: 42 });
    expect(f.added[0]).toMatch(/^feat\/42-[0-9a-f]{8}$/);
  });

  it('rejects a non-positive / non-integer issue with 400', async () => {
    for (const issue of [0, -1, 1.5]) {
      const res = await create({ prompt: 'go', issue });
      expect(res.statusCode).toBe(400);
    }
    expect(f.added).toEqual([]); // no worktree provisioned for a rejected spawn
  });

  it('maps a provisioner.add failure to a sanitized 500 without starting', async () => {
    f.worktrees.add.mockRejectedValueOnce(new Error('fatal: worktree add failed'));
    const res = await create({ prompt: 'go' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'internal error' });
    expect(startSession).not.toHaveBeenCalled();
  });

  it('removes an unowned allocated worktree when persisting the session fails', async () => {
    const createSession = vi
      .spyOn(ctx.store, 'createSession')
      .mockRejectedValueOnce(new Error('database unavailable'));
    try {
      const res = await create({ prompt: 'go' });
      expect(res.statusCode).toBe(500);
      expect(f.worktrees.remove).toHaveBeenCalledOnce();
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      createSession.mockRestore();
    }
  });

  it('preserves an existing session worktree when a colliding session row cannot be created', async () => {
    await ctx.store.createSession({ sessionId: 'existing', worktree: '/wt/collision', model: 'm' });
    f.worktrees.add.mockImplementationOnce(async (branch: string) => {
      f.added.push(branch);
      return '/wt/collision';
    });
    const res = await create({ prompt: 'go' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'internal error' });
    expect(f.removed).toEqual([]);
    expect(await ctx.store.getSession('existing')).toBeDefined();
    expect(startSession).not.toHaveBeenCalled();
  });

  it("ignores a legacy target:'workspace' — every spawn is isolated, never /work (#105)", async () => {
    // Configured (delete guard), but no spawn may resolve to it.
    const a = await projectSpawnServer({ workspaceDir: '/work' });
    try {
      const res = await a.server.inject({
        method: 'POST',
        url: '/sessions',
        // `target` is no longer in the schema — a legacy client sending it is
        // stripped by zod, and the spawn still provisions its own worktree.
        payload: { ...inProject, prompt: 'edit the app', target: 'workspace' },
      });
      expect(res.statusCode).toBe(201);
      expect(a.added).toHaveLength(1); // a fresh isolated worktree WAS provisioned
      const { sessionId }: { sessionId: string } = res.json();
      const worktree = (await ctx.store.getSession(sessionId))?.worktree;
      expect(worktree).not.toBe('/work'); // never the shared repo root
      expect(worktree).toBe(`/wt/${a.added[0]!.replace(/\//g, '-')}`);
    } finally {
      await a.server.close();
    }
  });
});
