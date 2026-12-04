import type { QAMetric, QAMetrics } from '../project-qa-api.js';

// The QA page's "This week" section and a number's own page, worded from the
// server's weekly numbers (docs/ci-supervision.md § Weekly development metrics).

export const QA_METRIC_KEYS = [
  'ciDuration',
  'greenFirstTry',
  'releaseDuration',
  'mergeToRelease',
] as const;
export type QAMetricKey = (typeof QA_METRIC_KEYS)[number];

export interface QAMetricTileView {
  key: QAMetricKey;
  label: string;
  /** This week's value, or "–" when nothing was measured. */
  value: string;
  /** What the value stands on: "Median of 48 PR revisions". */
  basis: string;
  /** The change against last week in words, or why there is none. */
  change?: string;
  /** Whether the change is an improvement; undefined states it without a verdict. */
  better?: boolean;
  /** Eight weekly values, oldest first; null is a week without data. */
  weeks?: (number | null)[];
}

export interface QAMetricDetailView extends QAMetricTileView {
  /** This week's value as a sentence. */
  summary: string;
  /** The comparison as a sentence, with last week's value where there is one. */
  comparison: string;
  /** The chart's scale, highest first, and its first and last week. */
  axis?: { values: [string, string, string]; from: string; to: string };
  /** Green on first try per workflow this week. */
  byWorkflow?: { workflowId: string; name: string; figure: string; percent: number }[];
  /** The release workflows the release numbers come from. */
  releaseWorkflows?: { workflowId: string; name: string; detectedBy: string }[];
  /** How the number is counted, in plain words. */
  counting: string[];
}

interface Kind {
  label: string;
  /** What one observation is, singular and plural. */
  unit: [string, string];
  percent: boolean;
  release: boolean;
}

const KINDS: Record<QAMetricKey, Kind> = {
  ciDuration: {
    label: 'CI duration',
    unit: ['PR revision', 'PR revisions'],
    percent: false,
    release: false,
  },
  greenFirstTry: {
    label: 'Green on first try',
    unit: ['PR run', 'PR runs'],
    percent: true,
    release: false,
  },
  releaseDuration: {
    label: 'Release duration',
    unit: ['release run', 'release runs'],
    percent: false,
    release: true,
  },
  mergeToRelease: {
    label: 'Merge to release',
    unit: ['merge', 'merges'],
    percent: false,
    release: true,
  },
};

/** A number's name, as its tile and its own page carry it. */
export const qaMetricLabel = (key: QAMetricKey): string => KINDS[key].label;

const count = (n: number, [one, many]: [string, string]) => `${String(n)} ${n === 1 ? one : many}`;

