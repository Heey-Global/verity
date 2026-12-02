import { sql } from 'kysely';
import type { QAMetricsRun, SessionTurnEvent } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  computeProcessReport,
  deletionEnd,
  failureKind,
  refreshProcessReportCi,
  writeSessionProcessReport,
} from './session-process-report.js';

// Recent minutes: reports older than retention are not written, so fixed dates would expire.
const base = Math.floor((Date.now() - 86_400_000) / 60_000) * 60_000;
const t = (minute: number) => new Date(base + minute * 60_000).toISOString();
const event = (
  type: SessionTurnEvent['type'],
  minute: number,
  steered = false,
  kind: string | null = type === 'error' ? 'run_failed' : null,
) => ({ type, at: t(minute), steered, kind });

let ids = 0;
function run(overrides: Partial<QAMetricsRun>): QAMetricsRun {
  return {
    runId: String(++ids),
    workflowId: 'ci',
    event: 'pull_request',
    branch: 'feature',
    sha: 'a',
    pullRequests: [7],
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    firstConclusion: 'success',
    createdAt: t(20),
    startedAt: t(20),
    completedAt: t(30),
    failedJobs: [],
    ...overrides,
  };
}

const compute = (
  events: SessionTurnEvent[],
  runs: QAMetricsRun[] | null,
  end: Partial<Parameters<typeof computeProcessReport>[0]['end']> = {},
) =>
  computeProcessReport({
    sessionId: 's',
    projectId: 'p',
    startedAt: t(0),
    events,
    ci: runs === null ? null : { runs, asOf: t(200) },
    end: { outcome: 'merged', prNumber: 7, at: t(100), ...end },
  });

describe('process report numbers', () => {
  it('counts turns and the idle time between them, steered prompts inside their turn', () => {
    const events = [
      event('prompt', 1),
      event('prompt', 3, true),
      event('result', 10),
      event('prompt', 40),
      event('error', 45),
    ];
    // 10 → 40 between turns, and 45 → 100 until the merge someone waited for.
    expect(compute(events, [])).toMatchObject({ turns: 2, idleSeconds: (30 + 55) * 60 });
    // Written late, the report does not count turns after the merge.
    expect(compute([...events, event('prompt', 120), event('result', 125)], [])).toMatchObject({
      turns: 2,
      idleSeconds: (30 + 55) * 60,
    });
    // An adapter error mid-turn does not end it; the turn ends at its result.
    expect(
      compute(
        [
          event('prompt', 1),
          event('error', 5, false, 'parse_error'),
          event('result', 10),
          event('prompt', 40),
          event('interrupted', 45),
        ],
        [],
        { outcome: 'deleted' },
      ),
    ).toMatchObject({ turns: 2, idleSeconds: 30 * 60 });
    // A turn cancelled without a result ends where the next one starts.
    expect(
      compute([event('prompt', 1), event('prompt', 20), event('result', 30)], []),
    ).toMatchObject({
      turns: 2,
      idleSeconds: 70 * 60,
    });
    // A deletion weeks later says nothing about waiting.
    expect(compute(events, [], { outcome: 'deleted' }).idleSeconds).toBe(30 * 60);
  });

  it('counts CI failures by kind, rework rounds and the wait per revision', () => {
    const runs = [
      run({ sha: 'a', createdAt: t(12), startedAt: t(12), completedAt: t(20) }),
      run({
        sha: 'a',
        workflowId: 'mobile',
        startedAt: t(14),
        completedAt: t(25),
        conclusion: 'failure',
        firstConclusion: 'failure',
        failedJobs: ['ESLint', 'Unit tests'],
      }),
      // A rerun that passed still failed first.
      run({
        sha: 'b',
        attempt: 2,
        firstConclusion: 'timed_out',
        failedJobs: null,
        startedAt: t(50),
        completedAt: t(60),
      }),
      // Still running: this revision has no end yet.
      run({ sha: 'c', status: 'pending', conclusion: null, completedAt: null }),
    ];
    expect(compute([], runs)).toMatchObject({
      prOpenedAt: t(12),
      ciRuns: 4,
      ciFailures: 2,
      failureKinds: { lint: 1, test: 1, build: 0, other: 1 },
      reworkRounds: 2,
      ciWaitSeconds: (13 + 10) * 60,
    });
    expect(compute([], [])).toMatchObject({ prOpenedAt: null, ciRuns: 0, ciWaitSeconds: null });
    // Not collected is not the same as no CI.
    expect(compute([], null)).toMatchObject({ ciAsOf: null, ciRuns: 0 });
    expect(compute([], [])).toMatchObject({ ciAsOf: t(200) });
  });

  it.each([
    ['Lint', 'lint'],
    ['prettier --check', 'lint'],
    ['Server tests (2/4)', 'test'],
    ['Typecheck', 'build'],
    ['Docker image', 'build'],
    ['Deploy preview', 'other'],
    ['Fetch latest schema', 'other'],
  ])('%s is a %s failure', (name, kind) => {
    expect(failureKind(name)).toBe(kind);
  });
});

