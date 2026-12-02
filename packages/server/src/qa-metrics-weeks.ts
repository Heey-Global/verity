import type { EventStore, QAMetricsMerge, QAMetricsRun, QAMetricsWorkflow } from '@verity/store';
import { FAILED_CONCLUSIONS, PULL_REQUEST_EVENTS } from './qa-metrics-source.js';
import {
  computeQATimeLost,
  QA_TIME_LOST_WINDOW_MS,
  type QATimeLostSuggestion,
} from './qa-time-lost.js';
import { distribution } from './qa-statistics.js';

/** How many weeks QA shows, the current one last. */
export const QA_METRIC_WEEKS = 8;
/** Below this many observations in a week, a comparison would be noise. */
const MIN_COMPARABLE = 3;
const WEEK = 7 * 86_400_000;
/** A first attempt that ran to an end; cancelled and skipped runs never count. */
const DECIDED = ['success', 'stale', ...FAILED_CONCLUSIONS];
const RELEASE_NAME = /release|publish|docker|image/iu;

interface QAMetricWeek {
  /** Monday 00:00 UTC. */
  start: string;
  /** Seconds for durations, a share between 0 and 1 for the first-try rate. */
  value: number | null;
  /** How many runs, revisions or releases the value is based on. */
  count: number;
}

export interface QAMetric {
  weeks: QAMetricWeek[];
  /**
   * `first-week`: nothing to compare with yet; `too-few`: this or last week has
   * fewer than three observations; `unavailable`: no release workflow found.
   */
  comparison: 'ok' | 'first-week' | 'too-few' | 'unavailable';
}

export interface QAMetricWeeks {
  /** False on Forgejo: its first-try rate counts the result QA first saw. */
  attemptsKnown: boolean;
  releaseWorkflows: { workflowId: string; name: string; detectedBy: 'trigger' | 'name' }[];
  ciDuration: QAMetric;
  greenFirstTry: QAMetric & {
    /** This week's pull request runs per workflow. */
    byWorkflow: { workflowId: string; name: string; success: number; eligible: number }[];
  };
  releaseDuration: QAMetric;
  mergeToRelease: QAMetric;
}

/**
 * Release workflows without a setting (decision 6da661f4): those a tag push or
 * a release event starts; when none is, those named like a release.
 */
export function releaseWorkflows(
  workflows: QAMetricsWorkflow[],
): QAMetricWeeks['releaseWorkflows'] {
  const byTrigger = workflows.filter((workflow) => workflow.releaseTrigger);
  if (byTrigger.length)
    return byTrigger.map(({ workflowId, name }) => ({ workflowId, name, detectedBy: 'trigger' }));
  return workflows
    .filter((workflow) =>
      RELEASE_NAME.test(`${workflow.name} ${workflow.path.split('/').at(-1) ?? ''}`),
    )
    .map(({ workflowId, name }) => ({ workflowId, name, detectedBy: 'name' }));
}

/** Monday 00:00 UTC of the week `time` falls in. */
function weekStart(time: number): number {
  const day = new Date(time);
  day.setUTCHours(0, 0, 0, 0);
  return day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000;
}

const elapsed = (from: string | null, to: string | null) =>
  from && to && Date.parse(to) >= Date.parse(from)
    ? (Date.parse(to) - Date.parse(from)) / 1000
    : null;

/**
 * QA's four weekly numbers from the stored observations. Every value is counted
 * in the week it finished; weeks run Monday to Sunday in UTC.
 */
