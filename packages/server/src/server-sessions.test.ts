import type { Backend, Conductor } from '@verity/session';
import {
  BackendTerminationUnconfirmedError,
  InMemoryEventBus,
  SessionBusyError,
} from '@verity/session';
import { createSealableSecretCipher, type ProjectRecord } from '@verity/store';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalPreviewManager } from './local-preview-manager.js';
import {
  app,
  bus,
  cancelTurn,
  closeSession,
  conductor,
  ctx,
  isBusy,
  recover,
  runBackendHandoff,
  tryRunExclusive,
} from './server-fixture.test-helper.js';
import { buildServer, type MeetingTranscriptResult } from './server.js';
import { legacyAdministratorId } from './view-state-routes.js';

// A star belongs to the person who set it; without accounts that is the one
// implicit administrator.
const ownStar = async () =>
  (await ctx.store.viewState.sessionView(legacyAdministratorId, 's1')).favorite;

describe('PATCH /sessions/:id (rename + switch engine)', () => {
  beforeEach(async () => {
    await ctx.store.updateVeritySettings({
      claudeCodeOauthCredentialsJson: '{"claudeAiOauth":{"accessToken":"claude-fixture"}}',
      codexAuthJson: '{"tokens":{"access_token":"codex-fixture"}}',
    });
  });

  it('renames a session and echoes the new name', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { name: '  Fix login bug  ' },
    });
    expect(res.statusCode).toBe(200);
    // The name is trimmed before it is stored / echoed.
    expect(res.json()).toEqual({ sessionId: 's1', name: 'Fix login bug' });
    expect((await ctx.store.getSession('s1'))?.name).toBe('Fix login bug');
  });

  // The account rides with the model: only the asking person's own, and only
  // one that can serve the model's provider, is ever recorded for their turns.
  it("records the asking person's own account for the session's model", async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'claude-opus' });
    await ctx.db
      .insertInto('users')
      .values({ id: 'mia', role: 'member', status: 'active' })
      .onConflict((conflict) => conflict.column('id').doNothing())
      .execute();
    const accounts = ctx.store.userProviderConnections;
    const own = await accounts.add(legacyAdministratorId, 'claude', { credential: 'a' }, 'never');
    const codex = await accounts.add(legacyAdministratorId, 'codex', { credential: 'c' }, 'never');
    const mias = await accounts.add('mia', 'claude', { credential: 'm' });
    const patch = (account: string | null) =>
      app.inject({ method: 'PATCH', url: '/sessions/s1', payload: { account } });
    expect((await patch(mias)).statusCode).toBe(400);
    expect((await patch(codex)).statusCode).toBe(400);
    expect(await accounts.sessionConnection('s1', legacyAdministratorId)).toBeNull();
    const chosen = await patch(own);
    expect(chosen.statusCode).toBe(200);
    expect(chosen.json()).toEqual({ sessionId: 's1', account: own });
    expect(await accounts.sessionConnection('s1', legacyAdministratorId)).toBe(own);
    expect((await patch(null)).statusCode).toBe(200);
    expect(await accounts.sessionConnection('s1', legacyAdministratorId)).toBeNull();
    // An account without a model goes with the person's own model, which may
    // differ from the session's, and leaves that model as it is.
    await accounts.setSessionModel('s1', legacyAdministratorId, 'codex/gpt-5.5');
    expect((await patch(codex)).statusCode).toBe(200);
    expect(await accounts.sessionModel('s1', legacyAdministratorId)).toBe('codex/gpt-5.5');
  });

  it('clears a name when passed null', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm', name: 'old' });
    const res = await app.inject({ method: 'PATCH', url: '/sessions/s1', payload: { name: null } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sessionId: 's1', name: null });
    expect((await ctx.store.getSession('s1'))?.name).toBeNull();
  });

  it('returns 404 for an unknown session', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/missing',
      payload: { name: 'x' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: expect.stringContaining('missing') });
  });

  it('marks and unmarks a favorite, and lists it in GET /sessions', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    const marked = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { favorite: true },
    });
    expect(marked.statusCode).toBe(200);
    expect(marked.json()).toEqual({ sessionId: 's1', favorite: true });
    const listed = await app.inject({ method: 'GET', url: '/sessions' });
    expect(
      listed.json<{ sessionId: string; favorite?: boolean }[]>().find((s) => s.sessionId === 's1')
        ?.favorite,
    ).toBe(true);

    const unmarked = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { favorite: false },
    });
    expect(unmarked.json()).toEqual({ sessionId: 's1', favorite: false });
    expect(await ownStar()).toBe(false);
  });

  // A star someone never set keeps the shared one from before stars were
  // personal; one they set wins, so unstarring hides a shared star for them.
  it('lists the shared star until the person sets their own', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    await ctx.store.setSessionFavorite('s1', true);
    const listed = async () =>
      (await app.inject({ method: 'GET', url: '/sessions' }))
        .json<{ sessionId: string; favorite?: boolean }[]>()
        .find((s) => s.sessionId === 's1')?.favorite;
    expect(await listed()).toBe(true);
    await app.inject({
      method: 'PATCH',
      url: '/sessions/s1/favorite',
      payload: { favorite: false },
    });
    expect(await listed()).toBe(false);
    expect((await ctx.store.getSession('s1'))?.favorite).toBe(true);
  });

  it('applies a favorite together with a rename', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { name: 'Pinned', favorite: true },
    });
    expect(res.json()).toEqual({ sessionId: 's1', name: 'Pinned', favorite: true });
    expect(await ctx.store.getSession('s1')).toMatchObject({ name: 'Pinned' });
    expect(await ownStar()).toBe(true);
  });

  it('returns 404 when marking an unknown session as favorite', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/missing',
      payload: { favorite: true },
    });
    expect(res.statusCode).toBe(404);
  });

  it('rejects a non-boolean favorite with 400', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { favorite: 'yes' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects a whitespace-only name with 400', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { name: '   ' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid request' });
  });

  it('rejects a name over 80 characters with 400', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { name: 'x'.repeat(81) },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects an invalid session id with 400', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/bad%20id',
      payload: { name: 'x' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('switches the engine/model and echoes it', async () => {
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'claude-thread-1',
      contextSeq: 12,
    });
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { model: 'codex/default' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sessionId: 's1', model: 'codex/default', deferred: false });
    expect(closeSession).toHaveBeenCalledWith('s1');
    expect(closeSession).toHaveBeenCalledWith('claude-thread-1');
    expect(await ctx.store.getSessionBackendStates('s1')).toEqual([]);
    // Persisted, so the next dispatched turn routes to the new backend (buildRunOpts
    // reads session.model when the turn carries no per-turn override).
    expect((await ctx.store.getSession('s1'))?.model).toBe('codex/default');
  });

  it('rolls the model back when clearing the previous backend state fails', async () => {
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'claude-thread-1',
      contextSeq: 12,
    });
    vi.spyOn(ctx.store, 'deleteSessionBackendStates').mockRejectedValueOnce(
      new Error('injected backend-state delete failure'),
    );

    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { model: 'codex/default' },
    });

    expect(res.statusCode).toBe(500);
    expect((await ctx.store.getSession('s1'))?.model).toBe('claude-opus-4-8');
    expect(await ctx.store.getSessionBackendStates('s1')).toHaveLength(1);
    expect(closeSession).not.toHaveBeenCalled();
  });

  it('waits for the atomic handoff before closing an in-flight backend', async () => {
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'claude-thread-1',
      contextSeq: 12,
    });
    isBusy.mockReturnValue(true);
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { model: 'codex/default' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sessionId: 's1', model: 'codex/default', deferred: false });
    expect((await ctx.store.getSession('s1'))?.model).toBe('codex/default');
    expect(await ctx.store.getSessionBackendStates('s1')).toEqual([]);
    expect(runBackendHandoff).toHaveBeenCalledWith('s1', expect.any(Function));
    expect(closeSession).toHaveBeenCalledWith('s1');
    expect(closeSession).toHaveBeenCalledWith('claude-thread-1');
  });

  it('leaves the session on its old backend with 503 when termination is unconfirmed', async () => {
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'claude-thread-1',
      contextSeq: 12,
    });
    runBackendHandoff.mockRejectedValueOnce(new BackendTerminationUnconfirmedError('s1'));

    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { model: 'codex/default' },
    });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: expect.stringContaining('unterminated backend') });
    // Nothing is half-applied: model and resume handles are untouched, so a retry
    // starts from the same well-defined state instead of a headless Codex session.
    // This is also what proves every mutating step sits INSIDE the barrier callback —
    // a refused barrier never runs it, so anything left outside would show up here.
    expect((await ctx.store.getSession('s1'))?.model).toBe('claude-opus-4-8');
    expect(await ctx.store.getSessionBackendStates('s1')).toHaveLength(1);
    expect(closeSession).not.toHaveBeenCalled();
  });

  it('keeps the rename of a refused combined patch, and says so in the 503', async () => {
    // The one place a partial application is deliberate: the rename is independent
    // registry metadata applied before the barrier, so a refused model switch must not
    // silently roll it back — the retry would then have to guess which half took. The
    // body has to name it, or "retry the model switch" reads as "nothing happened".
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
      name: 'before',
    });
    runBackendHandoff.mockRejectedValueOnce(new BackendTerminationUnconfirmedError('s1'));

    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { name: 'after', favorite: true, model: 'codex/default' },
    });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({
      error: expect.stringContaining('the rename in this request was applied'),
    });
    const session = await ctx.store.getSession('s1');
    expect(session?.name).toBe('after');
    expect(await ownStar()).toBe(true);
    expect(res.json()).toMatchObject({
      error: expect.stringContaining('the favorite change in this request was applied'),
    });
    expect(session?.model).toBe('claude-opus-4-8');
    expect(res.headers['retry-after']).toBe('5');
  });

  it('answers contention with 409, on the same partial-rename contract as the 503', async () => {
    // A fence held by a maintenance action (bind, purge, local merge) has no worker
    // behind it, so it is ordinary contention rather than an unterminated backend. It
    // must not escape as a sanitized 500: the caller needs to know it lost a race, that
    // nothing was switched, and — exactly as on 503 — that the rename did take.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
      name: 'before',
    });
    runBackendHandoff.mockRejectedValueOnce(new SessionBusyError('s1'));

    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { name: 'after', favorite: true, model: 'codex/default' },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: expect.stringContaining('the rename in this request was applied'),
    });
    expect(res.headers['retry-after']).toBe('5');
    const session = await ctx.store.getSession('s1');
    expect(session?.name).toBe('after');
    expect(await ownStar()).toBe(true);
    expect(res.json()).toMatchObject({
      error: expect.stringContaining('the favorite change in this request was applied'),
    });
    expect(session?.model).toBe('claude-opus-4-8');
  });

  it('404s an unknown session without taking the barrier', async () => {
    // Taking the barrier is not free — it fences submissions and cancels the in-flight
    // turn of whatever id it is handed. A typo'd session id must not spend a cancel
    // before arriving at the 404 it was always going to get.
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/missing',
      payload: { model: 'codex/default' },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'session missing not found' });
    expect(runBackendHandoff).not.toHaveBeenCalled();
  });

  it('does not take the barrier when the patch names the model already in use', async () => {
    // The barrier kills the running turn. A client that re-sends the current model on
    // an unrelated settings save must not destroy work by doing so — and before the
    // handoff existed this was harmless, so it has to stay harmless.
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    isBusy.mockReturnValue(true);
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { model: 'codex/default' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sessionId: 's1', model: 'codex/default', deferred: false });
    expect(runBackendHandoff).not.toHaveBeenCalled();
    expect(closeSession).not.toHaveBeenCalled();
    expect((await ctx.store.getSession('s1'))?.model).toBe('codex/default');
  });

  it('keeps the resume handle when the patch names the model already in use', async () => {
    // The route used to write the model and drop every backend state unconditionally,
    // so a redundant same-model PATCH silently cost the session its resume handle and
    // the next turn started a fresh context. Skipping the handoff has to keep it.
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'codex',
      backendSessionId: 'codex-resume-1',
      contextSeq: 7,
    });
    isBusy.mockReturnValue(true);
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { model: 'codex/default' },
    });
    expect(res.statusCode).toBe(200);
    expect(await ctx.store.getSessionBackendStates('s1')).toMatchObject([
      { backendSessionId: 'codex-resume-1' },
    ]);
  });

  it('renames without a handoff when the model in the same patch is unchanged', async () => {
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'codex/default',
      name: 'before',
    });
    isBusy.mockReturnValue(true);
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { name: 'after', model: 'codex/default' },
    });
    expect(res.statusCode).toBe(200);
    expect(runBackendHandoff).not.toHaveBeenCalled();
    expect((await ctx.store.getSession('s1'))?.name).toBe('after');
  });

  it('routes a switch away from Codex through the ownership barrier (handover race)', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    isBusy.mockReturnValue(true);
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { model: 'claude-opus-4-8' },
    });
    expect(res.statusCode).toBe(200);
    // The live codex turn must be gone before the new engine starts, or its (container)
    // process keeps editing the worktree next to it — the duplicate-process race. The
    // route buys that by going through the barrier, which cancels and waits for the
    // fence (conductor.test.ts covers what the barrier itself does).
    expect(runBackendHandoff).toHaveBeenCalledWith('s1', expect.any(Function));
  });

  it('routes a switch into Codex through the ownership barrier too', async () => {
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    isBusy.mockReturnValue(true);
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { model: 'codex/default' },
    });
    expect(res.statusCode).toBe(200);
    expect(runBackendHandoff).toHaveBeenCalledWith('s1', expect.any(Function));
  });

  it('takes the barrier even for an idle session, so a race cannot slip in', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    isBusy.mockReturnValue(false);
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { model: 'claude-opus-4-8' },
    });
    expect(res.statusCode).toBe(200);
    // "Idle" read outside the fence is only a guess: a turn can be dispatched between
    // the check and the swap. The barrier is unconditional for exactly that reason.
    expect(runBackendHandoff).toHaveBeenCalledWith('s1', expect.any(Function));
  });

  it('still allows a pure rename while a turn is in flight', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    isBusy.mockReturnValue(true);
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { name: 'Rename mid-turn' },
    });
    expect(res.statusCode).toBe(200);
    expect((await ctx.store.getSession('s1'))?.name).toBe('Rename mid-turn');
  });

  it('applies a combined rename+model patch after the live backend handoff', async () => {
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
      name: 'before',
    });
    isBusy.mockReturnValue(true);
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s1',
      payload: { name: 'after', model: 'codex/default' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      sessionId: 's1',
      name: 'after',
      model: 'codex/default',
      deferred: false,
    });
    const session = await ctx.store.getSession('s1');
    expect(session?.model).toBe('codex/default');
    expect(session?.name).toBe('after');
  });

  it('returns 404 when switching the model of an unknown session', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/missing',
      payload: { model: 'codex/default' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: expect.stringContaining('missing') });
  });

  it('rejects a non-Claude/Codex model on a project session with 400 (model unchanged)', async () => {
    await ctx.store.upsertProject({
      id: 'p-switch',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-proj',
      worktree: '/wt/s-proj',
      model: 'claude-opus-4-8',
      projectId: 'p-switch',
    });
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s-proj',
      payload: { model: 'deepinfra/zai-org/GLM-5' },
    });
    expect(res.statusCode).toBe(400);
    // The spawn model is left untouched on rejection.
    expect((await ctx.store.getSession('s-proj'))?.model).toBe('claude-opus-4-8');
  });

  it('allows switching a project session between Claude and Codex', async () => {
    await ctx.store.upsertProject({
      id: 'p-switch2',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-proj2',
      worktree: '/wt/s-proj2',
      model: 'claude-opus-4-8',
      projectId: 'p-switch2',
    });
    const res = await app.inject({
      method: 'PATCH',
      url: '/sessions/s-proj2',
      payload: { model: 'codex/default' },
    });
    expect(res.statusCode).toBe(200);
    expect((await ctx.store.getSession('s-proj2'))?.model).toBe('codex/default');
  });
});

