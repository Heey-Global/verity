import type { QAMetricsRun, QAMetricsWorkflow } from '@verity/store';
import { describe, expect, it } from 'vitest';
import { scanWorkflow } from './qa-metrics-source.js';
import { computeQAMetricWeeks, QA_METRIC_WEEKS, releaseWorkflows } from './qa-metrics-weeks.js';

describe('workflow trigger scan', () => {
  it.each([
    ['on: release', true],
    ['on: [push, release]', true],
    ["'on': { push: { tags: ['v*'] } }", true],
    ['on:\n  release:\n    types: [published]', true],
    ['on:\n  - push\n  - release', true],
    ['on:\n  push:\n    tags:\n      - "v*"\n  workflow_dispatch:', true],
    // Only a push filtered by tags is a release; ignoring tags or branches is not.
    ['on:\n  push:\n    tags-ignore: ["*"]\n    branches: [main]', false],
    ['on:\n  pull_request:\n    tags: x\n  push:\n    branches: [main]', false],
    ['on: [push, pull_request]  # release notes later', false],
    ['on: { push: { branches: [release/*] } }', false],
    ["on: [push, 'release']", true],
    ['jobs:\n  release:\n    runs-on: ubuntu-latest', false],
  ])('%j → release trigger %s', (text, expected) => {
    expect(scanWorkflow(`name: Example\n${text}\n`).releaseTrigger).toBe(expected);
  });

  it('reads the top-level name, not a job name', () => {
    expect(scanWorkflow('jobs:\n  a:\n    name: Job\nname: "Publish images"\n').name).toBe(
      'Publish images',
    );
    expect(scanWorkflow('on: push\n').name).toBeNull();
  });
});

const workflow = (overrides: Partial<QAMetricsWorkflow>): QAMetricsWorkflow => ({
  workflowId: 'ci',
  name: 'CI',
  path: '.github/workflows/ci.yml',
  releaseTrigger: false,
  ...overrides,
});

describe('release workflow detection', () => {
  it('prefers what starts a workflow over its name', () => {
    const workflows = [
      workflow({
        workflowId: 'docker',
        name: 'Docker images',
        path: '.github/workflows/docker.yml',
      }),
      workflow({
        workflowId: 'ship',
        name: 'Ship',
        path: '.github/workflows/ship.yml',
        releaseTrigger: true,
      }),
    ];
    expect(releaseWorkflows(workflows)).toEqual([
      { workflowId: 'ship', name: 'Ship', detectedBy: 'trigger' },
    ]);
  });

  it('falls back to release-like names and counts every match', () => {
    const workflows = [
      workflow({}),
      workflow({ workflowId: 'a', name: 'Release mobile', path: '.github/workflows/mobile.yml' }),
      workflow({ workflowId: 'b', name: 'Build', path: '.github/workflows/publish-image.yml' }),
      workflow({ workflowId: 'c', name: 'Deploy', path: '.github/workflows/deploy.yml' }),
    ];
    expect(releaseWorkflows(workflows).map((w) => [w.workflowId, w.detectedBy])).toEqual([
      ['a', 'name'],
      ['b', 'name'],
    ]);
  });
});

// Wednesday; the current week starts Monday 2026-11-30.
const now = Date.parse('2026-12-02T12:00:00Z');
const day = (offset: number, time = '10:00:00') =>
  new Date(Date.parse(`2026-11-30T${time}Z`) + offset * 86_400_000).toISOString();
const plus = (iso: string, minutes: number) =>
  new Date(Date.parse(iso) + minutes * 60_000).toISOString();

let ids = 0;
function run(overrides: Partial<QAMetricsRun>): QAMetricsRun {
  const createdAt = overrides.createdAt ?? day(0);
  return {
    runId: String(++ids),
    workflowId: 'ci',
    event: 'pull_request',
    branch: 'feature',
    sha: `sha-${ids}`,
    pullRequests: [1],
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    firstConclusion: 'success',
    createdAt,
    startedAt: createdAt,
    completedAt: plus(createdAt, 10),
    failedJobs: [],
    ...overrides,
  };
}

const compute = (
  runs: QAMetricsRun[],
  extra: Partial<Parameters<typeof computeQAMetricWeeks>[0]> = {},
) =>
  computeQAMetricWeeks({
    now,
    attemptsKnown: true,
    runs,
    merges: [],
    workflows: [workflow({})],
    ...extra,
  });

