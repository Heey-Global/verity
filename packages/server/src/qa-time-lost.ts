import { createHash } from 'node:crypto';
import {
  OPEN_TASK_STATUSES,
  type ProcessFailureKind,
  type QAMetricsRun,
  type SessionProcessReport,
  type TaskRecord,
} from '@verity/store';
import { FAILED_CONCLUSIONS, PULL_REQUEST_EVENTS } from './qa-metrics-source.js';
import { distribution } from './qa-statistics.js';
import { failureKind } from './session-process-report.js';

// "Where time is lost" on the QA page (decision 9af64707): a few fixed rules over
// the last seven days of stored runs and session process reports, without a
// model. Each names its evidence, an estimate of the time it costs a week, when
// it counts as solved, and a task that would solve it. QA changes nothing
// itself; the task goes through a session and a pull request the user reviews.

const DAY = 86_400_000;
/** The window every rule reads: the last seven days, so Monday is not empty. */
export const QA_TIME_LOST_WINDOW_MS = 7 * DAY;
/** At most this many suggestions show, the largest estimated savings first. */
const MAX_SUGGESTIONS = 3;

export interface QATimeLostSuggestion {
  /** The rule that found it: `first-run-lint`, `slow-workflow:<id>`, … */
  key: string;
  title: string;
  /** What the rule saw, with numbers. */
  evidence: string;
  /** When the suggestion counts as solved. */
  goal: string;
  /** Estimated time it costs over the window, in seconds. */
  savedSeconds: number;
  task: { title: string; detail: string };
}

/** "45s", "8m 24s", "1h 10m": the wording the QA page uses. */
function duration(seconds: number): string {
  const total = Math.round(Math.max(0, seconds));
  if (total < 60) return `${String(total)}s`;
  if (total < 3600) return `${String(Math.floor(total / 60))}m ${String(total % 60)}s`;
  return `${String(Math.floor(total / 3600))}h ${String(Math.floor((total % 3600) / 60))}m`;
}
const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;

const elapsed = (run: QAMetricsRun) =>
  run.startedAt && run.completedAt
    ? Math.max(0, (Date.parse(run.completedAt) - Date.parse(run.startedAt)) / 1000)
    : 0;

/** Monday 00:00 UTC of the week `time` falls in, as the task id's week. */
function weekOf(time: number): string {
  const day = new Date(time);
  day.setUTCHours(0, 0, 0, 0);
  return new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
}

/**
 * A suggestion's task id: UUID-shaped as the task routes require, and the same
 * for one user, project, rule and week, so creating it twice keeps one task.
 * Task ids are global, so the user is part of it: two members each get their own.
 */
