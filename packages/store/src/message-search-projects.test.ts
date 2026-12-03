import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  for (const id of ['p1', 'p2'])
    await ctx.store.upsertProject({
      id,
      owner: 'acme',
      repo: id,
      containerName: `dev-acme-${id}`,
      state: 'active',
    });
  for (const [sessionId, projectId] of [
    ['s1', 'p1'],
    ['s2', 'p2'],
    ['control', undefined],
  ] as const) {
    await ctx.store.createSession({
      sessionId,
      worktree: `/wt/${sessionId}`,
      model: 'm',
      ...(projectId === undefined ? {} : { projectId }),
    });
    await ctx.store.appendEvent(sessionId, { t: 'prompt', text: `offline notes ${sessionId}` });
  }
  await ctx.store.waitForMessageProjectionIdle();
});

const sessions = async (projectIds?: readonly string[]) =>
  (
    await ctx.store.searchMessages({
      query: 'offline',
      ...(projectIds === undefined ? {} : { projectIds }),
    })
  )
    .map((result) => result.sessionId)
    .sort();

it('searches only the given projects, leaving out sessions without one', async () => {
  expect(await sessions()).toEqual(['control', 's1', 's2']);
  // A member's search must not quote another project's or Verity Control's messages.
  expect(await sessions(['p1'])).toEqual(['s1']);
  expect(await sessions([])).toEqual([]);
});
