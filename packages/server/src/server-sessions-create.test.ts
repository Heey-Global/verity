import type { Backend } from '@verity/session';
import { InMemoryEventBus } from '@verity/session';
import { createSealableSecretCipher, type ProjectRecord } from '@verity/store';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  app,
  bus,
  conductor,
  ctx,
  port,
  recover,
  startSession,
  worktreeRoot,
} from './server-fixture.test-helper.js';
import { buildServer } from './server.js';
import { RepositoryHasNoCommitsError } from './worktree.js';

describe('POST /sessions project provisioning', () => {
  function fakeProvisioner() {
    return {
      provision: vi.fn(async (projectId: string): Promise<ProjectRecord> => {
        const updated = await ctx.store.updateProjectState(projectId, 'active');
        return updated ?? ((await ctx.store.getProject(projectId)) as ProjectRecord);
      }),
    };
  }

  it('defers queued-turn recovery while the secret store is sealed and runs it after unlock', async () => {
    const cipher = createSealableSecretCipher();
    const sealed = buildServer({
      eventStore: ctx.store,
      bus: new InMemoryEventBus(),
      conductor,
      secretCipher: cipher,
    });
    try {
      await sealed.ready();
      expect(recover).not.toHaveBeenCalled();

      const init = await sealed.inject({
        method: 'POST',
        url: '/secret/init',
        payload: { password: 'correct horse battery staple', deviceLabel: 'test device' },
      });

      expect(init.statusCode).toBe(200);
      await vi.waitFor(() => {
        expect(recover).toHaveBeenCalledTimes(1);
      });
    } finally {
      await sealed.close();
    }
  });

  it('keeps queued turns deferred when post-unlock broker activation fails', async () => {
    const cipher = createSealableSecretCipher();
    const sealed = buildServer({
      eventStore: ctx.store,
      bus: new InMemoryEventBus(),
      conductor,
      secretCipher: cipher,
      onSecretUnlocked: () => Promise.reject(new Error('cutover failed')),
    });
    try {
      await sealed.ready();
      expect(recover).not.toHaveBeenCalled();

      const init = await sealed.inject({
        method: 'POST',
        url: '/secret/init',
        payload: { password: 'correct horse battery staple', deviceLabel: 'test device' },
      });

      expect(init.statusCode).toBe(503);
      expect(recover).not.toHaveBeenCalled();
    } finally {
      await sealed.close();
    }
  });

  it('runs queued-turn recovery immediately for deployments without managed secrets', async () => {
    const plain = buildServer({
      eventStore: ctx.store,
      bus: new InMemoryEventBus(),
      conductor,
    });
    try {
      await plain.ready();
      await vi.waitFor(() => {
        expect(recover).toHaveBeenCalledTimes(1);
      });
    } finally {
      await plain.close();
    }
  });

  it('does not re-run queued-turn recovery after a failed attempt (P0d)', async () => {
    const cipher = createSealableSecretCipher();
    recover.mockRejectedValueOnce(new Error('recovery boom')); // first attempt fails
    const sealed = buildServer({
      eventStore: ctx.store,
      bus: new InMemoryEventBus(),
      conductor,
      secretCipher: cipher,
    });
    try {
      await sealed.ready();
      const password = 'correct horse battery staple';
      const init = await sealed.inject({
        method: 'POST',
        url: '/secret/init',
        payload: { password, deviceLabel: 'test device' },
      });
      expect(init.statusCode).toBe(200);
      // Unlock #1 (via init) ran recovery once — and it FAILED.
      await vi.waitFor(() => expect(recover).toHaveBeenCalledTimes(1));

      // A later unlock trigger must NOT re-run recovery: the run-once latch holds
      // despite the failure, so orphan tail-prompts can't be double-dispatched.
      const unlock = await sealed.inject({
        method: 'POST',
        url: '/secret/unlock',
        payload: { password, deviceLabel: 'test device' },
      });
      expect(unlock.statusCode).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(recover).toHaveBeenCalledTimes(1);
    } finally {
      await sealed.close();
    }
  });

  it('503s without queuing project provisioning when the secret store is sealed', async () => {
    await ctx.store.upsertProject({
      id: 'p-session-sealed',
      owner: 'heey-global',
      repo: 'k8s',
      containerName: 'verity-heey-global--k8s',
      state: 'failed',
    });
    const provisioner = fakeProvisioner();
    const sealed = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner,
      projectCloneRoot: '/srv/verity/workspaces',
      projectBackend: () =>
        ({ start: vi.fn(), send: vi.fn(), cancel: vi.fn(), run: vi.fn() }) as unknown as Backend,
      secretCipher: createSealableSecretCipher(),
    });
    try {
      const res = await sealed.inject({
        method: 'POST',
        url: '/sessions',
        payload: {
          name: 'k8s test',
          model: 'codex/gpt-5.1-codex-max',
          project: 'heey-global/k8s',
        },
      });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ error: 'secret store is sealed', status: 'sealed' });
      expect(provisioner.provision).not.toHaveBeenCalled();
      expect(await ctx.store.getProject('p-session-sealed')).toMatchObject({ state: 'failed' });
    } finally {
      await sealed.close();
    }
  });
});

