import type { QAMetricsRun, SessionProcessReport, TaskRecord } from '@verity/store';
import { describe, expect, it } from 'vitest';
import { computeQATimeLost, qaTimeLostTaskId, qaTimeLostTaskState } from './qa-time-lost.js';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
let next = 0;
/** A finished PR run of `seconds`, one revision of its own unless `sha` says otherwise. */
function run(over: Partial<QAMetricsRun> & { seconds?: number; minutesAgo?: number } = {}) {
  const { seconds = 120, minutesAgo = 60, ...rest } = over;
  next += 1;
  return {
    runId: String(next),
    workflowId: 'ci',
    event: 'pull_request',
    branch: 'feat',
    sha: `sha${String(next)}`,
    pullRequests: [7],
    attempt: 1,
    status: 'completed',
    conclusion: 'success',
    firstConclusion: 'success',
    createdAt: ago(minutesAgo),
    startedAt: ago(minutesAgo),
    completedAt: new Date(Date.parse(ago(minutesAgo)) + seconds * 1000).toISOString(),
    failedJobs: null,
    ...rest,
  } satisfies QAMetricsRun;
}
const failed = (jobs: string[], over: Partial<QAMetricsRun> & { seconds?: number } = {}) =>
  run({ conclusion: 'failure', firstConclusion: 'failure', failedJobs: jobs, ...over });
function report(over: Partial<SessionProcessReport>): SessionProcessReport {
  return {
    sessionId: 's',
    projectId: 'p',
    outcome: 'merged',
    prNumber: 1,
    sessionStartedAt: ago(600),
    prOpenedAt: ago(500),
    endedAt: ago(60),
    turns: 3,
    idleSeconds: 0,
    ciAsOf: ago(30),
    ciRuns: 3,
    ciFailures: 1,
    failureKinds: { lint: 0, test: 0, build: 0, other: 0 },
    reworkRounds: 0,
    ciWaitSeconds: 600,
    ...over,
  };
}
const workflows = [
  { workflowId: 'ci', name: 'PR checks' },
  { workflowId: 'mobile', name: 'Mobile checks' },
];
const compute = (
  runs: QAMetricsRun[],
  over: { reports?: SessionProcessReport[]; attemptsKnown?: boolean } = {},
) =>
  computeQATimeLost({
    projectId: 'p',
    now: NOW,
    attemptsKnown: over.attemptsKnown ?? true,
    runs,
    workflows,
    reports: over.reports ?? [],
  });

