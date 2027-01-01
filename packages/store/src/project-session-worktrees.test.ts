import { expect, it } from 'vitest';
import { createTestDb } from './testing.js';

it('lists only the requested project worktrees in creation order', async () => {
  const ctx = await createTestDb();
  try {
    for (const id of ['p', 'q']) {
      await ctx.store.createProject({
        id,
        owner: 'team',
        repo: id,
        containerName: id,
        state: 'active',
      });
    }
    for (const [sessionId, projectId] of [
      ['z', 'p'],
      ['other', 'q'],
      ['a', 'p'],
    ] as const) {
      await ctx.store.createSession({
        model: 'm',
        sessionId,
        projectId,
        worktree: '/wt/' + sessionId,
      });
    }
    await expect(ctx.store.listProjectSessionWorktrees('p')).resolves.toEqual([
      { sessionId: 'z', worktree: '/wt/z' },
      { sessionId: 'a', worktree: '/wt/a' },
    ]);
  } finally {
    await ctx.close();
  }
});