export function qaTimeLostTaskId(
  ownerUserId: string,
  projectId: string,
  key: string,
  now: number,
): string {
  const hex = createHash('sha256')
    .update(`qa-time-lost\n${ownerUserId}\n${projectId}\n${key}\n${weekOf(now)}`)
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Where a suggestion's task stands, as the card on the QA page shows it. */
export interface QATimeLostTaskState {
  /** The task "Start fix" continues: last week's while it still counts, else this week's. */
  taskId: string;
  /** A task exists for the suggestion; kept for apps that only know "Create task". */
  taskCreated: boolean;
  /** The session the task went to, and whether it is done; a task the user
   *  ticked off by hand is done without a session. */
  fix: { sessionId: string | null; done: boolean } | null;
}

/**
 * Which of a suggestion's two weekly tasks the card follows. The evidence spans
 * seven days, so last week's task still covers it while open, and once done for
 * seven more days: a fix finished yesterday has not reached the evidence yet,
 * and offering to start it again would send a second session after the first.
 */
export function qaTimeLostTaskState(
  current: { id: string; task: TaskRecord | undefined },
  previous: TaskRecord | undefined,
  now: number,
): QATimeLostTaskState {
  const stillCounts = (task: TaskRecord) =>
    OPEN_TASK_STATUSES.includes(task.status) ||
    (task.status === 'done' &&
      task.completedAt !== null &&
      task.completedAt.getTime() >= now - QA_TIME_LOST_WINDOW_MS);
  const chosen = current.task ?? (previous && stillCounts(previous) ? previous : undefined);
  return {
    taskId: chosen?.id ?? current.id,
    // A dropped task keeps its id, so a new start reopens it, but it no longer counts as created.
    taskCreated: chosen !== undefined && chosen.status !== 'dropped',
    // A dropped task, or one never started, has no fix to follow; "Start fix" starts it.
    fix:
      chosen && chosen.status !== 'dropped' && (chosen.sessionId || chosen.status === 'done')
        ? { sessionId: chosen.sessionId, done: chosen.status === 'done' }
        : null,
  };
}

const KIND_WORDS: Record<Exclude<ProcessFailureKind, 'other'>, [string, string, string]> = {
  // title, goal noun, what to look at
  lint: [
    'Lint fails on the first run',
    'lint',
    'Find the lint and formatting rules these runs broke most often and catch them before a push, for example with a pre-push check or format on save.',
  ],
  test: [
    'Tests fail on the first run',
    'tests',
    'Find the tests that failed most often in these runs. Fix flaky ones, and make the relevant tests easy to run locally before a push.',
  ],
  build: [
    'The build fails on the first run',
    'the build',
    'Find what broke the build or type check most often in these runs and check it before a push, for example with a local type check.',
  ],
};

interface Input {
  projectId: string;
  now: number;
  attemptsKnown: boolean;
  runs: QAMetricsRun[];
  workflows: { workflowId: string; name: string }[];
  reports: SessionProcessReport[];
}

function suggestion(
  input: Input,
  found: Omit<QATimeLostSuggestion, 'task'> & { look: string; taskTitle: string },
): QATimeLostSuggestion {
  const { look, taskTitle, ...rest } = found;
  return {
    ...rest,
    task: {
      title: taskTitle,
      detail: [
        `QA found this in the last 7 days: ${found.evidence}.`,
        look,
        `${found.goal} QA checks this on its page under "Where time is lost".`,
      ].join('\n\n'),
    },
  };
}

/** PR runs whose first attempt failed, per kind of failed job. */
function firstRunFailures(input: Input, pullRequestRuns: QAMetricsRun[]): QATimeLostSuggestion[] {
  const decided = pullRequestRuns.filter(
    (run) =>
      run.status === 'completed' &&
      ['success', ...FAILED_CONCLUSIONS].includes(run.firstConclusion ?? ''),
  );
  const found: QATimeLostSuggestion[] = [];
  for (const kind of ['lint', 'test', 'build'] as const) {
    const failed = decided.filter(
      (run) =>
        FAILED_CONCLUSIONS.includes(run.firstConclusion ?? '') &&
        (run.failedJobs ?? []).some((job) => failureKind(job) === kind),
    );
    // One in ten, and at least three: below that it is noise, not a habit.
    if (failed.length < 3 || failed.length * 10 < decided.length) continue;
    const seconds = failed.reduce((sum, run) => sum + elapsed(run), 0);
    const [title, noun, look] = KIND_WORDS[kind];
    const jobs = new Map<string, number>();
    for (const run of failed)
      for (const job of run.failedJobs ?? [])
        if (failureKind(job) === kind) jobs.set(job, (jobs.get(job) ?? 0) + 1);
    const top = [...jobs]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 3)
      .map(([job, n]) => `${job} (${String(n)})`)
      .join(', ');
    found.push(
      suggestion(input, {
        key: `first-run-${kind}`,
        title,
        evidence: `${String(failed.length)} of ${plural(decided.length, 'PR run', 'PR runs')} · ${duration(seconds)} of CI`,
        goal: `Solved when fewer than 1 in 10 PR runs fail on ${noun}.`,
        savedSeconds: seconds,
        look: `${look} Jobs that failed most: ${top}.`,
        taskTitle: `Fewer first-run ${kind} failures in pull request CI`,
      }),
    );
  }
  return found;
}

/** The workflow a PR revision waits for longest, when it is most of the wait. */
function slowWorkflow(input: Input, pullRequestRuns: QAMetricsRun[]): QATimeLostSuggestion[] {
  const timed = pullRequestRuns.filter(
    (run) =>
      run.status === 'completed' &&
      run.event !== 'pull_request_target' &&
      !['cancelled', 'skipped'].includes(run.conclusion ?? '') &&
      run.startedAt &&
      run.completedAt,
  );
  // A rerun reports only its latest attempt's times, not what the revision
  // waited: such revisions are left out, as CI duration leaves them out.
  const rerun = new Set(pullRequestRuns.filter((run) => run.attempt > 1).map((run) => run.sha));
  const revisions = new Map<string, QAMetricsRun[]>();
  for (const run of timed.filter((r) => !rerun.has(r.sha)))
    revisions.set(run.sha, [...(revisions.get(run.sha) ?? []), run]);
  const waits = [...revisions.values()].map(
    (runs) =>
      (Math.max(...runs.map((run) => Date.parse(run.completedAt!))) -
        Math.min(...runs.map((run) => Date.parse(run.startedAt!)))) /
      1000,
  );
  const wait = distribution(waits).medianSeconds;
  // Under five minutes, or on a handful of revisions, there is little to win.
  if (wait === null || wait < 300 || waits.length < 5) return [];
  const byWorkflow = new Map<string, number[]>();
  for (const run of [...revisions.values()].flat())
    byWorkflow.set(run.workflowId, [...(byWorkflow.get(run.workflowId) ?? []), elapsed(run)]);
  const [top] = [...byWorkflow]
    .map(([workflowId, values]) => ({
      workflowId,
      median: distribution(values).medianSeconds ?? 0,
    }))
    .sort((a, b) => b.median - a.median || a.workflowId.localeCompare(b.workflowId));
  if (!top || top.median < wait / 2) return [];
  const { workflowId, median: slowest } = top;
  // A fifth less, to the minute below: a goal a change can reach.
  const target = Math.max(60, Math.floor((wait * 0.8) / 60) * 60);
  const name = input.workflows.find((w) => w.workflowId === workflowId)?.name ?? workflowId;
  return [
    suggestion(input, {
      key: `slow-workflow:${workflowId}`,
      title: `${name} takes longest`,
      evidence: `${duration(slowest)} of the ${duration(wait)} a PR revision waits, over ${plural(waits.length, 'revision', 'revisions')}`,
      goal: `Solved when a PR revision waits less than ${duration(target)} for its checks.`,
      savedSeconds: waits.length * (wait - target),
      look: `Look at where the "${name}" workflow spends its time: split it into parallel jobs, cache dependencies and build output, and skip work a change does not touch.`,
      taskTitle: `Speed up the "${name}" workflow`,
    }),
  ];
}