describe('POST /sessions', () => {
  it('provisions a worktree, creates a visible session, and answers 201 without starting an LLM', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions',
      payload: { prompt: 'build the thing', model: 'claude-opus-4-8' },
    });

    expect(res.statusCode).toBe(201);
    const { sessionId }: { sessionId: string } = res.json();
    expect(sessionId.length).toBeGreaterThan(0);
    expect(startSession).not.toHaveBeenCalled();
    const session = await ctx.store.getSession(sessionId);
    expect(session).toMatchObject({
      sessionId,
      model: 'claude-opus-4-8',
    });
    expect(session?.worktree.startsWith(worktreeRoot)).toBe(true);
    expect(existsSync(session?.worktree ?? '')).toBe(true);
  });

  it('creates the session under a client-minted id, so the app can open it first', async () => {
    const sessionId = '3f1c2b7e-9d4a-4c8e-8b1f-2a6d5e4c7b90';

    const res = await app.inject({ method: 'POST', url: '/sessions', payload: { sessionId } });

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
    const first = await app.inject({ method: 'POST', url: '/sessions', payload: { sessionId } });
    expect(first.statusCode).toBe(201);
    const worktree = (await ctx.store.getSession(sessionId))?.worktree;

    // The app re-issues the same create — a reconnect, a re-mounted screen, or a
    // client timeout on the slow spawn.
    const second = await app.inject({ method: 'POST', url: '/sessions', payload: { sessionId } });

    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ sessionId, existing: true });
    // Same session, same worktree: nothing was provisioned twice.
    expect((await ctx.store.getSession(sessionId))?.worktree).toBe(worktree);
    expect((await ctx.store.listSessions()).filter((s) => s.sessionId === sessionId)).toHaveLength(
      1,
    );
  });

  it('collapses two concurrent creates of one id into a single session', async () => {
    const sessionId = 'b7d6c4a2-1e58-4f3b-8a90-6c2d4e1f5b73';

    const [first, second] = await Promise.all([
      app.inject({ method: 'POST', url: '/sessions', payload: { sessionId } }),
      app.inject({ method: 'POST', url: '/sessions', payload: { sessionId } }),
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
    const worktreesBefore = readdirSync(worktreeRoot).length;
    const create = (): Promise<Response> =>
      fetch(`http://127.0.0.1:${String(port)}/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId }),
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
      expect(readdirSync(worktreeRoot).length).toBe(worktreesBefore + 1);
    } finally {
      getSession.mockRestore();
    }
  });

  it('creates an empty session body without starting an LLM', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions',
      payload: {},
    });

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
    const codexOnly = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      spawnWorktreeRoot: worktreeRoot,
      listModels: () =>
        Promise.resolve(['codex/default', 'codex/gpt-5.6-sol', 'codex/gpt-5.6-terra']),
    });
    try {
      const res = await codexOnly.inject({ method: 'POST', url: '/sessions', payload: {} });

      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      expect((await ctx.store.getSession(sessionId))?.model).toBe('codex/gpt-5.6-sol');
    } finally {
      await codexOnly.close();
    }
  });

  it('keeps the CLI default as an internal spawn fallback when initial Codex discovery fails', async () => {
    await ctx.store.updateVeritySettings({
      claudeCodeOauthCredentialsJson: null,
      codexAuthJson: '{"tokens":{"access_token":"codex"}}',
    });
    const codexOnly = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      spawnWorktreeRoot: worktreeRoot,
      listModels: () => Promise.reject(new Error('catalog unavailable')),
    });
    try {
      const models = await codexOnly.inject({ method: 'GET', url: '/models' });
      expect(models.json()).toEqual({ models: [] });

      const res = await codexOnly.inject({ method: 'POST', url: '/sessions', payload: {} });
      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      expect((await ctx.store.getSession(sessionId))?.model).toBe('codex/default');
    } finally {
      await codexOnly.close();
    }
  });

  it('reuses the latest session model when it is still available', async () => {
    await ctx.store.updateVeritySettings({
      claudeCodeOauthCredentialsJson: '{"claudeAiOauth":{"accessToken":"claude"}}',
      codexAuthJson: '{"tokens":{"access_token":"codex"}}',
    });
    await ctx.store.createSession({
      sessionId: 'previous-codex-session',
      worktree: '/wt/previous-codex-session',
      model: 'codex/gpt-5.6-terra',
    });
    await ctx.store.setSessionModel('previous-codex-session', 'codex/gpt-5.6-sol');
    const bothProviders = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      spawnWorktreeRoot: worktreeRoot,
      listModels: () => Promise.resolve(['codex/gpt-5.6-sol', 'codex/gpt-5.6-terra']),
    });
    try {
      const res = await bothProviders.inject({ method: 'POST', url: '/sessions', payload: {} });
      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      expect((await ctx.store.getSession(sessionId))?.model).toBe('codex/gpt-5.6-terra');
    } finally {
      await bothProviders.close();
    }
  });

  it('persists the create name as the session display name (trimmed)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions',
      payload: { name: '  Add settings  ' },
    });
    expect(res.statusCode).toBe(201);
    const { sessionId }: { sessionId: string } = res.json();
    expect((await ctx.store.getSession(sessionId))?.name).toBe('Add settings');
  });

  it('allocates a distinct worktree per call', async () => {
    const first = await app.inject({ method: 'POST', url: '/sessions', payload: { prompt: 'a' } });
    const second = await app.inject({ method: 'POST', url: '/sessions', payload: { prompt: 'b' } });
    const firstBody: { sessionId: string } = first.json();
    const secondBody: { sessionId: string } = second.json();
    const w1 = (await ctx.store.getSession(firstBody.sessionId))?.worktree;
    const w2 = (await ctx.store.getSession(secondBody.sessionId))?.worktree;
    expect(w1).not.toBe(w2);
  });

  it('accepts a whitespace-only create prompt without starting an LLM', async () => {
    const res = await app.inject({ method: 'POST', url: '/sessions', payload: { prompt: '   ' } });
    expect(res.statusCode).toBe(201);
    expect(startSession).not.toHaveBeenCalled();
  });

  it('returns a sanitized 500 when the worktree root cannot be created', async () => {
    const aFile = join(worktreeRoot, 'a-file');
    writeFileSync(aFile, 'x'); // mkdir under a FILE → ENOTDIR
    const badApp = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      spawnWorktreeRoot: join(aFile, 'under-a-file'),
    });
    try {
      const res = await badApp.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go' },
      });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'internal error' });
      expect(startSession).not.toHaveBeenCalled(); // mkdir failed before session create
    } finally {
      await badApp.close();
    }
  });
});

describe('POST /sessions (injected worktree provisioner)', () => {
  function fake() {
    const added: string[] = [];
    const removed: string[] = [];
    const provisioner = {
      add: vi.fn(async (branch: string) => {
        added.push(branch);
        return `/wt/${branch.replace(/\//g, '-')}`;
      }),
      remove: vi.fn(async (worktreePath: string) => {
        removed.push(worktreePath);
      }),
    };
    return { added, removed, provisioner };
  }

  it('provisions via the provisioner, seeds the branch from `name`, and starts in that path', async () => {
    const f = fake();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: f.provisioner });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'do it', name: 'Add Settings!' },
      });
      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      expect(f.added[0]).toMatch(/^agent\/add-settings-[0-9a-f]{8}$/); // slugified name + short id
      expect((await ctx.store.getSession(sessionId))?.worktree).toBe(
        `/wt/${f.added[0]!.replace(/\//g, '-')}`,
      );
      expect(startSession).not.toHaveBeenCalled();
      expect(f.removed).toEqual([]); // kept on success
    } finally {
      await a.close();
    }
  });

  it('generates a name-less branch when no name is given', async () => {
    const f = fake();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: f.provisioner });
    try {
      await a.inject({ method: 'POST', url: '/sessions', payload: { prompt: 'go' } });
      expect(f.added[0]).toMatch(/^agent\/[0-9a-f]{8}$/);
    } finally {
      await a.close();
    }
  });

  it('accepts raw empty JSON bodies sent by mobile/web clients', async () => {
    const f = fake();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: f.provisioner });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        headers: { 'content-type': 'application/json' },
        payload: '{}',
      });

      expect(res.statusCode).toBe(201);
      const { sessionId }: { sessionId: string } = res.json();
      expect(await ctx.store.getSession(sessionId)).toMatchObject({ sessionId });
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('surfaces an empty base repository without starting a session', async () => {
    const f = fake();
    f.provisioner.add.mockRejectedValueOnce(new RepositoryHasNoCommitsError());
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: f.provisioner });
    try {
      const res = await a.inject({ method: 'POST', url: '/sessions', payload: { prompt: 'go' } });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({
        error:
          'repository has no commits yet; initialize its default branch before starting a session',
      });
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('names a spawn-from-issue branch feat/<issue>-<slug> so the header shows Issue #N (#137)', async () => {
    const f = fake();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: f.provisioner });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'work on it', name: 'Add Settings!', issue: 137 },
      });
      expect(res.statusCode).toBe(201);
      // feat/<issue>-<slug>-<shortid> — the leading `feat/137-` is what the client's
      // parseBranchIssue reads to show `Issue #137`.
      expect(f.added[0]).toMatch(/^feat\/137-add-settings-[0-9a-f]{8}$/);
    } finally {
      await a.close();
    }
  });

  it('names a spawn-from-issue branch feat/<issue>-<shortid> when no name is given (#137)', async () => {
    const f = fake();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: f.provisioner });
    try {
      await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', issue: 42 },
      });
      expect(f.added[0]).toMatch(/^feat\/42-[0-9a-f]{8}$/);
    } finally {
      await a.close();
    }
  });

  it('rejects a non-positive / non-integer issue with 400', async () => {
    const f = fake();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: f.provisioner });
    try {
      for (const issue of [0, -1, 1.5]) {
        const res = await a.inject({
          method: 'POST',
          url: '/sessions',
          payload: { prompt: 'go', issue },
        });
        expect(res.statusCode).toBe(400);
      }
      expect(f.added).toEqual([]); // no worktree provisioned for a rejected spawn
    } finally {
      await a.close();
    }
  });

  it('maps a provisioner.add failure to a sanitized 500 without starting', async () => {
    const f = fake();
    f.provisioner.add.mockRejectedValueOnce(new Error('fatal: worktree add failed'));
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: f.provisioner });
    try {
      const res = await a.inject({ method: 'POST', url: '/sessions', payload: { prompt: 'go' } });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'internal error' });
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('removes an unowned allocated worktree when persisting the session fails', async () => {
    const f = fake();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: f.provisioner });
    const create = vi
      .spyOn(ctx.store, 'createSession')
      .mockRejectedValueOnce(new Error('database unavailable'));
    try {
      const res = await a.inject({ method: 'POST', url: '/sessions', payload: { prompt: 'go' } });
      expect(res.statusCode).toBe(500);
      expect(f.provisioner.remove).toHaveBeenCalledOnce();
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
      await a.close();
    }
  });

  it('preserves an existing session worktree when a colliding session row cannot be created', async () => {
    const f = fake();
    await ctx.store.createSession({ sessionId: 'existing', worktree: '/wt/collision', model: 'm' });
    f.provisioner.add.mockImplementationOnce(async (branch: string) => {
      f.added.push(branch);
      return '/wt/collision';
    });
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: f.provisioner });
    try {
      const res = await a.inject({ method: 'POST', url: '/sessions', payload: { prompt: 'go' } });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'internal error' });
      expect(f.removed).toEqual([]);
      expect(await ctx.store.getSession('existing')).toBeDefined();
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it("ignores a legacy target:'workspace' — every spawn is isolated, never /work (#105)", async () => {
    const f = fake();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      worktrees: f.provisioner,
      workspaceDir: '/work', // configured (delete guard), but no spawn may resolve to it
    });
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/sessions',
        // `target` is no longer in the schema — a legacy client sending it is
        // stripped by zod, and the spawn still provisions its own worktree.
        payload: { prompt: 'edit the app', target: 'workspace' },
      });
      expect(res.statusCode).toBe(201);
      expect(f.added).toHaveLength(1); // a fresh isolated worktree WAS provisioned
      const { sessionId }: { sessionId: string } = res.json();
      const worktree = (await ctx.store.getSession(sessionId))?.worktree;
      expect(worktree).not.toBe('/work'); // never the shared repo root
      expect(worktree).toBe(`/wt/${f.added[0]!.replace(/\//g, '-')}`);
    } finally {
      await a.close();
    }
  });
});
