import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { ForgeObservationError } from './forge-observation-error.js';
import { createQAMetricsCollector, QA_METRICS_BACKFILL_MS } from './qa-metrics-collector.js';
import type { QAMetricsListedRun, QAMetricsSource } from './qa-metrics-source.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});

let clock = Date.parse('2026-12-02T12:00:00Z');
const iso = (offsetMs = 0) => new Date(clock + offsetMs).toISOString();

beforeEach(async () => {
  await truncateAll(ctx.db);
  clock = Date.parse('2026-12-02T12:00:00Z');
  for (const id of ['a', 'b'])
    await ctx.store.upsertProject({
      id,
      owner: 'team',
      repo: id,
      containerName: id,
      state: 'active',
    });
  await ctx.store.repairs.configureQA(true, 'admin');
  await ctx.store.repairs.configure('a', 'admin', 'automatic');
  await ctx.store.repairs.configure('b', 'admin', 'monitor');
});

function listed(overrides: Partial<QAMetricsListedRun>): QAMetricsListedRun {
  return {
    runId: '1',
    workflowId: 'ci',
    event: 'pull_request',
    branch: 'feature',
    sha: 'abc',
    pullRequests: [1],
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    firstConclusion: 'success',
    createdAt: iso(-3_600_000),
    startedAt: iso(-3_600_000),
    completedAt: iso(-3_000_000),
    ...overrides,
  };
}

function fakeSource(runs: () => QAMetricsListedRun[]) {
  const source = {
    attemptsKnown: true,
    defaultBranch: vi.fn(() => Promise.resolve('main')),
    runs: vi.fn<QAMetricsSource['runs']>(() => Promise.resolve({ runs: runs(), complete: true })),
    details: vi.fn((run: QAMetricsListedRun) =>
      Promise.resolve({ firstConclusion: 'failure', failedJobs: [`Lint of ${run.runId}`] }),
    ),
    merges: vi.fn<QAMetricsSource['merges']>(() => Promise.resolve({ merges: [], complete: true })),
    workflows: vi.fn(() =>
      Promise.resolve([
        { workflowId: 'ci', name: 'CI', path: '.github/workflows/ci.yml', releaseTrigger: false },
      ]),
    ),
  } satisfies QAMetricsSource;
  return source;
}

const collector = (source: (projectId: string) => QAMetricsSource | undefined, extra = {}) =>
  createQAMetricsCollector({
    store: ctx.store,
    enabled: () => Promise.resolve(true),
    authorized: () => Promise.resolve(true),
    source: (project) => Promise.resolve(source(project.id)),
    log: { warn: vi.fn() },
    now: () => clock,
    ...extra,
  });