describe('where time is lost', () => {
  it('judges nothing without a pull request run in the last seven days', () => {
    expect(compute([run({ minutesAgo: 8 * 24 * 60 })])).toBeNull();
    expect(compute([run({ event: 'push' })])).toBeNull();
    expect(compute([run()])).toEqual([]);
  });

  it('names a failure kind that breaks one in ten first runs, with its jobs and goal', () => {
    const runs = [
      ...Array.from({ length: 7 }, () => run()),
      failed(['Lint', 'Unit tests'], { seconds: 600 }),
      failed(['Lint'], { seconds: 600 }),
      failed(['Prettier'], { seconds: 600 }),
    ];
    const [lint, ...rest] = compute(runs)!;
    expect(
      compute([run(), ...Array.from({ length: 3 }, () => failed(['Lint'], { seconds: 2399 }))])![0]!
        .evidence,
    ).toBe('3 of 4 PR runs · 1h 59m of CI');
    expect(lint).toMatchObject({
      key: 'first-run-lint',
      title: 'Lint fails on the first run',
      evidence: '3 of 10 PR runs · 30m 0s of CI',
      goal: 'Solved when fewer than 1 in 10 PR runs fail on lint.',
      savedSeconds: 1800,
    });
    expect(lint!.task.title).toBe('Fewer first-run lint failures in pull request CI');
    expect(lint!.task.detail).toContain('Jobs that failed most: Lint (2), Prettier (1).');
    expect(lint!.task.detail).toContain(lint!.goal);
    // One test failure is no habit.
    expect(rest.map((found) => found.key)).not.toContain('first-run-test');
  });

  it('leaves a failure kind below one in ten runs alone', () => {
    const runs = [
      ...Array.from({ length: 30 }, () => run()),
      ...Array.from({ length: 3 }, () => failed(['Lint'])),
    ];
    expect(compute(runs)!.map((found) => found.key)).toEqual([]);
  });

  it('names the workflow that is most of a slow wait, with a goal a fifth lower', () => {
    const runs = Array.from({ length: 6 }, (_, i) => [
      run({ sha: `rev${String(i)}`, workflowId: 'ci', seconds: 240 }),
      run({ sha: `rev${String(i)}`, workflowId: 'mobile', seconds: 504 }),
    ]).flat();
    const [slow] = compute(runs)!;
    expect(slow).toMatchObject({
      key: 'slow-workflow:mobile',
      title: 'Mobile checks takes longest',
      evidence: '8m 24s of the 8m 24s a PR revision waits, over 6 revisions',
      goal: 'Solved when a PR revision waits less than 6m 0s for its checks.',
      savedSeconds: 6 * (504 - 360),
    });
    // A quick CI has nothing to win.
    expect(compute(runs.map((r) => ({ ...r, completedAt: r.startedAt })))).toEqual([]);
  });

  it('leaves a revision with a rerun out of the wait, as CI duration does', () => {
    const runs = Array.from({ length: 6 }, (_, i) =>
      run({ sha: `rev${String(i)}`, workflowId: 'mobile', seconds: 504 }),
    );
    expect(compute(runs)!.map((found) => found.key)).toEqual(['slow-workflow:mobile']);
    // Four revisions left after two reruns: too few to judge.
    runs[0] = { ...runs[0]!, attempt: 2 };
    runs[1] = { ...runs[1]!, attempt: 2 };
    expect(compute(runs, { attemptsKnown: false })).toEqual([]);
  });

  it('counts runs that needed another attempt, only where the forge keeps attempts', () => {
    const runs = [run(), ...Array.from({ length: 3 }, () => run({ attempt: 2, seconds: 300 }))];
    expect(compute(runs)).toEqual([
      expect.objectContaining({
        key: 'reruns',
        evidence: '3 runs ran again · about 15m 0s of CI',
        savedSeconds: 900,
      }),
    ]);
    expect(compute(runs, { attemptsKnown: false })).toEqual([]);
  });

  it('reads the sessions’ process reports for pull requests that needed several rounds', () => {
    const reports = [
      report({ sessionId: 'a', reworkRounds: 3, ciWaitSeconds: 1200 }),
      report({ sessionId: 'b', reworkRounds: 2, ciWaitSeconds: 900 }),
      report({ sessionId: 'c', reworkRounds: 0 }),
      // Unknown CI and an end outside the window do not count.
      report({ sessionId: 'd', reworkRounds: 5, ciAsOf: null }),
      report({ sessionId: 'e', reworkRounds: 5, endedAt: ago(8 * 24 * 60) }),
    ];
    expect(compute([run()], { reports })).toEqual([
      expect.objectContaining({
        key: 'rework',
        evidence:
          '2 of 3 sessions pushed 3 or more revisions to their pull request · 15m 0s of CI waiting',
        savedSeconds: (1200 * 2) / 4 + (900 * 1) / 3,
      }),
    ]);
  });

  it('shows the three largest savings first', () => {
    const runs = [
      ...Array.from({ length: 3 }, () => run()),
      ...Array.from({ length: 3 }, () => failed(['Lint'], { seconds: 60 })),
      ...Array.from({ length: 3 }, () => failed(['Unit tests'], { seconds: 600 })),
      ...Array.from({ length: 3 }, () => failed(['Build image'], { seconds: 300 })),
      ...Array.from({ length: 3 }, () => run({ attempt: 2, seconds: 1200 })),
    ];
    expect(compute(runs)!.map((found) => found.key)).toEqual([
      'reruns',
      'first-run-test',
      'first-run-build',
    ]);
  });
});

