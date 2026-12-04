import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import type { ProjectPermission } from '@verity/store';
import { registerProjectQAChatRoute, registerProjectQARoutes } from './project-qa-routes.js';
import type { ProjectQAMetrics, QAMetric } from './qa-metrics-weeks.js';
import { qaTimeLostTaskId } from './qa-time-lost.js';
import { registerRepairRoutes } from './repair-routes.js';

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

/** An app acting as `user` with the given project permissions. */
function app(permissions: readonly ProjectPermission[], admin = false) {
  const server = Fastify();
  server.addHook('preHandler', async (request) => {
    request.localUserId = 'user';
  });
  vi.spyOn(ctx.store, 'isActiveAdministrator').mockResolvedValue(admin);
  vi.spyOn(ctx.store, 'hasProjectPermission').mockImplementation(async (_user, _project, p) =>
    permissions.includes(p),
  );
  const changed = vi.fn();
  registerProjectQARoutes(server, ctx.store, changed);
  registerRepairRoutes(server, ctx.store);
  return { server, changed };
}

async function stoppedIssue() {
  await ctx.store.repairs.observe(
    'a',
    'pr:88',
    'sha',
    '{"status":{"checks":{"failed":2,"total":9}}}',
  );
  const [issue] = await ctx.store.repairs.projectQA.issues('a');
  await ctx.store.repairs.projectQA.stop('a', issue!.id, 'beyond-mandate', 'Needs a migration');
  return issue!;
}

it('shows readers the QA state and its stopped issues, but lets only members with Code decide', async () => {
  const issue = await stoppedIssue();
  const reader = app(['read']);
  try {
    const state = (await reader.server.inject({ method: 'GET', url: '/projects/a/qa' })).json();
    expect(state).toMatchObject({
      enabled: true,
      coding: true,
      mode: 'automatic',
      sources: { pullRequests: { failing: 1, readable: false } },
    });
    expect(state.issues[0]).toMatchObject({
      key: 'pr:88',
      state: 'needs_you',
      reason: 'beyond-mandate',
      failing: '2 of 9 checks failed',
      roundsAllowed: 2,
    });
    const refused = await reader.server.inject({
      method: 'POST',
      url: `/projects/a/qa/issues/${issue.id}/decision`,
      payload: { decision: 'another_round' },
    });
    expect(refused.statusCode).toBe(403);
  } finally {
    await reader.server.close();
  }
  // Edit alone does not decide about QA's repairs; that is working with code.
  const editor = app(['read', 'execute']);
  try {
    expect(
      (
        await editor.server.inject({
          method: 'POST',
          url: `/projects/a/qa/issues/${issue.id}/decision`,
          payload: { decision: 'another_round' },
        })
      ).statusCode,
    ).toBe(403);
  } finally {
    await editor.server.close();
  }
  const executor = app(['read', 'execute', 'code']);
  try {
    const decided = await executor.server.inject({
      method: 'POST',
      url: `/projects/a/qa/issues/${issue.id}/decision`,
      payload: { decision: 'another_round' },
    });
    expect(decided.statusCode).toBe(200);
    expect(decided.json().state.issues[0]).toMatchObject({ state: 'open', roundsAllowed: 3 });
    expect(executor.changed).toHaveBeenCalledWith('a');
    // Answered once: the issue no longer waits.
    const again = await executor.server.inject({
      method: 'POST',
      url: `/projects/a/qa/issues/${issue.id}/decision`,
      payload: { decision: 'defer' },
    });
    expect(again.statusCode).toBe(409);
  } finally {
    await executor.server.close();
  }
});

it('refuses a decision about another project’s issue', async () => {
  await ctx.store.upsertProject({
    id: 'b',
    owner: 'team',
    repo: 'site',
    containerName: 'site',
    state: 'active',
  });
  const issue = await stoppedIssue();
  const executor = app(['read', 'execute', 'code']);
  try {
    const response = await executor.server.inject({
      method: 'POST',
      url: `/projects/b/qa/issues/${issue.id}/decision`,
      payload: { decision: 'take_over' },
    });
    expect(response.statusCode).toBe(409);
    expect((await ctx.store.repairs.projectQA.issue('a', issue.id))?.state).toBe('needs_you');
  } finally {
    await executor.server.close();
  }
});

it('needs project management to switch QA off or pause it', async () => {
  const executor = app(['read', 'execute']);
  try {
    const refused = await executor.server.inject({
      method: 'PUT',
      url: '/projects/a/repairs',
      payload: { mode: 'off' },
    });
    expect(refused.statusCode).toBe(403);
  } finally {
    await executor.server.close();
  }
  const manager = app(['read', 'execute', 'manage']);
  try {
    const paused = await manager.server.inject({
      method: 'PUT',
      url: '/projects/a/repairs',
      payload: { mode: 'paused' },
    });
    expect(paused.statusCode).toBe(200);
    expect((await ctx.store.repairs.mandate('a'))?.mode).toBe('paused');
  } finally {
    await manager.server.close();
  }
});