describe('QA metric weeks', () => {
  it('measures a revision from its first run start to its last run end across workflows', () => {
    const start = day(0);
    const weeks = compute([
      run({ sha: 'r1', workflowId: 'ci', startedAt: start, completedAt: plus(start, 8) }),
      run({
        sha: 'r1',
        workflowId: 'mobile',
        startedAt: plus(start, 2),
        completedAt: plus(start, 20),
      }),
      // A cancelled run (superseded by a push) neither starts nor ends the wait.
      run({
        sha: 'r1',
        workflowId: 'docs',
        conclusion: 'cancelled',
        startedAt: plus(start, -30),
        completedAt: plus(start, 60),
      }),
      // pull_request_target runs carry the base branch's commit.
      run({
        sha: 'r1',
        event: 'pull_request_target',
        startedAt: plus(start, -90),
        completedAt: plus(start, 90),
      }),
      // A rerun's times are its latest attempt's: the revision's wait is unknown.
      run({ sha: 'r3', attempt: 2 }),
      // A revision still running is not measured yet.
      run({ sha: 'r2', status: 'pending', completedAt: null, conclusion: null }),
      run({ sha: 'r2' }),
    ]);
    expect(weeks.ciDuration.weeks).toHaveLength(QA_METRIC_WEEKS);
    expect(weeks.ciDuration.weeks.at(-1)).toEqual({
      start: '2026-11-30T00:00:00.000Z',
      value: 20 * 60,
      count: 1,
    });
    expect(weeks.ciDuration.weeks[0]!.start).toBe('2026-10-12T00:00:00.000Z');
    expect(weeks.ciDuration.comparison).toBe('first-week');
  });

  it('counts first attempts of pull request runs, per workflow, without cancelled ones', () => {
    const weeks = compute(
      [
        run({ workflowId: 'ci' }),
        run({ workflowId: 'ci', attempt: 2, conclusion: 'success', firstConclusion: 'failure' }),
        run({ workflowId: 'mobile', firstConclusion: 'timed_out', conclusion: 'timed_out' }),
        run({ workflowId: 'ci', firstConclusion: 'cancelled', conclusion: 'cancelled' }),
        // Not yet known: a rerun whose first attempt has not been read.
        run({ workflowId: 'ci', attempt: 2, firstConclusion: null }),
        // Runs on main are not what a pull request waits for.
        run({ event: 'push', branch: 'main', firstConclusion: 'failure' }),
      ],
      { workflows: [workflow({}), workflow({ workflowId: 'mobile', name: 'Mobile checks' })] },
    );
    expect(weeks.greenFirstTry.weeks.at(-1)).toMatchObject({ value: 1 / 3, count: 3 });
    expect(weeks.greenFirstTry.byWorkflow).toEqual([
      { workflowId: 'ci', name: 'CI', success: 1, eligible: 2 },
      { workflowId: 'mobile', name: 'Mobile checks', success: 0, eligible: 1 },
    ]);
  });

  it('compares only weeks with at least three observations', () => {
    const lastWeek = [-7, -6, -5].map((offset) => run({ createdAt: day(offset) }));
    expect(compute([...lastWeek, run({}), run({}), run({})]).greenFirstTry.comparison).toBe('ok');
    expect(compute([...lastWeek, run({}), run({})]).greenFirstTry.comparison).toBe('too-few');
    expect(compute([run({ createdAt: day(-21) }), run({})]).greenFirstTry.comparison).toBe(
      'too-few',
    );
  });

  it('times releases and the wait from merge to the first release after it', () => {
    const workflows = [
      workflow({}),
      workflow({
        workflowId: 'release',
        name: 'Release',
        path: '.github/workflows/release.yml',
        releaseTrigger: true,
      }),
    ];
    const release = (startedAt: string, minutes: number, conclusion = 'success') =>
      run({
        workflowId: 'release',
        event: 'push',
        branch: 'v1',
        createdAt: startedAt,
        startedAt,
        completedAt: plus(startedAt, minutes),
        conclusion,
        firstConclusion: conclusion,
      });
    const weeks = compute(
      [
        release(day(0, '09:00:00'), 5, 'failure'),
        release(day(0, '12:00:00'), 30),
        release(day(1, '12:00:00'), 10),
      ],
      {
        workflows,
        merges: [
          { number: 1, mergedAt: day(0, '08:00:00'), sha: null },
          { number: 2, mergedAt: day(0, '11:00:00'), sha: null },
          // Merged after the last release: not released yet.
          { number: 3, mergedAt: day(1, '13:00:00'), sha: null },
        ],
      },
    );
    expect(weeks.releaseWorkflows).toEqual([
      { workflowId: 'release', name: 'Release', detectedBy: 'trigger' },
    ]);
    expect(weeks.releaseDuration.weeks.at(-1)).toMatchObject({ value: 20 * 60, count: 2 });
    // Merges 1 and 2 both ship with the 12:00 release, which ends 12:30.
    expect(weeks.mergeToRelease.weeks.at(-1)).toMatchObject({ value: 3 * 3600, count: 2 });
  });

  it('marks the release numbers unavailable when no workflow is a release', () => {
    const weeks = compute([run({})]);
    expect(weeks.releaseWorkflows).toEqual([]);
    expect(weeks.releaseDuration.comparison).toBe('unavailable');
    expect(weeks.mergeToRelease.weeks.every((week) => week.value === null)).toBe(true);
  });
});