describe('DELETE /sessions/:id', () => {
  it('deletes a session and its log, echoing the id', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    await ctx.store.appendEvent('s1', { t: 'session', id: 's1', model: 'm', worktree: '/wt/s1' });

    const res = await app.inject({ method: 'DELETE', url: '/sessions/s1' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sessionId: 's1', cleanup: 'pending' });
    // Gone from the store, so gone from the list the overview renders.
    expect(await ctx.store.getSession('s1')).toBeUndefined();
    const list = await app.inject({ method: 'GET', url: '/sessions' });
    expect(list.json()).toEqual([]);
  });

  it.each([false, true])(
    'retains idle admission while preparation awaits I/O (deadline=%s)',
    async (deadline) => {
      await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
      let release!: () => void;
      let entered!: () => void;
      let held = false;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const ready = new Promise<void>((resolve) => {
        entered = resolve;
      });
      tryRunExclusive.mockImplementationOnce(async (_id, fn) => {
        held = true;
        try {
          return { ran: true, value: await fn() };
        } finally {
          held = false;
        }
      });
      const a = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        queueSessionArtifacts: async () => {
          entered();
          await gate;
        },
      });
      await a.ready();
      if (deadline) vi.useFakeTimers();
      const request = a.inject({ method: 'DELETE', url: '/sessions/s1' });
      const response = request.then((value) => value);
      try {
        await ready;
        expect(held).toBe(true);
        expect(tryRunExclusive).toHaveBeenCalledWith('s1', expect.any(Function));
        if (deadline) {
          await vi.advanceTimersByTimeAsync(15_000);
          expect((await response).statusCode).toBe(503);
          expect(held).toBe(true);
          expect(await ctx.store.getSession('s1')).toBeDefined();
        }
      } finally {
        release();
        vi.useRealTimers();
      }
      try {
        expect((await response).statusCode).toBe(deadline ? 503 : 200);
        await vi.waitFor(() => expect(held).toBe(false));
      } finally {
        await a.close();
      }
    },
  );

  it('queues overlapping deletions in the same project behind the preview fence', async () => {
    await ctx.store.createProject({
      id: 'delete-project',
      kind: 'local',
      owner: '__local__',
      repo: 'delete',
      cloneDir: 'delete',
      containerName: 'delete',
      state: 'active',
    });
    for (const sessionId of ['delete-a', 'delete-b']) {
      await ctx.store.createSession({
        sessionId,
        worktree: `/wt/${sessionId}`,
        model: 'm',
        projectId: 'delete-project',
      });
    }
    const localPreviewManager = new LocalPreviewManager({ store: ctx.store } as never);
    let releasePurge!: () => void;
    const blocked = new Promise<void>((resolve) => {
      releasePurge = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const purge = vi.fn(async (id: string) => {
      if (id === 'delete-a') {
        markStarted();
        await blocked;
      }
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      localPreviewManager,
      purgeSessionArtifacts: purge,
    });
    try {
      const first = a.inject({ method: 'DELETE', url: '/sessions/delete-a' }).then((res) => res);
      await started;
      const second = a.inject({ method: 'DELETE', url: '/sessions/delete-b' }).then((res) => res);
      // The first request retains the real project fence while the second arrives.
      await new Promise((resolve) => setTimeout(resolve, 50));
      releasePurge();
      expect((await first).statusCode).toBe(200);
      expect((await second).statusCode).toBe(200);
      expect(await ctx.store.getSession('delete-a')).toBeUndefined();
      expect(await ctx.store.getSession('delete-b')).toBeUndefined();
    } finally {
      releasePurge();
      await a.close();
      await localPreviewManager.close();
    }
  });

  it.each([false, true])(
    'stops publications while sleeping cleanup or workspace ownership is deferred (busy=%s)',
    async (busy) => {
      await ctx.store.upsertProject({
        id: 'sleep-delete',
        owner: 'local',
        repo: 'sleep',
        containerName: 'sleep',
        state: 'sleeping',
      });
      await ctx.store.createSession({
        sessionId: 'sleep-session',
        projectId: 'sleep-delete',
        worktree: '/wt/sleep-session',
        model: 'm',
      });
      const remove = vi.fn(async () => undefined);
      const runtimeCleanup = vi.fn(async () => 'deferred' as const);
      const localPreviewManager = new LocalPreviewManager({ store: ctx.store } as never);
      const stopPublications = vi.spyOn(localPreviewManager, 'stopSession');
      const a = buildServer({
        eventStore: ctx.store,
        bus,
        conductor: { ...conductor, isDeletionWorktreeBusy: () => busy } as unknown as Conductor,
        queueSessionArtifacts: async () => {},
        cleanupDeletedSessionRuntime: runtimeCleanup,
        localPreviewManager,
        worktrees: { add: async () => '/unused', remove },
      });
      try {
        const res = await a.inject({ method: 'DELETE', url: '/sessions/sleep-session?force=true' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ sessionId: 'sleep-session', cleanup: 'pending' });
        expect(await ctx.store.getSession('sleep-session')).toBeUndefined();
        expect((await ctx.store.getProject('sleep-delete'))?.state).toBe('sleeping');
        await vi.waitFor(() => expect(stopPublications).toHaveBeenCalledWith('sleep-session'));
        expect(await ctx.store.listPendingSessionDeletions()).toHaveLength(1);
        expect(remove).not.toHaveBeenCalled();
      } finally {
        await a.close();
        await localPreviewManager.close();
      }
    },
  );

  it.each([
    ['clean', false, 'termination_unconfirmed'],
    ['fenced', false, undefined],
    ['fenced', true, 'worktree_owned'],
    ['not-applicable', false, 'termination_unconfirmed'],
    ['absent', true, 'worktree_owned'],
    ['absent', false, undefined],
  ] as const)('resumes without runner identity (%s, shared=%s)', async (result, shared, reason) => {
    const session = { sessionId: 'old', projectId: null, worktree: '/wt/shared', model: 'm' };
    if (shared) await ctx.store.createSession({ ...session, sessionId: 'owner' });
    await ctx.store.queueSessionDeletion('old', JSON.stringify({ session, previewIds: [] }));
    const remove = vi.fn(async () => {});
    const server = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      cleanupDeletedSessionRuntime: async () => result,
      worktrees: { add: async () => '/unused', remove },
    });
    try {
      await server.ready();
      await vi.waitFor(async () => {
        const row = await ctx.store.getSessionDeletion('old');
        if (reason) {
          if (result === 'fenced') expect(JSON.parse(row!.payload).terminationConfirmed).toBe(true);
          expect(JSON.parse(row!.payload).reason).toBe(reason);
          if (reason === 'termination_unconfirmed')
            expect(JSON.parse(row!.payload).terminationBlocker).toBe(
              result === 'clean' ? 'clean_without_identity' : 'runtime_not_applicable',
            );
        } else expect(row?.cleanupPending).toBe(false);
      });
      expect(remove).toHaveBeenCalledTimes(reason ? 0 : 1);
    } finally {
      await server.close();
    }
  });

  it('returns 404 for an unknown session', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/sessions/missing' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: expect.stringContaining('missing') });
  });

  it('refuses to delete a busy session with 409 (leaves it intact, never reaps)', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    isBusy.mockReturnValue(true);
    const res = await app.inject({ method: 'DELETE', url: '/sessions/s1' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: expect.stringContaining('busy') });
    expect(await ctx.store.getSession('s1')).toBeDefined();
    // A refused delete must not touch the running turn.
    expect(cancelTurn).not.toHaveBeenCalled();
    expect(closeSession).not.toHaveBeenCalled();
  });

  it('force-deletes a busy session: reaps the in-flight turn BEFORE tearing it down', async () => {
    const removed: string[] = [];
    const provisioner = {
      add: vi.fn(async (branch: string) => `/wt/${branch.replace(/\//g, '-')}`),
      remove: vi.fn(async (worktreePath: string) => {
        removed.push(worktreePath);
      }),
    };
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: provisioner });
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/agent-s1', model: 'm' });
    isBusy.mockReturnValue(true);
    runBackendHandoff.mockImplementationOnce(async (sessionId, fn) => {
      cancelTurn(sessionId);
      return fn();
    });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/sessions/s1?force=true' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ sessionId: 's1', cleanup: 'pending' });
      expect(runBackendHandoff).toHaveBeenCalledWith('s1', expect.any(Function));
      // The agent is reaped, not merely detached — and reaping happens BEFORE the
      // worktree is removed, so the process is never orphaned against a deleted cwd.
      expect(cancelTurn).toHaveBeenCalledWith('s1');
      expect(closeSession).toHaveBeenCalledWith('s1');
      expect(cancelTurn.mock.invocationCallOrder[0]).toBeLessThan(
        closeSession.mock.invocationCallOrder[0]!,
      );
      expect(cancelTurn.mock.invocationCallOrder[0]).toBeLessThan(
        provisioner.remove.mock.invocationCallOrder[0]!,
      );
      expect(removed).toEqual(['/wt/agent-s1']);
      expect(await ctx.store.getSession('s1')).toBeUndefined();
    } finally {
      await a.close();
    }
  });

  it('force-deleting an IDLE session does not signal any turn', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    isBusy.mockReturnValue(false);
    const res = await app.inject({ method: 'DELETE', url: '/sessions/s1?force=true' });
    expect(res.statusCode).toBe(200);
    expect(cancelTurn).not.toHaveBeenCalled();
    expect(closeSession).toHaveBeenCalledWith('s1');
  });

  it('refuses force-delete while a meeting job owns the session worktree', async () => {
    const worktree = mkdtempSync(join(tmpdir(), 'verity-meeting-delete-test-'));
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const meetingApp = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      meetingTranscriber: {
        transcribe: (input) =>
          new Promise<MeetingTranscriptResult>((_resolve, reject) => {
            markStarted();
            input.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
              once: true,
            });
          }),
      },
    });
    try {
      await ctx.store.createSession({ sessionId: 'meeting-delete', worktree, model: 'm' });
      const upload = await meetingApp.inject({
        method: 'POST',
        url: '/sessions/meeting-delete/meetings/transcripts/stream',
        headers: {
          'content-type': 'application/octet-stream',
          'x-verity-meeting-file-name': 'planning.m4a',
          'x-verity-meeting-media-type': 'audio%2Fmp4',
        },
        payload: Buffer.from('long audio'),
      });
      expect(upload.statusCode).toBe(202);
      await started;

      const removed = await meetingApp.inject({
        method: 'DELETE',
        url: '/sessions/meeting-delete?force=true',
      });
      expect(removed.statusCode).toBe(409);
      expect(removed.json()).toMatchObject({ error: expect.stringContaining('meeting job') });
      expect(await ctx.store.getSession('meeting-delete')).toBeDefined();
      expect(cancelTurn).not.toHaveBeenCalled();
      expect(closeSession).not.toHaveBeenCalled();

      await meetingApp.inject({ method: 'POST', url: '/sessions/meeting-delete/cancel' });
      await vi.waitFor(async () => {
        expect((await meetingApp.inject('/sessions/meeting-delete/activity')).json().busy).toBe(
          false,
        );
      });
    } finally {
      await meetingApp.close();
      rmSync(worktree, { recursive: true, force: true });
    }
  });

  it('logically deletes a busy session but retains its worktree when reaping fails', async () => {
    const provisioner = {
      add: vi.fn(async (branch: string) => `/wt/${branch.replace(/\//g, '-')}`),
      remove: vi.fn(async () => undefined),
    };
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: provisioner });
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/agent-s1', model: 'm' });
    isBusy.mockReturnValue(true);
    cancelTurn.mockImplementationOnce(() => {
      throw new Error('failed to signal agent');
    });
    runBackendHandoff.mockImplementationOnce(async (sessionId, fn) => {
      cancelTurn(sessionId);
      return fn();
    });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/sessions/s1?force=true' });
      expect(res.statusCode).toBe(200);
      expect(await ctx.store.getSession('s1')).toBeUndefined();
      expect(await ctx.store.isSessionDeleting('s1')).toBe(true);
      expect(closeSession).not.toHaveBeenCalled();
      expect(provisioner.remove).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('rejects an invalid session id with 400', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/sessions/bad%20id' });
    expect(res.statusCode).toBe(400);
  });

  it('purges the backend transcripts BEFORE the store row that names them', async () => {
    // The backend session ids live in `session_backend_state`, which the FK cascade
    // takes with the session row. Purging afterwards would have nothing left to
    // resolve the file names from, so the ordering is the whole correctness argument.
    const seenBindings: string[][] = [];
    const purge = vi.fn(async (sessionId: string) => {
      seenBindings.push(
        (await ctx.store.getSessionBackendStates(sessionId)).map((row) => row.backendSessionId),
      );
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      purgeSessionArtifacts: purge,
    });
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'codex',
      backendSessionId: 'thread-1',
      contextSeq: 0,
    });
    isBusy.mockReturnValue(false);
    try {
      const res = await a.inject({ method: 'DELETE', url: '/sessions/s1' });
      expect(res.statusCode).toBe(200);
      expect(purge).toHaveBeenCalledWith('s1', [
        { backend: 'codex', backendSessionId: 'thread-1' },
      ]);
      // Ran while the binding was still readable — i.e. before the cascade.
      expect(seenBindings).toEqual([['thread-1']]);
      expect(await ctx.store.getSession('s1')).toBeUndefined();
    } finally {
      await a.close();
    }
  });

  it('persists cleanup ownership before deletion and wakes cleanup after the cascade', async () => {
    const queue = vi.fn(async (id: string) => {
      expect(await ctx.store.getSession(id)).toBeDefined();
    });
    const schedule = vi.fn();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      queueSessionArtifacts: queue,
      scheduleSessionCleanup: schedule,
    });
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    isBusy.mockReturnValue(false);
    try {
      expect((await a.inject({ method: 'DELETE', url: '/sessions/s1' })).statusCode).toBe(200);
      expect(queue).toHaveBeenCalledWith('s1');
      expect(schedule).toHaveBeenCalledOnce();
      expect(await ctx.store.getSession('s1')).toBeUndefined();
    } finally {
      await a.close();
    }
  });

  it('retains the session if durable cleanup ownership cannot be saved', async () => {
    const schedule = vi.fn();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      queueSessionArtifacts: async () => {
        throw new Error('disk full');
      },
      scheduleSessionCleanup: schedule,
    });
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    isBusy.mockReturnValue(false);
    try {
      expect((await a.inject({ method: 'DELETE', url: '/sessions/s1' })).statusCode).toBe(503);
      expect(await ctx.store.getSession('s1')).toBeDefined();
      expect(schedule).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('still deletes the session when purging its transcripts fails', async () => {
    // A file that cannot be removed is a leak to log, not a reason to strand the
    // session in the UI — the operator asked for it to be gone.
    const purge = vi.fn(async () => {
      throw new Error('EACCES');
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      purgeSessionArtifacts: purge,
    });
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    isBusy.mockReturnValue(false);
    try {
      const res = await a.inject({ method: 'DELETE', url: '/sessions/s1' });
      expect(res.statusCode).toBe(200);
      expect(purge).toHaveBeenCalledWith('s1', []);
      expect(await ctx.store.getSession('s1')).toBeUndefined();
    } finally {
      await a.close();
    }
  });

  it('gives up on a purge that never settles instead of holding the request open', async () => {
    // A wedged data volume makes `unlink` hang rather than fail, so the purge neither
    // resolves nor rejects. Waiting for it would hold DELETE open and stall the
    // project-delete loop behind it; durable cleanup retains the pending purge.
    let releasePurge!: () => void;
    let purgeStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      purgeStarted = resolve;
    });
    const purge = vi.fn(() => {
      purgeStarted();
      return new Promise<void>((resolve) => {
        releasePurge = resolve;
      });
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      purgeSessionArtifacts: purge,
    });
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    isBusy.mockReturnValue(false);
    vi.useFakeTimers();
    try {
      const pending = a.inject({ method: 'DELETE', url: '/sessions/s1' });
      await started;
      // Only the purge's own timer is pending here; advancing past it is the claim.
      await vi.advanceTimersByTimeAsync(10_000);
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(purge).toHaveBeenCalledWith('s1', []);
      expect(await ctx.store.getSession('s1')).toBeUndefined();
    } finally {
      vi.useRealTimers();
      releasePurge();
      await a.close();
    }
  });
});