it('lets only administrators release the emergency brake', async () => {
  await ctx.store.repairs.projectQA.checkBrake();
  const member = app(['read', 'execute', 'manage']);
  try {
    const refused = await member.server.inject({
      method: 'POST',
      url: '/settings/qa/brake/release',
    });
    expect(refused.statusCode).toBe(403);
  } finally {
    await member.server.close();
  }
  const admin = app([], true);
  try {
    const released = await admin.server.inject({
      method: 'POST',
      url: '/settings/qa/brake/release',
    });
    expect(released.statusCode).toBe(200);
    expect(await ctx.store.repairs.projectQA.brake()).toBeNull();
  } finally {
    await admin.server.close();
  }
});

it('lists what QA did with the pull request title people recognize', async () => {
  await ctx.store.repairs.observe(
    'a',
    'pr:88',
    'sha',
    '{"author":"renovate[bot]","status":{"title":"Pin Node 24","checks":{"failed":1,"total":3}}}',
  );
  const reader = app(['read']);
  try {
    const state = (await reader.server.inject({ method: 'GET', url: '/projects/a/qa' })).json();
    expect(state.issues[0]).toMatchObject({ title: 'Pin Node 24', author: 'renovate[bot]' });
    expect(state.activity).toEqual([
      expect.objectContaining({ kind: 'failed', key: 'pr:88', title: 'Pin Node 24' }),
    ]);
  } finally {
    await reader.server.close();
  }
});

it('opens the QA chat before QA ever reviewed the project, once, for members who may work with the agent', async () => {
  const server = Fastify();
  server.addHook('preHandler', async (request) => {
    request.localUserId = 'user';
  });
  let permitted = false;
  vi.spyOn(ctx.store, 'isActiveAdministrator').mockResolvedValue(false);
  vi.spyOn(ctx.store, 'hasProjectPermission').mockImplementation(
    async (_user, _project, p) => permitted && p === 'execute',
  );
  const ensure = vi.fn(async (projectId: string, sessionId: string) => {
    await ctx.store.createSession({
      sessionId,
      projectId,
      worktree: `/tmp/${sessionId}`,
      model: 'm',
    });
  });
  registerProjectQAChatRoute(server, ctx.store, ensure);
  try {
    expect((await server.inject({ method: 'POST', url: '/projects/a/qa/chat' })).statusCode).toBe(
      403,
    );
    permitted = true;
    // Two opens at once share one new session.
    const [first, second] = await Promise.all([
      server.inject({ method: 'POST', url: '/projects/a/qa/chat' }),
      server.inject({ method: 'POST', url: '/projects/a/qa/chat' }),
    ]);
    expect(first.statusCode).toBe(200);
    const { sessionId } = first.json<{ sessionId: string }>();
    expect(second.json()).toEqual({ sessionId });
    expect((await ctx.store.repairs.projectQA.role('a'))?.session_id).toBe(sessionId);
    // The same session every time; no second one is created.
    expect((await server.inject({ method: 'POST', url: '/projects/a/qa/chat' })).json()).toEqual({
      sessionId,
    });
    expect(ensure).toHaveBeenCalledTimes(1);
    // A project without a code repository has no QA to chat with.
    await ctx.store.upsertProject({
      id: 'notes',
      owner: 'team',
      repo: 'notes',
      containerName: 'notes',
      state: 'active',
      kind: 'local',
    });
    await ctx.store.repairs.configure('notes', 'admin', 'automatic');
    expect(
      (await server.inject({ method: 'POST', url: '/projects/notes/qa/chat' })).statusCode,
    ).toBe(404);
    expect(ensure).toHaveBeenCalledTimes(1);
    await ctx.store.repairs.configure('a', 'admin', 'off');
    expect((await server.inject({ method: 'POST', url: '/projects/a/qa/chat' })).statusCode).toBe(
      409,
    );
  } finally {
    await server.close();
  }
});