describe('writing a process report', () => {
  let ctx: TestDb;
  beforeAll(async () => {
    ctx = await createTestDb();
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    await truncateAll(ctx.db);
    for (const [id, kind] of [
      ['p', 'github'],
      ['local', 'local'],
    ] as const)
      await ctx.store.upsertProject({
        id,
        owner: 'team',
        repo: id,
        containerName: id,
        state: 'active',
        kind,
      });
    for (const [sessionId, projectId] of [
      ['s', 'p'],
      ['l', 'local'],
    ] as const)
      await ctx.store.createSession({
        sessionId,
        projectId,
        worktree: `/tmp/${sessionId}`,
        model: 'm',
      });
    // The sessions started before the pull request ends the tests report.
    await sql`update sessions set created_at = now() - interval '2 days'`.execute(ctx.db);
  });

  it('writes once per session, from the stored runs of its pull request', async () => {
    await ctx.store.qaMetrics.attempted('p', { at: t(0), error: null, complete: true });
    await ctx.store.qaMetrics.record('p', {
      defaultBranch: 'main',
      attemptsKnown: true,
      runs: [{ ...run({ pullRequests: [7] }), needsDetail: false }],
      merges: [],
      runsSince: t(0),
      mergesSince: t(0),
    });
    const end = { outcome: 'merged' as const, prNumber: 7, at: t(100) };
    expect(
      await writeSessionProcessReport(ctx.store, { sessionId: 's', projectId: 'p' }, end),
    ).toBe(true);
    expect(
      await writeSessionProcessReport(
        ctx.store,
        { sessionId: 's', projectId: 'p' },
        { outcome: 'deleted', prNumber: null, at: t(200) },
      ),
    ).toBe(false);
    const [stored] = await ctx.store.processReports.list('p', new Date(0));
    expect(stored).toMatchObject({ outcome: 'merged', prNumber: 7, ciAsOf: t(0), ciRuns: 1 });
  });

  it('completes CI numbers read before the end once later runs are collected', async () => {
    const now = Date.now();
    const recent = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
    await ctx.store.qaMetrics.attempted('p', { at: recent(120), error: null, complete: true });
    const end = { outcome: 'merged' as const, prNumber: 7, at: recent(60) };
    await writeSessionProcessReport(ctx.store, { sessionId: 's', projectId: 'p' }, end);
    expect((await ctx.store.processReports.list('p', new Date(0)))[0]).toMatchObject({ ciRuns: 0 });

    // The next collection brings the green run from just before the merge.
    await ctx.store.qaMetrics.record('p', {
      defaultBranch: 'main',
      attemptsKnown: true,
      runs: [
        {
          ...run({ createdAt: recent(90), startedAt: recent(90), completedAt: recent(70) }),
          needsDetail: false,
        },
        // Pushed after the merge: not this session's work.
        { ...run({ sha: 'later', createdAt: recent(30) }), needsDetail: false },
      ],
      merges: [],
      runsSince: recent(120),
      mergesSince: recent(120),
    });
    await ctx.store.qaMetrics.attempted('p', { at: recent(1), error: null, complete: true });
    await refreshProcessReportCi(ctx.store, 'p');
    expect((await ctx.store.processReports.list('p', new Date(0)))[0]).toMatchObject({
      outcome: 'merged',
      ciRuns: 1,
      ciAsOf: recent(1),
      ciWaitSeconds: 20 * 60,
    });
    expect(await ctx.store.processReports.awaitingCi('p')).toEqual([]);
  });

  it('leaves CI open when the latest collection had gaps', async () => {
    await ctx.store.qaMetrics.attempted('p', { at: t(0), error: 'limited:runs', complete: true });
    const end = { outcome: 'merged' as const, prNumber: 7, at: new Date().toISOString() };
    await writeSessionProcessReport(ctx.store, { sessionId: 's', projectId: 'p' }, end);
    expect((await ctx.store.processReports.list('p', new Date(0)))[0]).toMatchObject({
      ciAsOf: null,
    });
    expect((await ctx.store.processReports.awaitingCi('p')).map((r) => r.sessionId)).toEqual(['s']);
  });

  it('leaves CI open while a failed run of the pull request has unread jobs', async () => {
    // Collected after the merge: only unfinished runs can keep the report open.
    const collected = new Date(Date.now() + 60_000).toISOString();
    await ctx.store.qaMetrics.attempted('p', { at: collected, error: null, complete: true });
    await ctx.store.qaMetrics.record('p', {
      defaultBranch: 'main',
      attemptsKnown: true,
      runs: [
        {
          ...run({ conclusion: 'failure', firstConclusion: 'failure', failedJobs: null }),
          needsDetail: true,
        },
        // Still running when collected: its result is not known yet.
        {
          ...run({
            runId: 'running',
            sha: 'b',
            status: 'pending',
            conclusion: null,
            firstConclusion: null,
            completedAt: null,
          }),
          needsDetail: false,
        },
        // Another pull request's backlog does not hold this one back.
        { ...run({ pullRequests: [8], conclusion: 'failure' }), needsDetail: true },
      ],
      merges: [],
      runsSince: t(0),
      mergesSince: t(0),
    });
    const end = { outcome: 'merged' as const, prNumber: 7, at: new Date().toISOString() };
    await writeSessionProcessReport(ctx.store, { sessionId: 's', projectId: 'p' }, end);
    expect((await ctx.store.processReports.list('p', new Date(0)))[0]).toMatchObject({
      ciAsOf: null,
    });
    const pending = (await ctx.store.qaMetrics.undetailed('p', 10)).find((r) =>
      r.pullRequests.includes(7),
    );
    await ctx.store.qaMetrics.detail('p', pending!, {
      firstConclusion: 'failure',
      failedJobs: ['Unit tests'],
    });
    // The failed run's jobs are read, but another run is still going.
    await refreshProcessReportCi(ctx.store, 'p');
    expect((await ctx.store.processReports.awaitingCi('p')).map((r) => r.sessionId)).toEqual(['s']);
    // The next collection sees the run finished.
    await ctx.store.qaMetrics.record('p', {
      defaultBranch: 'main',
      attemptsKnown: true,
      runs: [{ ...run({ runId: 'running', sha: 'b' }), needsDetail: false }],
      merges: [],
      runsSince: t(0),
      mergesSince: t(0),
    });
    await refreshProcessReportCi(ctx.store, 'p');
    expect((await ctx.store.processReports.list('p', new Date(0)))[0]).toMatchObject({
      ciAsOf: collected,
      failureKinds: { lint: 0, test: 1, build: 0, other: 0 },
    });
  });

  it('skips sessions without a coding project', async () => {
    const end = { outcome: 'deleted' as const, prNumber: null, at: t(100) };
    expect(
      await writeSessionProcessReport(ctx.store, { sessionId: 'l', projectId: 'local' }, end),
    ).toBe(false);
    expect(
      await writeSessionProcessReport(ctx.store, { sessionId: 'x', projectId: null }, end),
    ).toBe(false);
    expect(await ctx.store.processReports.list('local', new Date(0))).toEqual([]);
  });

  it('writes nothing for a pull request that ended before the session started', async () => {
    const end = {
      outcome: 'merged' as const,
      prNumber: 7,
      at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    };
    expect(
      await writeSessionProcessReport(ctx.store, { sessionId: 's', projectId: 'p' }, end),
    ).toBe(false);
  });

  it('writes nothing for an end retention would drop at once', async () => {
    const end = {
      outcome: 'merged' as const,
      prNumber: 7,
      at: new Date(Date.now() - 91 * 86_400_000).toISOString(),
    };
    expect(
      await writeSessionProcessReport(ctx.store, { sessionId: 's', projectId: 'p' }, end),
    ).toBe(false);
    expect(await ctx.store.processReports.settled('s')).toBe(false);
  });

  it('ends a deleted session with the pull request its default repository recorded', async () => {
    const end = await deletionEnd(
      {
        listSessionRepositoryWorkspaces: () =>
          Promise.resolve([
            { repositoryId: 'other', pullRequest: { number: 3 } },
            { repositoryId: 'default:p', pullRequest: { number: 9, url: 'u' } },
          ] as never),
      },
      { sessionId: 's', projectId: 'p' },
      Date.parse(t(5)),
    );
    expect(end).toEqual({ outcome: 'deleted', prNumber: 9, at: t(5) });
  });
});
