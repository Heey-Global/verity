import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { QAMetricsRun } from './qa-metrics.js';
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
  await ctx.store.upsertProject({
    id: 'p',
    owner: 'team',
    repo: 'p',
    containerName: 'p',
    state: 'active',
  });
});

const metrics = () => ctx.store.qaMetrics;
const now = Date.now();
const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();

function run(
  overrides: Partial<QAMetricsRun & { needsDetail: boolean }> = {},
): QAMetricsRun & { needsDetail: boolean } {
  return {
    runId: '1',
    workflowId: 'ci',
    event: 'pull_request',
    branch: 'feature',
    sha: 'abc',
    pullRequests: [7],
    attempt: 1,
    status: 'completed',
    conclusion: 'failure',
    firstConclusion: 'failure',
    createdAt: at(2),
    startedAt: at(2),
    completedAt: at(1),
    failedJobs: null,
    needsDetail: true,
    ...overrides,
  };
}

const observe = (runs: ReturnType<typeof run>[], extra: { workflows?: never[] } = {}) =>
  metrics().record('p', {
    defaultBranch: 'main',
    attemptsKnown: false,
    runs,
    merges: [],
    runsSince: at(3),
    mergesSince: at(3),
    ...extra,
  });

describe('QA metrics store', () => {
  it('keeps the first result when a forge overwrites a rerun', async () => {
    await observe([run()]);
    await metrics().detail(
      'p',
      { runId: '1', attempt: 1, status: 'completed', conclusion: 'failure' },
      {
        firstConclusion: 'failure',
        failedJobs: ['lint'],
      },
    );
    // Forgejo reports the rerun under the same run id with its final result.
    await observe([run({ conclusion: 'success', firstConclusion: 'success', needsDetail: false })]);
    const { runs } = await metrics().read('p', new Date(at(24)));
    expect(runs.map((r) => [r.conclusion, r.firstConclusion, r.failedJobs])).toEqual([
      ['success', 'failure', ['lint']],
    ]);
  });

  it('reads a run in detail again once its attempt changed, and not before', async () => {
    await observe([run()]);
    await metrics().detail(
      'p',
      { runId: '1', attempt: 1, status: 'completed', conclusion: 'failure' },
      {
        firstConclusion: 'failure',
        failedJobs: ['Lint'],
      },
    );
    await observe([run()]);
    expect(await metrics().undetailed('p', 10)).toEqual([]);
    expect((await metrics().read('p', new Date(at(24)))).runs[0]?.failedJobs).toEqual(['Lint']);

    await observe([run({ attempt: 2, conclusion: 'success', firstConclusion: null })]);
    const pending = await metrics().undetailed('p', 10);
    expect(pending.map((r) => [r.attempt, r.failedJobs])).toEqual([[2, null]]);
    // A detail read of the attempt before must not settle the newer one.
    await metrics().detail(
      'p',
      { runId: '1', attempt: 1, status: 'completed', conclusion: 'failure' },
      {
        firstConclusion: 'failure',
        failedJobs: [],
      },
    );
    expect(await metrics().undetailed('p', 10)).toHaveLength(1);
  });

  it('does not settle a Forgejo run rerun in place while its details were read', async () => {
    await observe([run()]);
    const [read] = await metrics().undetailed('p', 10);
    // Meanwhile Forgejo reran it under the same attempt, and it is running again.
    await observe([run({ status: 'pending', conclusion: null, needsDetail: false })]);
    await metrics().detail('p', read!, { firstConclusion: 'failure', failedJobs: ['Old'] });
    await observe([run({ conclusion: 'failure' })]);
    expect((await metrics().undetailed('p', 10)).map((r) => r.failedJobs)).toEqual([null]);
  });

  it('stores a run listed twice in one collection once', async () => {
    await observe([run(), run({ conclusion: 'success', firstConclusion: 'success' })]);
    const { runs } = await metrics().read('p', new Date(0));
    expect(runs.map((r) => r.conclusion)).toEqual(['success']);
  });

  it('prunes observations older than 90 days and replaces the workflows', async () => {
    await metrics().record('p', {
      defaultBranch: 'main',
      attemptsKnown: true,
      runs: [run({ runId: 'old', createdAt: at(91 * 24) }), run({ runId: 'new' })],
      merges: [
        { number: 1, mergedAt: at(91 * 24), sha: null },
        { number: 2, mergedAt: at(1), sha: 'def' },
        // Listed twice when it was updated between two pages.
        { number: 2, mergedAt: at(1), sha: 'def' },
      ],
      workflows: [
        { workflowId: 'ci', name: 'CI', path: '.github/workflows/ci.yml', releaseTrigger: false },
      ],
      runsSince: at(3),
      mergesSince: at(3),
    });
    await metrics().record('p', {
      defaultBranch: 'main',
      attemptsKnown: true,
      runs: [],
      merges: [],
      workflows: [
        {
          workflowId: 'release',
          name: 'Release',
          path: '.github/workflows/release.yml',
          releaseTrigger: true,
        },
      ],
      runsSince: at(1),
      mergesSince: at(1),
    });
    await metrics().prune();
    const read = await metrics().read('p', new Date(0));
    expect(read.runs.map((r) => r.runId)).toEqual(['new']);
    expect(read.merges.map((m) => m.number)).toEqual([2]);
    expect(read.workflows.map((w) => [w.workflowId, w.releaseTrigger])).toEqual([
      ['release', true],
    ]);
    expect(read.state).toMatchObject({ defaultBranch: 'main', runsSince: at(1) });
  });

  it('counts only a complete attempt as the day’s collection', async () => {
    await metrics().attempted('p', { at: at(3), error: null, complete: false });
    expect(await metrics().state('p')).toMatchObject({ attemptedAt: at(3), collectedAt: null });
    await metrics().attempted('p', { at: at(2), error: null, complete: true });
    await metrics().attempted('p', { at: at(1), error: 'rate-limit', complete: false });
    expect(await metrics().state('p')).toMatchObject({
      attemptedAt: at(1),
      collectedAt: at(2),
      error: 'rate-limit',
    });
  });

  it('goes with its project', async () => {
    await observe([run()]);
    await sql`delete from projects where id = 'p'`.execute(ctx.db);
    expect((await metrics().read('p', new Date(0))).runs).toEqual([]);
  });
});