describe('suggestion task ids', () => {
  it('stay the same through a week for one user, and differ for anything else', () => {
    const id = qaTimeLostTaskId('alice', 'p', 'rework', NOW);
    // The task routes take UUID-shaped ids only.
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/u);
    expect(qaTimeLostTaskId('alice', 'p', 'rework', NOW + 2 * 86_400_000)).toBe(id);
    expect(qaTimeLostTaskId('alice', 'p', 'rework', NOW + 7 * 86_400_000)).not.toBe(id);
    // Task ids are global: a second member must not reach the first one's task.
    expect(qaTimeLostTaskId('bob', 'p', 'rework', NOW)).not.toBe(id);
    expect(qaTimeLostTaskId('alice', 'q', 'rework', NOW)).not.toBe(id);
    expect(qaTimeLostTaskId('alice', 'p', 'reruns', NOW)).not.toBe(id);
  });
});

describe('a suggestion’s task', () => {
  const DAY = 86_400_000;
  const task = (over: Partial<TaskRecord> = {}): TaskRecord => ({
    id: 'last-week',
    ownerUserId: 'u',
    projectId: 'p',
    sessionId: null,
    sourceSessionId: null,
    origin: 'user',
    title: 'Make CI runs pass on their first attempt',
    detail: null,
    attachments: [],
    status: 'open',
    result: null,
    sort: 0,
    revision: 1,
    createdAt: new Date(NOW - 8 * DAY),
    updatedAt: new Date(NOW - 8 * DAY),
    completedAt: null,
    ...over,
  });
  const none = { id: 'this-week', task: undefined };

  it('offers a fresh start without a task, and follows the session a task went to', () => {
    expect(qaTimeLostTaskState(none, undefined, NOW)).toEqual({
      taskId: 'this-week',
      taskCreated: false,
      fix: null,
    });
    expect(qaTimeLostTaskState(none, task({ sessionId: 's', status: 'in_progress' }), NOW)).toEqual(
      { taskId: 'last-week', taskCreated: true, fix: { sessionId: 's', done: false } },
    );
    // This week's task wins over last week's.
    expect(
      qaTimeLostTaskState(
        { id: 'this-week', task: task({ id: 'this-week' }) },
        task({ sessionId: 's' }),
        NOW,
      ),
    ).toEqual({ taskId: 'this-week', taskCreated: true, fix: null });
  });

  it('keeps a finished fix for one window, since the evidence still holds the runs before it', () => {
    const done = (daysAgo: number) =>
      task({ sessionId: 's', status: 'done', completedAt: new Date(NOW - daysAgo * DAY) });
    expect(qaTimeLostTaskState(none, done(2), NOW).fix).toEqual({ sessionId: 's', done: true });
    // Ticked off by hand counts the same: the start is not offered again at once.
    expect(qaTimeLostTaskState(none, { ...done(2), sessionId: null }, NOW).fix).toEqual({
      sessionId: null,
      done: true,
    });
    // A week later the runs are its own: the rule still firing means it did not hold.
    expect(qaTimeLostTaskState(none, done(8), NOW)).toEqual({
      taskId: 'this-week',
      taskCreated: false,
      fix: null,
    });
  });

  it('counts a dropped task as neither created nor fixed, in either week', () => {
    const dropped = task({ id: 'this-week', sessionId: 's', status: 'dropped' });
    // Its id stays, so "Start fix" reopens this task instead of creating another.
    expect(qaTimeLostTaskState({ id: 'this-week', task: dropped }, undefined, NOW)).toEqual({
      taskId: 'this-week',
      taskCreated: false,
      fix: null,
    });
    expect(qaTimeLostTaskState(none, { ...dropped, id: 'last-week' }, NOW).taskCreated).toBe(false);
  });
});