/** "45s", "8m 24s", "2h 5m", "3d 4h": a duration measured in seconds. */
export function qaMetricSeconds(seconds: number): string {
  const total = Math.round(Math.max(0, seconds));
  if (total < 60) return `${String(total)}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${String(minutes)}m ${String(total % 60)}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${String(hours)}h ${String(minutes % 60)}m`;
  return `${String(Math.floor(hours / 24))}d ${String(hours % 24)}h`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Nov 23": the day a week starts, as the server dates it (UTC). */
function weekOf(start: string): string {
  const date = new Date(start);
  return `${MONTHS[date.getUTCMonth()]!} ${String(date.getUTCDate())}`;
}

const percent = (share: number) => Math.round(share * 100);
const format = (kind: Kind, value: number) =>
  kind.percent ? `${String(percent(value))}%` : qaMetricSeconds(value);

function change(kind: Kind, metric: QAMetric): Pick<QAMetricTileView, 'change' | 'better'> {
  if (metric.comparison === 'unavailable') return {};
  if (metric.comparison === 'first-week') return { change: 'First week' };
  if (metric.comparison === 'too-few')
    return { change: `Too few ${kind.unit[1].split(' ').at(-1)!}` };
  const now = metric.weeks.at(-1)?.value;
  const before = metric.weeks.at(-2)?.value;
  if (now == null || before == null) return {};
  if (kind.percent) {
    const points = percent(now) - percent(before);
    if (!points) return { change: 'No change' };
    const size = Math.abs(points) === 1 ? 'point' : 'points';
    return {
      change: `${String(Math.abs(points))} ${size} ${points > 0 ? 'up' : 'down'}`,
      better: points > 0,
    };
  }
  const seconds = Math.round(now) - Math.round(before);
  if (!seconds) return { change: 'No change' };
  return {
    change: `${qaMetricSeconds(Math.abs(seconds))} ${seconds < 0 ? 'faster' : 'slower'}`,
    better: seconds < 0,
  };
}

function tile(key: QAMetricKey, metrics: QAMetrics): QAMetricTileView {
  const kind = KINDS[key];
  const metric = metrics[key];
  if (metric.comparison === 'unavailable')
    return {
      key,
      label: kind.label,
      value: '–',
      basis: kind.release ? 'No release workflow found' : 'Not available',
    };
  const week = metric.weeks.at(-1);
  const weeks = metric.weeks.map((w) => w.value);
  const shown = weeks.some((value) => value !== null) ? { weeks } : {};
  if (!week || week.value === null) {
    // Releases are rare: a quiet week shows the last one rather than nothing.
    let last: { start: string; value: number } | undefined;
    if (kind.release)
      for (const w of metric.weeks) if (w.value !== null) last = { start: w.start, value: w.value };
    if (last)
      return {
        key,
        label: kind.label,
        value: format(kind, last.value),
        basis: `Last release · week of ${weekOf(last.start)}`,
        ...shown,
      };
    return {
      key,
      label: kind.label,
      value: '–',
      basis: `No ${kind.unit[1]} this week`,
      ...(kind.release ? {} : change(kind, metric)),
      ...shown,
    };
  }
  const basis = kind.percent
    ? `${String(Math.round(week.value * week.count))} of ${count(week.count, kind.unit)}`
    : `Median of ${count(week.count, kind.unit)}`;
  // A release tile says nothing about too few runs to compare; it simply shows none.
  const compared = change(kind, metric);
  return {
    key,
    label: kind.label,
    value: format(kind, week.value),
    basis,
    ...(kind.release && metric.comparison === 'too-few' ? {} : compared),
    ...shown,
  };
}

/** The four tiles of the "This week" section, in their fixed order. */
export function qaMetricTiles(metrics: QAMetrics): QAMetricTileView[] {
  return QA_METRIC_KEYS.map((key) => tile(key, metrics));
}

function summary(key: QAMetricKey, kind: Kind, metric: QAMetric): string {
  if (metric.comparison === 'unavailable')
    return kind.release
      ? 'No workflow of this project looks like a release, so there is nothing to measure.'
      : 'There is nothing to measure yet.';
  const week = metric.weeks.at(-1);
  if (!week || week.value === null) return `No ${kind.unit[1]} finished this week yet.`;
  const value = format(kind, week.value);
  const n = count(week.count, kind.unit);
  switch (key) {
    case 'ciDuration':
      return `Half of the ${n} this week waited ${value} or less for their checks.`;
    case 'greenFirstTry':
      return `${String(Math.round(week.value * week.count))} of ${n} passed on their first attempt this week.`;
    case 'releaseDuration':
      return `Half of the ${n} this week took ${value} or less.`;
    case 'mergeToRelease':
      return `Half of the ${n} released this week were out ${value} or less after merging.`;
  }
}

function comparison(kind: Kind, metric: QAMetric, tileChange: string | undefined): string {
  switch (metric.comparison) {
    case 'unavailable':
      return 'Nothing to compare.';
    case 'first-week':
      return 'First week with data: nothing to compare with yet.';
    case 'too-few':
      return `Too few ${kind.unit[1]} to compare: this or last week has fewer than three.`;
    case 'ok': {
      const before = metric.weeks.at(-2);
      if (!before || before.value === null || !tileChange) return 'Nothing to compare.';
      return `${tileChange} on last week (${format(kind, before.value)}, ${count(before.count, kind.unit)})`;
    }
  }
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function axis(kind: Kind, metric: QAMetric): QAMetricDetailView['axis'] {
  const measured = metric.weeks.flatMap((week) => (week.value === null ? [] : [week.value]));
  const first = metric.weeks[0];
  if (!measured.length || !first) return undefined;
  const high = Math.max(...measured);
  const low = Math.min(...measured);
  return {
    values: [format(kind, high), format(kind, (high + low) / 2), format(kind, low)],
    from: day(first.start),
    to: 'This week',
  };
}

const COUNTING: Record<QAMetricKey, string> = {
  ciDuration:
    'How long a pull request revision waits for its checks: from the first start to the last end of its pull request runs across all workflows, queueing included. Cancelled and skipped runs are left out, and so is a revision with a run still going or a run that was run again.',
  greenFirstTry:
    'Pull request runs that finished, counting each run’s first attempt. Cancelled and skipped runs are left out.',
  releaseDuration: 'Successful runs of the release workflows, from start to end.',
  mergeToRelease:
    'From a merge into the default branch to the end of the first successful release run that started after it.',
};

/** One number in full: its value, eight weeks, where it comes from and how it is counted. */
export function qaMetricDetail(
  key: QAMetricKey,
  metrics: QAMetrics,
  limited = false,
): QAMetricDetailView {
  const kind = KINDS[key];
  const metric = metrics[key];
  const view = tile(key, metrics);
  const scale = view.weeks ? axis(kind, metric) : undefined;
  const counting = [COUNTING[key], 'A week runs from Monday to Sunday in UTC.'];
  if (key === 'greenFirstTry' && !metrics.attemptsKnown)
    counting.push(
      'This forge keeps no attempt history, so a run’s first result is the one QA first saw it finish with.',
    );
  if (kind.release && metrics.releaseWorkflows.length)
    counting.push(
      'Release workflows are found without a setting: those a tag push or a release starts, or else those named like a release.',
    );
  if (limited)
    counting.push(
      'The latest collection could not list every run or merge, so some may be missing.',
    );
  return {
    ...view,
    summary: summary(key, kind, metric),
    comparison: comparison(kind, metric, view.change),
    ...(scale ? { axis: scale } : {}),
    ...(key === 'greenFirstTry'
      ? {
          byWorkflow: metrics.greenFirstTry.byWorkflow.map((row) => {
            const share = row.eligible ? percent(row.success / row.eligible) : 0;
            return {
              workflowId: row.workflowId,
              name: row.name,
              figure: `${String(share)}% · ${String(row.success)} of ${String(row.eligible)}`,
              percent: share,
            };
          }),
        }
      : {}),
    ...(kind.release
      ? {
          releaseWorkflows: metrics.releaseWorkflows.map((row) => ({
            workflowId: row.workflowId,
            name: row.name,
            detectedBy:
              row.detectedBy === 'trigger' ? 'Started by a tag or release' : 'Named like a release',
          })),
        }
      : {}),
    counting,
  };
}