/** Runs that needed another attempt: on forges that keep attempts only. */
function reruns(input: Input, windowRuns: QAMetricsRun[]): QATimeLostSuggestion[] {
  if (!input.attemptsKnown) return [];
  const again = windowRuns.filter((run) => run.status === 'completed' && run.attempt > 1);
  if (again.length < 3) return [];
  const seconds = again.reduce((sum, run) => sum + elapsed(run) * (run.attempt - 1), 0);
  return [
    suggestion(input, {
      key: 'reruns',
      title: 'Runs need another attempt',
      evidence: `${plural(again.length, 'run', 'runs')} ran again · about ${duration(seconds)} of CI`,
      goal: 'Solved when fewer than 3 runs a week need another attempt.',
      savedSeconds: seconds,
      look: 'Find the jobs that pass only on a second attempt and make them deterministic: wait for services instead of sleeping, pin versions, and isolate shared state.',
      taskTitle: 'Make CI runs pass on their first attempt',
    }),
  ];
}

/** Sessions whose pull request needed several revisions after it opened. */
function rework(input: Input): QATimeLostSuggestion[] {
  const known = input.reports.filter(
    (report) => report.ciAsOf !== null && report.prNumber !== null,
  );
  const many = known.filter((report) => report.reworkRounds >= 2);
  // At least two sessions, and one in four: a pattern rather than one hard change.
  if (many.length < 2 || many.length * 4 < known.length) return [];
  // The waits beyond a revision and its one fix.
  const seconds = many.reduce(
    (sum, report) =>
      sum + ((report.ciWaitSeconds ?? 0) * (report.reworkRounds - 1)) / (report.reworkRounds + 1),
    0,
  );
  return [
    suggestion(input, {
      key: 'rework',
      title: 'Pull requests need several rounds',
      evidence: `${String(many.length)} of ${plural(known.length, 'session', 'sessions')} pushed 3 or more revisions to their pull request · ${duration(seconds)} of CI waiting`,
      goal: 'Solved when fewer than 1 in 4 sessions push more than 2 revisions to their pull request.',
      savedSeconds: seconds,
      look: 'Compare what the extra revisions fixed. If the same checks fail after a pull request opens, run them in the session before pushing, or add them to the project instructions.',
      taskTitle: 'Fewer revisions after a pull request opens',
    }),
  ];
}

/**
 * Where CI time went over the last seven days, largest estimate first; `null`
 * while the window holds no pull request run to judge.
 */
export function computeQATimeLost(input: Input): QATimeLostSuggestion[] | null {
  const from = input.now - QA_TIME_LOST_WINDOW_MS;
  const inWindow = (time: string | null) => time !== null && Date.parse(time) >= from;
  const windowRuns = input.runs.filter((run) => inWindow(run.completedAt ?? run.createdAt));
  const pullRequestRuns = windowRuns.filter((run) => PULL_REQUEST_EVENTS.includes(run.event));
  if (!pullRequestRuns.length) return null;
  const reports = { ...input, reports: input.reports.filter((r) => inWindow(r.endedAt)) };
  return [
    ...firstRunFailures(input, pullRequestRuns),
    ...slowWorkflow(input, pullRequestRuns),
    ...reruns(input, windowRuns),
    ...rework(reports),
  ]
    .filter((found) => found.savedSeconds >= 60)
    .sort((a, b) => b.savedSeconds - a.savedSeconds || a.key.localeCompare(b.key))
    .slice(0, MAX_SUGGESTIONS);
}
