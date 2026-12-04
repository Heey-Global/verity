import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { EventStore } from './store.js';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

let ctx: TestDb;
const app = { repositoryId: 'default:p', number: 123 };
const api = { repositoryId: 'r-api', number: 123 };
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.store.createSession({ sessionId: 's', worktree: '/wt/s', model: 'test' });
  await ctx.store.createSession({ sessionId: 't', worktree: '/wt/t', model: 'test' });
});

it('starts empty, so a session follows its branch until someone changes the link', async () => {
  expect(await ctx.store.sessionIssueLinks.get('s')).toEqual({ chosen: null, removed: [] });
});

it('keeps one hand-picked issue per session, telling equal numbers apart by repository', async () => {
  await ctx.store.sessionIssueLinks.choose('s', app);
  await ctx.store.sessionIssueLinks.choose('s', api);
  await ctx.store.sessionIssueLinks.choose('t', app);
  // A second store reads the same rows: the choice survives a restart.
  const reopened = new EventStore(ctx.db);
  expect(await reopened.sessionIssueLinks.get('s')).toEqual({ chosen: api, removed: [] });
  expect(await reopened.sessionIssueLinks.get('t')).toEqual({ chosen: app, removed: [] });
});

it('removing drops the choice and remembers the issues; choosing one again revives it', async () => {
  await ctx.store.sessionIssueLinks.choose('s', api);
  await ctx.store.sessionIssueLinks.remove('s', [api, app]);
  await ctx.store.sessionIssueLinks.remove('s', [app]);
  expect(await ctx.store.sessionIssueLinks.get('s')).toEqual({ chosen: null, removed: [app, api] });

  await ctx.store.sessionIssueLinks.choose('s', app);
  expect(await ctx.store.sessionIssueLinks.get('s')).toEqual({ chosen: app, removed: [api] });
});

it('following the branch again clears the choice and the branch issue’s removal only', async () => {
  await ctx.store.sessionIssueLinks.remove('s', [app, api]);
  await ctx.store.sessionIssueLinks.choose('s', { repositoryId: 'r-api', number: 7 });
  await ctx.store.sessionIssueLinks.followBranch('s', app);
  expect(await ctx.store.sessionIssueLinks.get('s')).toEqual({ chosen: null, removed: [api] });
});

it('ends a closed choice only while it is still the choice', async () => {
  await ctx.store.sessionIssueLinks.choose('s', app);
  // Someone picked another issue in the meantime: the closed one must not take it down.
  await ctx.store.sessionIssueLinks.choose('s', api);
  expect(await ctx.store.sessionIssueLinks.endChosen('s', app)).toBe(false);
  expect(await ctx.store.sessionIssueLinks.endChosen('s', api)).toBe(true);
  expect(await ctx.store.sessionIssueLinks.get('s')).toEqual({ chosen: null, removed: [] });
});

it('goes with its session', async () => {
  await ctx.store.sessionIssueLinks.choose('s', app);
  await ctx.store.sessionIssueLinks.remove('s', [api]);
  await ctx.db.deleteFrom('sessions').where('session_id', '=', 's').execute();
  expect(await ctx.db.selectFrom('session_issue_links').selectAll().execute()).toEqual([]);
});