export function computeQAMetricWeeks(input: {
  now: number;
  attemptsKnown: boolean;
  runs: QAMetricsRun[];
  merges: QAMetricsMerge[];
  workflows: QAMetricsWorkflow[];
}): QAMetricWeeks {
  const first = weekStart(input.now) - (QA_METRIC_WEEKS - 1) * WEEK;
  const indexOf = (time: string | null) => {
    if (!time) return -1;
    const index = Math.floor((Date.parse(time) - first) / WEEK);
    return index >= 0 && index < QA_METRIC_WEEKS ? index : -1;
  };
  const buckets = () => Array.from({ length: QA_METRIC_WEEKS }, () => [] as number[]);
  const metric = (values: number[][], value: (week: number[]) => number | null): QAMetric => {
    const weeks = values.map((week, i) => ({
      start: new Date(first + i * WEEK).toISOString(),
      value: week.length ? value(week) : null,
      count: week.length,
    }));
    const current = weeks.at(-1)!.count;
    const previous = weeks.at(-2)!.count;
    return {
      weeks,
      comparison: weeks.slice(0, -1).every((week) => !week.count)
        ? 'first-week'
        : current < MIN_COMPARABLE || previous < MIN_COMPARABLE
          ? 'too-few'
          : 'ok',
    };
  };
  const median = (week: number[]) => distribution(week).medianSeconds;
  const share = (week: number[]) => week.reduce((sum, value) => sum + value, 0) / week.length;

  const releases = releaseWorkflows(input.workflows);
  const releaseIds = new Set(releases.map((workflow) => workflow.workflowId));
  const pullRequestRuns = input.runs.filter((run) => PULL_REQUEST_EVENTS.includes(run.event));

  // What a pull request waits for: from its revision's first run start to its last run end.
  const revisions = new Map<string, QAMetricsRun[]>();
  // `pull_request_target` runs report the base branch's commit, not the revision's.
  for (const run of pullRequestRuns.filter((r) => r.event !== 'pull_request_target'))
    revisions.set(run.sha, [...(revisions.get(run.sha) ?? []), run]);
  const ciDuration = buckets();
  for (const runs of revisions.values()) {
    // A rerun reports only its latest attempt's times, not what the revision waited.
    if (runs.some((run) => run.status !== 'completed' || run.attempt > 1)) continue;
    const ran = runs.filter(
      (run) =>
        !['cancelled', 'skipped'].includes(run.conclusion ?? '') &&
        run.startedAt &&
        run.completedAt,
    );
    if (!ran.length) continue;
    const start = Math.min(...ran.map((run) => Date.parse(run.startedAt!)));
    const end = Math.max(...ran.map((run) => Date.parse(run.completedAt!)));
    const index = indexOf(new Date(end).toISOString());
    if (index >= 0 && end >= start) ciDuration[index]!.push((end - start) / 1000);
  }

  const greenFirstTry = buckets();
  const byWorkflow = new Map<string, { success: number; eligible: number }>();
  for (const run of pullRequestRuns) {
    if (run.status !== 'completed' || !DECIDED.includes(run.firstConclusion ?? '')) continue;
    const index = indexOf(run.completedAt ?? run.createdAt);
    if (index < 0) continue;
    const success = run.firstConclusion === 'success' ? 1 : 0;
    greenFirstTry[index]!.push(success);
    if (index === QA_METRIC_WEEKS - 1) {
      const counts = byWorkflow.get(run.workflowId) ?? { success: 0, eligible: 0 };
      byWorkflow.set(run.workflowId, {
        success: counts.success + success,
        eligible: counts.eligible + 1,
      });
    }
  }

  const released = input.runs
    .filter(
      (run) =>
        releaseIds.has(run.workflowId) &&
        !PULL_REQUEST_EVENTS.includes(run.event) &&
        run.status === 'completed' &&
        run.conclusion === 'success' &&
        run.startedAt &&
        run.completedAt,
    )
    .sort((a, b) => Date.parse(a.startedAt!) - Date.parse(b.startedAt!));
  const releaseDuration = buckets();
  for (const run of released) {
    const index = indexOf(run.completedAt);
    const seconds = elapsed(run.startedAt, run.completedAt);
    if (index >= 0 && seconds !== null) releaseDuration[index]!.push(seconds);
  }
  // A merge is released by the first successful release run that starts after it.
  const mergeToRelease = buckets();
  for (const merge of input.merges) {
    const release = released.find(
      (run) => Date.parse(run.startedAt!) >= Date.parse(merge.mergedAt),
    );
    const index = indexOf(release?.completedAt ?? null);
    const seconds = elapsed(merge.mergedAt, release?.completedAt ?? null);
    if (index >= 0 && seconds !== null) mergeToRelease[index]!.push(seconds);
  }

  const names = new Map(input.workflows.map((workflow) => [workflow.workflowId, workflow.name]));
  const releaseMetric = (values: number[][]): QAMetric =>
    releases.length
      ? metric(values, median)
      : { ...metric(values, median), comparison: 'unavailable' };
  return {
    attemptsKnown: input.attemptsKnown,
    releaseWorkflows: releases,
    ciDuration: metric(ciDuration, median),
    greenFirstTry: {
      ...metric(greenFirstTry, share),
      byWorkflow: [...byWorkflow]
        .map(([workflowId, counts]) => ({
          workflowId,
          name: names.get(workflowId) ?? workflowId,
          ...counts,
        }))
        .sort((a, b) => b.eligible - a.eligible || a.name.localeCompare(b.name)),
    },
    releaseDuration: releaseMetric(releaseDuration),
    mergeToRelease: releaseMetric(mergeToRelease),
  };
}

/** What the QA page shows: the four numbers, or null before a first collection. */
export interface ProjectQAMetrics {
  collectedAt: string | null;
  /** The latest collection could not list every run or merge. */
  limited: boolean;
  metrics: QAMetricWeeks | null;
  /** Where time was lost over the last seven days; null with no PR run to judge. */
  timeLost: QATimeLostSuggestion[] | null;
}

/** A project's weekly numbers from what its collections stored. */
export async function projectQAMetrics(
  store: Pick<EventStore, 'qaMetrics' | 'processReports'>,
  projectId: string,
  now = Date.now(),
): Promise<ProjectQAMetrics> {
  // One week more than shown: a run or merge from before the first week can
  // still finish, or be released, inside it.
  const since = new Date(weekStart(now) - QA_METRIC_WEEKS * WEEK);
  const { state, runs, merges, workflows } = await store.qaMetrics.read(projectId, since);
  const collectedAt = state?.collectedAt ?? null;
  const attemptsKnown = state?.attemptsKnown ?? true;
  return {
    collectedAt,
    limited: state?.error?.startsWith('limited:') ?? false,
    metrics: collectedAt
      ? computeQAMetricWeeks({
          now,
          attemptsKnown,
          runs,
          merges,
          workflows,
        })
      : null,
    timeLost: collectedAt
      ? computeQATimeLost({
          projectId,
          now,
          attemptsKnown,
          runs,
          workflows,
          reports: await store.processReports.list(
            projectId,
            new Date(now - QA_TIME_LOST_WINDOW_MS),
          ),
        })
      : null,
  };
}
