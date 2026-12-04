import { expect, it } from 'vitest';
import { bus, conductor, ctx, isBusy } from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

// A client retrying after a lost or late answer must learn the deletion
// happened; a 404 surfaced as "Could not delete session" for a deleted session.
it('confirms a repeated delete of an already deleted session instead of 404', async () => {
  const a = buildServer({ eventStore: ctx.store, bus, conductor });
  await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
  isBusy.mockReturnValue(false);
  try {
    expect((await a.inject({ method: 'DELETE', url: '/sessions/s1' })).statusCode).toBe(200);
    const retry = await a.inject({ method: 'DELETE', url: '/sessions/s1' });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ sessionId: 's1', deletion: 'complete' });
    expect((await a.inject({ method: 'DELETE', url: '/sessions/never' })).statusCode).toBe(404);
  } finally {
    await a.close();
  }
});

// Deleting a session removes its event log; the numbers-only process report has
// to be written before that or never (decision 9af64707).
it('leaves a process report when a coding session is deleted before its pull request ended', async () => {
  const a = buildServer({ eventStore: ctx.store, bus, conductor });
  await ctx.store.upsertProject({
    id: 'p-report',
    owner: 'team',
    repo: 'report',
    containerName: 'report',
    state: 'active',
  });
  await ctx.store.createSession({
    sessionId: 's-report',
    worktree: '/wt/s-report',
    model: 'm',
    projectId: 'p-report',
  });
  await ctx.store.appendEvent('s-report', { t: 'prompt', text: 'never kept' });
  isBusy.mockReturnValue(false);
  try {
    expect((await a.inject({ method: 'DELETE', url: '/sessions/s-report' })).statusCode).toBe(200);
    expect(await ctx.store.getSession('s-report')).toBeUndefined();
    expect(await ctx.store.processReports.list('p-report', new Date(0))).toEqual([
      expect.objectContaining({ sessionId: 's-report', outcome: 'deleted', turns: 1 }),
    ]);
  } finally {
    await a.close();
  }
});