describe('QA metrics collector', () => {
  it('collects once a day, reaching back eight weeks the first time', async () => {
    const source = fakeSource(() => [listed({})]);
    const run = collector(() => source);
    await run.tick();
    expect(source.runs.mock.calls.map(([since]) => since)).toEqual([
      iso(-QA_METRICS_BACKFILL_MS),
      iso(-QA_METRICS_BACKFILL_MS),
    ]);
    const { runs, workflows, state } = await ctx.store.qaMetrics.read('a', new Date(0));
    expect(runs.map((r) => r.runId)).toEqual(['1']);
    expect(workflows.map((w) => w.workflowId)).toEqual(['ci']);
    expect(state).toMatchObject({ defaultBranch: 'main', runsSince: iso(-3_600_000), error: null });

    clock += 23 * 3_600_000;
    await run.tick();
    expect(source.runs).toHaveBeenCalledTimes(2);
    clock += 3_600_000;
    await run.tick();
    // The next day reaches back three days, not eight weeks: forges keep a
    // rerun's creation time, so a run rerun later is only seen this way.
    expect(source.runs.mock.calls.slice(2).map(([since]) => since)).toEqual([
      iso(-3 * 86_400_000),
      iso(-3 * 86_400_000),
    ]);
  });

  it('reads details only for reruns and failures, within a budget, and resumes them', async () => {
    const many = Array.from({ length: 205 }, (_, i) =>
      listed({ runId: `f${String(i)}`, conclusion: 'failure', firstConclusion: 'failure' }),
    );
    const runs = [
      listed({ runId: 'green' }),
      listed({ runId: 'rerun', attempt: 2, firstConclusion: null }),
      listed({
        runId: 'open',
        status: 'pending',
        conclusion: null,
        firstConclusion: null,
        completedAt: null,
      }),
      ...many,
    ];
    const source = fakeSource(() => runs);
    const run = collector((id) => (id === 'a' ? source : undefined));
    await run.tick();
    expect(source.details).toHaveBeenCalledTimes(200);
    expect(source.details.mock.calls.map(([r]) => r.runId)).not.toContain('green');
    // An unfinished run holds the cursor so it is listed again when it ends.
    const collected = iso();
    expect(await ctx.store.qaMetrics.state('a')).toMatchObject({
      collectedAt: collected,
      runsSince: iso(-3_600_000),
    });

    // An hour later only the leftover detail reads follow; nothing is listed again.
    clock += 3_600_000;
    await run.tick();
    expect(source.details).toHaveBeenCalledTimes(206);
    expect(source.runs).toHaveBeenCalledOnce();
    expect(source.workflows).toHaveBeenCalledOnce();
    expect((await ctx.store.qaMetrics.state('a'))?.collectedAt).toBe(collected);
    clock += 3_600_000;
    await run.tick();
    expect(source.details).toHaveBeenCalledTimes(206);
    const stored = (await ctx.store.qaMetrics.read('a', new Date(0))).runs;
    expect(stored.find((r) => r.runId === 'rerun')).toMatchObject({
      firstConclusion: 'failure',
      failedJobs: ['Lint of rerun'],
    });
    expect((await ctx.store.qaMetrics.state('b'))?.error).toBe('unsupported');
  });

  it('times an attempt by its tick, so a slow collection is retried an hour later', async () => {
    const failing = fakeSource(() => []);
    failing.runs.mockImplementation(() => {
      clock += 20 * 60_000;
      return Promise.reject(new ForgeObservationError('timeout', 'actions/runs'));
    });
    const run = collector(() => failing);
    await run.tick();
    clock = Date.parse('2026-12-02T13:00:00Z');
    await run.tick();
    expect(failing.runs).toHaveBeenCalledTimes(4);
  });

  it('keeps a gap in the run or merge listing visible', async () => {
    const source = fakeSource(() => [listed({})]);
    source.runs.mockResolvedValue({ runs: [listed({})], complete: false });
    source.merges.mockResolvedValue({ merges: [], complete: false });
    await collector(() => source).tick();
    expect(await ctx.store.qaMetrics.state('a')).toMatchObject({
      error: 'limited:runs,merges',
      collectedAt: iso(),
    });
  });

  it('keeps a listing gap visible when detail reads fail and recover', async () => {
    const runs = [listed({ conclusion: 'failure', firstConclusion: 'failure' })];
    const source = fakeSource(() => runs);
    source.runs.mockResolvedValue({ runs, complete: false });
    source.details.mockRejectedValueOnce(new ForgeObservationError('rate-limit', 'jobs'));
    const run = collector((id) => (id === 'a' ? source : undefined));
    await run.tick();
    expect((await ctx.store.qaMetrics.state('a'))?.error).toBe('limited:runs');
    clock += 3_600_000;
    await run.tick();
    expect(source.runs).toHaveBeenCalledOnce();
    expect(await ctx.store.qaMetrics.state('a')).toMatchObject({
      error: 'limited:runs',
      collectedAt: iso(-3_600_000),
    });
    expect(await ctx.store.qaMetrics.undetailed('a', 10)).toEqual([]);
  });

  it('passes over a run it cannot read in detail, but stops at quota limits', async () => {
    const runs = ['bad', 'next'].map((runId) =>
      listed({ runId, conclusion: 'failure', firstConclusion: 'failure' }),
    );
    const source = fakeSource(() => runs);
    source.details.mockImplementation((run) =>
      run.runId === 'bad'
        ? Promise.reject(new SyntaxError('Unexpected token'))
        : Promise.resolve({ firstConclusion: 'failure', failedJobs: ['Lint'] }),
    );
    await collector((id) => (id === 'a' ? source : undefined)).tick();
    expect(await ctx.store.qaMetrics.undetailed('a', 10)).toEqual([]);
    const stored = (await ctx.store.qaMetrics.read('a', new Date(0))).runs;
    expect(stored.map((r) => [r.runId, r.failedJobs])).toEqual([
      ['bad', null],
      ['next', ['Lint']],
    ]);

    const limited = fakeSource(() => runs.map((r) => ({ ...r, runId: `${r.runId}-2` })));
    limited.details.mockRejectedValue(new ForgeObservationError('rate-limit', 'jobs'));
    // Project b was tried in the tick above; it is due again an hour later.
    clock += 3_600_000;
    await collector((id) => (id === 'b' ? limited : undefined)).tick();
    expect(limited.details).toHaveBeenCalledOnce();
    expect(await ctx.store.qaMetrics.undetailed('b', 10)).toHaveLength(2);
    expect((await ctx.store.qaMetrics.state('b'))?.error).toBe('rate-limit:jobs');
  });

  it('records a failing project and still collects the others', async () => {
    const failing = fakeSource(() => []);
    failing.runs.mockRejectedValue(new ForgeObservationError('rate-limit', 'actions/runs'));
    const working = fakeSource(() => [listed({})]);
    const log = { warn: vi.fn() };
    await collector((id) => (id === 'a' ? failing : working), { log }).tick();
    expect(await ctx.store.qaMetrics.state('a')).toMatchObject({
      error: 'rate-limit:actions/runs',
      collectedAt: null,
    });
    expect((await ctx.store.qaMetrics.state('b'))?.collectedAt).toBe(iso());
    expect(log.warn).toHaveBeenCalledOnce();
  });

  const earlyReport = (sessionId: string) =>
    ctx.store.processReports.write({
      sessionId,
      projectId: 'a',
      outcome: 'merged',
      prNumber: 1,
      sessionStartedAt: iso(-7_200_000),
      prOpenedAt: null,
      endedAt: iso(-1_800_000),
      turns: 1,
      idleSeconds: 0,
      ciAsOf: null,
      ciRuns: 0,
      ciFailures: 0,
      failureKinds: { lint: 0, test: 0, build: 0, other: 0 },
      reworkRounds: 0,
      ciWaitSeconds: null,
    });

  it('completes report CI only from a listing without gaps', async () => {
    await earlyReport('merged-early');
    const prRun = listed({ pullRequests: [1] });
    const source = fakeSource(() => [prRun]);
    source.runs.mockResolvedValueOnce({ runs: [], complete: false });
    source.runs.mockImplementation((since) =>
      Promise.resolve({ runs: prRun.createdAt >= since ? [prRun] : [], complete: true }),
    );
    const run = collector((id) => (id === 'a' ? source : undefined));
    await run.tick();
    expect((await ctx.store.processReports.list('a', new Date(0)))[0]).toMatchObject({
      ciAsOf: null,
      ciRuns: 0,
    });
    clock += 3 * 24 * 3_600_000;
    await run.tick();
    expect((await ctx.store.processReports.list('a', new Date(0)))[0]).toMatchObject({
      ciAsOf: iso(),
      ciRuns: 1,
    });
  });

  it('completes report CI after the failed runs’ jobs are read', async () => {
    await earlyReport('merged-early');
    const source = fakeSource(() => [
      listed({ pullRequests: [1], conclusion: 'failure', firstConclusion: 'failure' }),
    ]);
    await collector((id) => (id === 'a' ? source : undefined)).tick();
    // Read before the jobs, the failure would be filed under "other" for good.
    expect((await ctx.store.processReports.list('a', new Date(0)))[0]).toMatchObject({
      ciRuns: 1,
      failureKinds: { lint: 1, test: 0, build: 0, other: 0 },
    });
  });

  it('measures nothing while QA is off, paused, deferred or its sponsor lost access', async () => {
    const source = fakeSource(() => []);
    await collector(() => source, { enabled: () => Promise.resolve(false) }).tick();
    await ctx.store.repairs.configure('a', 'admin', 'paused');
    await ctx.store.repairs.configure('b', 'admin', 'off');
    await collector(() => source).tick();
    await ctx.store.repairs.configure('a', 'admin', 'monitor');
    await collector(() => source, { deferred: () => Promise.resolve(true) }).tick();
    await collector(() => source, { authorized: () => Promise.resolve(false) }).tick();
    expect(source.runs).not.toHaveBeenCalled();
  });
});
