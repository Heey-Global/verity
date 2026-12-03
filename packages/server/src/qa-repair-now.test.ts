import Fastify from 'fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { registerProjectQARoutes } from './project-qa-routes.js';
import { registerQARepairNowRoute } from './qa-repair-now-route.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await truncateAll(ctx.db);
  await ctx.store.upsertProject({
    id: 'a',
    owner: 'team',
    repo: 'app',
    containerName: 'app',
    state: 'active',
  });
  await ctx.store.repairs.configureQA(true, 'admin');
  await ctx.store.repairs.configure('a', 'admin', 'monitor');
});

const failing = (extra: object = {}) =>
  JSON.stringify({ branch: 'fix', status: { checks: { failed: 1, total: 3 } }, ...extra });

type Issue = { id: string; key: string; state: string; repairNow: boolean; roundsAllowed: number };

async function server(code = true) {
  const app = Fastify();
  app.addHook('preHandler', async (request) => {
    request.localUserId = 'user';
  });
  vi.spyOn(ctx.store, 'isActiveAdministrator').mockResolvedValue(false);
  vi.spyOn(ctx.store, 'hasProjectPermission').mockImplementation(
    async (_user, _project, permission) => permission === 'read' || code,
  );
  const delegate = vi.fn(async () => {});
  registerProjectQARoutes(app, ctx.store, vi.fn(), async () => true);
  registerQARepairNowRoute(app, {
    store: ctx.store,
    sponsorAllowed: async () => true,
    delegate,
    changed: vi.fn(),
    log: vi.fn(),
  });
  const issues = async () =>
    new Map(
      (await app.inject({ method: 'GET', url: '/projects/a/qa' }))
        .json<{ issues: Issue[] }>()
        .issues.map((issue) => [issue.key, issue]),
    );
  const repairNow = (issueId: string) =>
    app.inject({ method: 'POST', url: `/projects/a/qa/issues/${issueId}/repair-now` });
  return { app, delegate, issues, repairNow };
}

it('starts one try of a case QA only watches, without switching repairs on', async () => {
  const incident = await ctx.store.repairs.observe('a', 'pr:7', 'sha', failing());
  const mandate = (await ctx.store.repairs.mandate('a'))!;
  // While QA only watches, the supervisor may not claim the case.
  expect(await ctx.store.repairs.claim(incident.id, 'repair', mandate.revision)).toBeUndefined();
  const { app, delegate, issues, repairNow } = await server();
  const issue = (await issues()).get('pr:7')!;
  expect(issue.repairNow).toBe(true);
  const reply = await repairNow(issue.id);
  expect(reply.statusCode).toBe(200);
  expect(delegate).toHaveBeenCalledWith('a', incident.id, 'sha');
  // The grant lets exactly this one claim through, and the mode stays "monitor".
  const claim = await ctx.store.repairs.claim(incident.id, 'repair', mandate.revision);
  expect(claim).toBeDefined();
  expect((await ctx.store.repairs.mandate('a'))?.mode).toBe('monitor');
  await ctx.store.repairs.finishAttempt(incident.id, claim!.dispatch_id!, 'verifying', '{}');
  // Used up by that repair: the same revision failing again needs the user again.
  await sql`update repair_incidents set state = 'open' where id = ${incident.id}`.execute(ctx.db);
  expect(await ctx.store.repairs.claim(incident.id, 'repair', mandate.revision)).toBeUndefined();
  await ctx.store.repairs.observe('a', 'pr:7', 'sha2', failing());
  const next = (await ctx.store.repairs.incidents('a')).find((i) => i.revision === 'sha2')!;
  expect(await ctx.store.repairs.claim(next.id, 'repair', mandate.revision)).toBeUndefined();
  await app.close();
});

it('offers no try where it cannot help, and refuses one asked for anyway', async () => {
  await ctx.store.repairs.observe('a', 'pr:8', 'sha', failing({ fork: true }));
  const { app, delegate, issues, repairNow } = await server();
  const issue = (await issues()).get('pr:8')!;
  // A fork stays a fork: the button would promise a repair QA can't push.
  expect(issue.repairNow).toBe(false);
  expect((await repairNow(issue.id)).statusCode).toBe(409);
  expect(delegate).not.toHaveBeenCalled();
  await app.close();
});

it('gives a case out of tries one more and needs the right to work with code', async () => {
  await ctx.store.repairs.configure('a', 'admin', 'automatic');
  const incident = await ctx.store.repairs.observe('a', 'pr:9', 'sha', failing());
  const mandate = (await ctx.store.repairs.mandate('a'))!;
  for (let n = 0; n < 2; n++) {
    const claim = await ctx.store.repairs.claim(incident.id, 'repair', mandate.revision);
    await ctx.store.repairs.finishAttempt(incident.id, claim!.dispatch_id!, 'verifying', '{}');
    await ctx.store.repairs.retry(incident.id, false);
  }
  await ctx.store.repairs.blockExhausted(incident.id);
  await ctx.store.repairs.projectQA.reconcile('a');
  const reader = await server(false);
  const stopped = (await reader.issues()).get('pr:9')!;
  expect(stopped).toMatchObject({ state: 'needs_you', repairNow: true });
  expect((await reader.repairNow(stopped.id)).statusCode).toBe(403);
  await reader.app.close();
  const { app, repairNow } = await server();
  const reply = await repairNow(stopped.id);
  expect(reply.statusCode).toBe(200);
  const after = reply.json<{ state: { issues: Issue[] } }>().state.issues[0]!;
  expect(after).toMatchObject({ state: 'open', roundsAllowed: stopped.roundsAllowed + 1 });
  await app.close();
});