describe('DELETE /sessions/:id (worktree cleanup)', () => {
  function fake() {
    const removed: string[] = [];
    const provisioner = {
      add: vi.fn(async (branch: string) => `/wt/${branch.replace(/\//g, '-')}`),
      remove: vi.fn(async (worktreePath: string) => {
        removed.push(worktreePath);
      }),
    };
    return { removed, provisioner };
  }

  it('removes the session worktree via the provisioner', async () => {
    const f = fake();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: f.provisioner });
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/agent-s1', model: 'm' });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/sessions/s1' });
      expect(res.statusCode).toBe(200);
      expect(f.removed).toEqual(['/wt/agent-s1']);
    } finally {
      await a.close();
    }
  });

  it('removes project-bound session worktrees via the project provisioner', async () => {
    const defaultWorktrees = fake();
    const projectWorktrees = fake();
    await ctx.store.upsertProject({
      id: 'p-delete',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-project-delete',
      worktree: '/data/dev/heey-global-verity/.verity-sessions/agent-delete',
      model: 'm',
      projectId: 'p-delete',
    });
    const projectWorktreeFactory = vi.fn(() => projectWorktrees.provisioner);
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      worktrees: defaultWorktrees.provisioner,
      projectCloneRoot: '/data/dev',
      projectWorktrees: projectWorktreeFactory,
    });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/sessions/s-project-delete' });
      expect(res.statusCode).toBe(200);
      expect(defaultWorktrees.removed).toEqual([]);
      await vi.waitFor(() =>
        expect(projectWorktrees.removed).toEqual([
          '/data/dev/heey-global-verity/.verity-sessions/agent-delete',
        ]),
      );
      expect(projectWorktreeFactory).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'p-delete' }),
        '/data/dev/heey-global-verity',
      );
    } finally {
      await a.close();
    }
  });

  it('does not restart a retired configured Dev Server while deleting its session', async () => {
    const projectWorktrees = fake();
    await ctx.store.upsertProject({
      id: 'p-preview-delete',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-preview-delete',
      worktree: '/data/dev/heey-global-verity/.verity-sessions/agent-preview',
      model: 'm',
      projectId: 'p-preview-delete',
    });
    const devServer = await ctx.store.createDevServer({
      projectId: 'p-preview-delete',
      command: 'npm run dev',
      autoStart: false,
    });
    await ctx.store.updateDevServer(devServer.id, { previewSessionId: 's-preview-delete' });
    const syncProjectCheckout = vi.fn(async () => undefined);
    const startDevServer = vi.fn(async (project, settings) => ({
      projectId: project.id,
      url: settings.devServerUrl,
      running: true,
      pid: '2',
    }));
    const projectRuntime = {
      startDevServer,
      devServerStatus: vi.fn(async (project, settings) => ({
        projectId: project.id,
        url: settings.devServerUrl,
        running: true,
        pid: '1',
      })),
      stopDevServer: vi.fn(async (project, settings) => ({
        projectId: project.id,
        url: settings.devServerUrl,
        running: false,
        pid: null,
      })),
      devServerLogs: vi.fn(async (project) => ({ projectId: project.id, logs: '' })),
      devServerHealth: vi.fn(async (project, settings) => ({
        projectId: project.id,
        url: settings.devServerUrl,
        reachable: false,
        status: null,
        checkedAt: '2026-07-20T00:00:00.000Z',
        error: null,
      })),
    };
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      worktrees: projectWorktrees.provisioner,
      projectCloneRoot: '/data/dev',
      projectWorktrees: () => projectWorktrees.provisioner,
      projectRuntime,
      provisioner: {
        provision: async () => (await ctx.store.getProject('p-preview-delete'))!,
        syncProjectCheckout,
      },
    });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/sessions/s-preview-delete' });
      expect(res.statusCode).toBe(200);
      expect(syncProjectCheckout).not.toHaveBeenCalled();
      expect(startDevServer).not.toHaveBeenCalled();
      await vi.waitFor(() =>
        expect(projectWorktrees.removed).toEqual([
          '/data/dev/heey-global-verity/.verity-sessions/agent-preview',
        ]),
      );
    } finally {
      await a.close();
    }
  });

  it('still deletes cleanly when worktree removal fails (best-effort)', async () => {
    const f = fake();
    f.provisioner.remove.mockRejectedValueOnce(new Error('worktree already gone'));
    const a = buildServer({ eventStore: ctx.store, bus, conductor, worktrees: f.provisioner });
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/agent-s1', model: 'm' });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/sessions/s1' });
      expect(res.statusCode).toBe(200);
      expect(await ctx.store.getSession('s1')).toBeUndefined();
    } finally {
      await a.close();
    }
  });

  it('never removes the repo-root checkout (delete-time safety guard #105)', async () => {
    const f = fake();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      worktrees: f.provisioner,
      workspaceDir: '/work',
    });
    // A stale session row whose worktree is the repo root must never `git worktree
    // remove` the operator's main tree on delete (sessions no longer run here).
    await ctx.store.createSession({ sessionId: 's1', worktree: '/work', model: 'm' });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/sessions/s1' });
      expect(res.statusCode).toBe(200);
      expect(await ctx.store.getSession('s1')).toBeUndefined();
      expect(f.removed).toEqual([]); // the /work checkout is left untouched
    } finally {
      await a.close();
    }
  });
});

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

it('finishes a Control deletion after restart only when both scratch locations are absent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scratch-control-'));
  const session = {
    sessionId: 'retained-control',
    projectId: 'verity-control',
    worktree: join(tmpdir(), 'verity-sessions', 'agent-verity-control-123abcde'),
    model: 'm',
  };
  await ctx.store.queueSessionDeletion(
    session.sessionId,
    JSON.stringify({ session, previewIds: [] }),
  );
  const server = buildServer({
    eventStore: ctx.store,
    bus,
    conductor,
    spawnWorktreeRoot: root,
    cleanupDeletedSessionRuntime: async () => 'fenced',
  });
  try {
    await server.ready();
    await vi.waitFor(async () =>
      expect((await ctx.store.getSessionDeletion(session.sessionId))?.cleanupPending).toBe(false),
    );
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
