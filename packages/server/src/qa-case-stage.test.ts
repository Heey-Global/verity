import Fastify from 'fastify';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { registerProjectQARoutes, type QASponsorCheck } from './project-qa-routes.js';
import { casePhase, QA_REVIEW_INTERVAL_MS, waitingBlocker } from './qa-case-stage.js';
import { QA_REPAIR_BLOCKERS } from './qa-repair-blocker.js';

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
  await ctx.store.repairs.configure('a', 'admin', 'automatic');
});

async function stages(sponsorAllowed?: QASponsorCheck) {
  const server = Fastify();
  server.addHook('preHandler', async (request) => {
    request.localUserId = 'user';
  });
  vi.spyOn(ctx.store, 'isActiveAdministrator').mockResolvedValue(true);
  registerProjectQARoutes(server, ctx.store, vi.fn(), sponsorAllowed);
  try {
    const state = (await server.inject({ method: 'GET', url: '/projects/a/qa' })).json<{
      issues: { key: string; roundsUsed: number; stage: unknown }[];
    }>();
    return new Map(state.issues.map((issue) => [issue.key, issue]));
  } finally {
    await server.close();
  }
}

const failing = (extra: object = {}) =>
  JSON.stringify({ branch: 'fix', status: { checks: { failed: 2, total: 9 } }, ...extra });

it('shows a case red again after a try as failed, not as checking', async () => {
  // The silent failure this guards: after a try, the page said "checks decide"
  // while the forge already showed the new revision red.
  const first = await ctx.store.repairs.observe('a', 'pr:2926', 'sha1', failing());
  const mandate = await ctx.store.repairs.mandate('a');
  const claim = await ctx.store.repairs.claim(first.id, 'repair', mandate!.revision);
  expect(claim).toBeDefined();
  expect((await stages()).get('pr:2926')?.stage).toEqual({ phase: 'repairing', blocker: null });

  await ctx.store.repairs.finishAttempt(first.id, claim!.dispatch_id!, 'verifying', first.evidence);
  expect((await stages()).get('pr:2926')?.stage).toEqual({ phase: 'checking', blocker: null });

  // The try pushed sha2; its checks still run, then come back red.
  await ctx.store.repairs.supersede('a', 'pr:2926', 'sha2');
  expect((await stages()).get('pr:2926')?.stage).toEqual({ phase: 'checking', blocker: null });
  await ctx.store.repairs.observe('a', 'pr:2926', 'sha2', failing());
  const red = (await stages()).get('pr:2926');
  expect(red).toMatchObject({ roundsUsed: 1, stage: { phase: 'failed' } });
  expect(red?.stage).toMatchObject({ blocker: { kind: 'next_review' } });
});

it('names the reason the supervisor would skip a failed case', async () => {
  await ctx.store.repairs.observe('a', 'pr:1', 'sha', failing({ fork: true }));
  await ctx.store.repairs.observe('a', 'pr:2', 'sha', failing());
  await ctx.store.createSession({
    sessionId: 'owner',
    projectId: 'a',
    worktree: '/wt/owner',
    model: 'm',
  });
  await ctx.store.repairs.registerSessionOrigin('a', 'pr:2', 'owner');
  let found = await stages();
  expect(found.get('pr:1')?.stage).toEqual({ phase: 'failed', blocker: { kind: 'fork' } });
  expect(found.get('pr:2')?.stage).toEqual({ phase: 'failed', blocker: { kind: 'own_session' } });

  // A sponsor check that fails names no reason rather than failing the page.
  found = await stages(async () => {
    throw new Error('directory unavailable');
  });
  expect(found.get('pr:1')?.stage).toEqual({ phase: 'failed', blocker: { kind: 'fork' } });
  // Nor does it promise a review time for a case only the sponsor check could hold.
  await ctx.store.repairs.observe('a', 'pr:3', 'sha', failing());
  found = await stages(async () => {
    throw new Error('directory unavailable');
  });
  expect(found.get('pr:3')?.stage).toEqual({ phase: 'failed', blocker: null });

  found = await stages(async () => false);
  expect(found.get('pr:1')?.stage).toEqual({ phase: 'failed', blocker: { kind: 'unauthorized' } });

  await ctx.store.repairs.configure('a', 'admin', 'monitor');
  found = await stages();
  expect(found.get('pr:1')?.stage).toEqual({ phase: 'failed', blocker: { kind: 'watching' } });
});