it('shows readers the weekly numbers once a collection stored runs', async () => {
  const outsider = app([]);
  try {
    expect(
      (await outsider.server.inject({ method: 'GET', url: '/projects/a/qa/metrics' })).statusCode,
    ).toBe(403);
  } finally {
    await outsider.server.close();
  }
  const reader = app(['read']);
  try {
    // Before the first collection there is nothing to compare, not a week of zeros.
    expect(
      (await reader.server.inject({ method: 'GET', url: '/projects/a/qa/metrics' })).json(),
    ).toEqual({ collectedAt: null, limited: false, metrics: null, timeLost: null });

    const now = Date.now();
    const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
    await ctx.store.qaMetrics.record('a', {
      defaultBranch: 'main',
      attemptsKnown: true,
      runs: [
        {
          runId: '1',
          workflowId: 'ci',
          event: 'pull_request',
          branch: 'feat',
          sha: 'abc',
          pullRequests: [7],
          attempt: 1,
          status: 'completed',
          conclusion: 'success',
          firstConclusion: 'success',
          createdAt: at(10),
          startedAt: at(10),
          completedAt: at(4),
          failedJobs: null,
          needsDetail: false,
        },
      ],
      merges: [],
      workflows: [
        { workflowId: 'ci', name: 'CI', path: '.github/workflows/ci.yml', releaseTrigger: false },
        {
          workflowId: 'ship',
          name: 'Ship',
          path: '.github/workflows/ship.yml',
          releaseTrigger: true,
        },
      ],
      runsSince: at(60),
      mergesSince: at(60),
    });
    await ctx.store.qaMetrics.attempted('a', {
      at: at(1),
      error: 'limited:runs',
      complete: true,
    });
    const body = (
      await reader.server.inject({ method: 'GET', url: '/projects/a/qa/metrics' })
    ).json<ProjectQAMetrics>();
    expect(body).toMatchObject({ collectedAt: at(1), limited: true });
    // Shortly after Monday 00:00 UTC the run still counts in the week before.
    const measured = (metric: QAMetric) => metric.weeks.filter((week) => week.count);
    expect(measured(body.metrics!.ciDuration)).toEqual([expect.objectContaining({ value: 360 })]);
    expect(measured(body.metrics!.greenFirstTry)).toEqual([expect.objectContaining({ value: 1 })]);
    // A release workflow without a release yet: nothing measured, not unavailable.
    expect(body.metrics!.releaseDuration.comparison).toBe('first-week');
    expect(body.metrics!.releaseWorkflows).toEqual([
      { workflowId: 'ship', name: 'Ship', detectedBy: 'trigger' },
    ]);
    // The app parses this answer strictly (packages/mobile/src/project-qa-api.ts):
    // a renamed field there leaves the QA page without numbers, not this test red.
    for (const key of [
      'ciDuration',
      'greenFirstTry',
      'releaseDuration',
      'mergeToRelease',
    ] as const) {
      expect(body.metrics![key].weeks).toHaveLength(8);
      for (const week of body.metrics![key].weeks) {
        expect(Object.keys(week).sort()).toEqual(['count', 'start', 'value']);
        expect(week.start).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/u);
        expect(week.value === null || typeof week.value === 'number').toBe(true);
      }
    }
    expect(Object.keys(body.metrics!).sort()).toEqual([
      'attemptsKnown',
      'ciDuration',
      'greenFirstTry',
      'mergeToRelease',
      'releaseDuration',
      'releaseWorkflows',
    ]);
  } finally {
    await reader.server.close();
  }
});

it('names where time is lost and whether its task was already created', async () => {
  const now = Date.now();
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  const rerun = (runId: string) => ({
    runId,
    workflowId: 'ci',
    event: 'pull_request',
    branch: 'feat',
    sha: runId,
    pullRequests: [7],
    attempt: 2,
    status: 'completed' as const,
    conclusion: 'success',
    firstConclusion: 'failure',
    createdAt: at(30),
    startedAt: at(30),
    completedAt: at(20),
    failedJobs: null,
    needsDetail: false,
  });
  await ctx.store.qaMetrics.record('a', {
    defaultBranch: 'main',
    attemptsKnown: true,
    runs: [rerun('1'), rerun('2'), rerun('3')],
    merges: [],
    runsSince: at(60),
    mergesSince: at(60),
  });
  await ctx.store.qaMetrics.attempted('a', { at: at(1), error: null, complete: true });
  const reader = app(['read']);
  try {
    const read = async () =>
      (await reader.server.inject({ method: 'GET', url: '/projects/a/qa/metrics' })).json<{
        timeLost: {
          key: string;
          taskId: string;
          taskCreated: boolean;
          fix: { sessionId: string; done: boolean } | null;
        }[];
      }>().timeLost;
    const [found] = await read();
    expect(found).toMatchObject({ key: 'reruns', taskCreated: false, fix: null });
    // "Start fix" saves under the suggestion's own id, so the page can tell.
    await ctx.db
      .insertInto('users')
      .values({ id: 'user', role: 'member', status: 'active' })
      .execute();
    await ctx.store.tasks.upsert({
      id: found!.taskId,
      ownerUserId: 'user',
      projectId: 'a',
      origin: 'user',
      title: 'Make CI runs pass on their first attempt',
    });
    expect((await read())[0]).toMatchObject({ key: 'reruns', taskCreated: true, fix: null });
    await ctx.store.tasks.delete(found!.taskId, 'user');
    // Last week's task still covers this week's evidence while it is open: the
    // card follows it, so "Start fix" does not send a second session after it.
    const lastWeek = qaTimeLostTaskId('user', 'a', 'reruns', Date.now() - 7 * 86_400_000);
    await ctx.store.tasks.upsert({
      id: lastWeek,
      ownerUserId: 'user',
      projectId: 'a',
      origin: 'user',
      title: 'Make CI runs pass on their first attempt',
    });
    expect((await read())[0]).toMatchObject({ taskId: lastWeek, taskCreated: true });
    await ctx.store.tasks.patch(lastWeek, 'user', { status: 'dropped' });
    expect((await read())[0]).toMatchObject({ taskId: found!.taskId, taskCreated: false });
  } finally {
    await reader.server.close();
  }
});