it('takes the phase from the live incident, whatever came before it', () => {
  const incident = (state: string, owner: string | null = null) =>
    ({ state, owner_session_id: owner }) as Parameters<typeof casePhase>[0][number];
  expect(casePhase([incident('open'), incident('verifying')])).toBe('failed');
  expect(casePhase([incident('superseded'), incident('verifying')])).toBe('checking');
  expect(casePhase([incident('working', 'repair')])).toBe('repairing');
  expect(casePhase([incident('resolved')])).toBe('green');
  expect(casePhase([incident('awaiting_merge')])).toBe('checking');
});

it('queues the cases the free slots cannot take, and otherwise names QA next review', () => {
  const now = Date.parse('2026-12-03T05:30:00Z');
  const wait = (running: number, earlier: number, checkedAt: string | null = null) =>
    waitingBlocker({ running, capacity: 3, earlier, checkedAt, now });
  // Two slots free, four cases: the first two get one, the others queue in order.
  expect(wait(1, 0, '2026-12-03T05:29:00Z')).toEqual({
    kind: 'next_review',
    at: new Date(Date.parse('2026-12-03T05:29:00Z') + QA_REVIEW_INTERVAL_MS).toISOString(),
  });
  expect(wait(1, 1).kind).toBe('next_review');
  expect(wait(1, 2)).toEqual({ kind: 'queued', ahead: 0 });
  expect(wait(1, 3)).toEqual({ kind: 'queued', ahead: 1 });
  expect(wait(3, 0)).toEqual({ kind: 'queued', ahead: 0 });
  // A review that is overdue happens now, never in the past.
  expect(wait(0, 0, '2026-12-03T05:00:00Z')).toEqual({
    kind: 'next_review',
    at: new Date(now).toISOString(),
  });
});

it('gives the app a label for every reason the server can send', () => {
  // A reason the app does not list arrives as no reason at all: the case then
  // reads as if nothing held it back, and every check stays green.
  const app = readFileSync(new URL('../../mobile/src/project-qa-api.ts', import.meta.url), 'utf8');
  const listed = /qaRepairBlockerKinds = \[([^\]]*)\]/.exec(app)?.[1] ?? '';
  const kinds = [...listed.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
  expect(kinds).toEqual([...QA_REPAIR_BLOCKERS]);
});

it('names the failed checks and where to see the case, from the newest observation', async () => {
  await ctx.store.repairs.observe(
    'a',
    'pr:5',
    'sha',
    failing({
      status: {
        checks: { failed: 2, total: 9 },
        failedChecks: ['typecheck', 'e2e'],
        url: 'https://github.com/team/app/pull/5',
      },
    }),
  );
  await ctx.store.repairs.observe(
    'a',
    'workflow:CI',
    'sha',
    JSON.stringify({ workflow: 'CI', url: 'https://github.com/team/app/actions/runs/1' }),
  );
  await ctx.store.repairs.observe(
    'a',
    'pr:6',
    'sha',
    failing({ status: { checks: { failed: 1, total: 2 }, url: 'javascript:alert(1)' } }),
  );
  const issues = (await stages()) as unknown as Map<
    string,
    { failing: string | null; checks: string[]; url: string | null }
  >;
  expect(issues.get('pr:5')).toMatchObject({
    failing: 'typecheck, e2e',
    checks: ['typecheck', 'e2e'],
    url: 'https://github.com/team/app/pull/5',
  });
  expect(issues.get('workflow:CI')).toMatchObject({
    checks: [],
    url: 'https://github.com/team/app/actions/runs/1',
  });
  // The app opens this link; only a web address of the forge may reach it.
  expect(issues.get('pr:6')).toMatchObject({ failing: '1 of 2 checks failed', url: null });
});
