import { describe, expect, it } from 'vitest';

import type { QAMetric, QAMetrics } from '../project-qa-api.js';
import { qaMetricDetail, qaMetricSeconds, qaMetricTiles } from './qaMetrics.js';

const START = Date.parse('2026-10-12T00:00:00Z');
/** Eight weeks from `[value, count]` pairs, oldest first; a missing pair is a week without data. */
function metric(
  pairs: ([number, number] | null)[],
  comparison: QAMetric['comparison'] = 'ok',
): QAMetric {
  return {
    comparison,
    weeks: pairs.map((pair, i) => ({
      start: new Date(START + i * 7 * 86_400_000).toISOString(),
      value: pair ? pair[0] : null,
      count: pair ? pair[1] : 0,
    })),
  };
}
const empty = (comparison: QAMetric['comparison'] = 'first-week') =>
  metric(Array<null>(8).fill(null), comparison);

function metrics(over: Partial<QAMetrics> = {}): QAMetrics {
  return {
    attemptsKnown: true,
    releaseWorkflows: [{ workflowId: 'r', name: 'Release', detectedBy: 'trigger' }],
    ciDuration: metric([null, null, null, null, null, null, [550, 41], [504, 48]]),
    greenFirstTry: {
      ...metric([null, null, null, null, null, [0.54, 20], [0.68, 41], [0.76, 50]]),
      byWorkflow: [{ workflowId: 'ci', name: 'PR checks', success: 31, eligible: 39 }],
    },
    releaseDuration: metric([null, null, null, null, null, null, [700, 2], [730, 6]], 'too-few'),
    mergeToRelease: empty('unavailable'),
    ...over,
  };
}

describe('weekly number durations', () => {
  it.each([
    [0, '0s'],
    [44.6, '45s'],
    [504, '8m 24s'],
    [3_600, '1h 0m'],
    [7_500, '2h 5m'],
    [3 * 86_400 + 4 * 3_600, '3d 4h'],
  ])('%d s → %s', (seconds, text) => {
    expect(qaMetricSeconds(seconds)).toBe(text);
  });
});

describe('this week tiles', () => {
  it('words value, basis and change, and calls faster and higher better', () => {
    const [ci, green, release, merge] = qaMetricTiles(metrics());
    expect(ci).toMatchObject({
      label: 'CI duration',
      value: '8m 24s',
      basis: 'Median of 48 PR revisions',
      change: '46s faster',
      better: true,
    });
    expect(ci!.weeks).toHaveLength(8);
    expect(green).toMatchObject({
      value: '76%',
      basis: '38 of 50 PR runs',
      change: '8 points up',
      better: true,
    });
    // Releases are rare: too few to compare says nothing, so the tile shows no change line.
    expect(release).toMatchObject({ value: '12m 10s', basis: 'Median of 6 release runs' });
    expect(release!.change).toBeUndefined();
    expect(release!.better).toBeUndefined();
    expect(merge).toEqual({
      key: 'mergeToRelease',
      label: 'Merge to release',
      value: '–',
      basis: 'No release workflow found',
    });
  });

  it('calls slower and lower worse, and an unchanged week no change', () => {
    const [ci, green] = qaMetricTiles(
      metrics({
        ciDuration: metric([null, null, null, null, null, null, [500, 5], [562, 5]]),
        greenFirstTry: {
          ...metric([null, null, null, null, null, null, [0.8, 5], [0.8, 5]]),
          byWorkflow: [],
        },
      }),
    );
    expect(ci).toMatchObject({ change: '1m 2s slower', better: false });
    expect(green).toMatchObject({ change: 'No change' });
    expect(green!.better).toBeUndefined();
  });

  it('names a first week and a week without runs instead of inventing a value', () => {
    const [ci, green] = qaMetricTiles(
      metrics({
        ciDuration: metric([null, null, null, null, null, null, null, [472, 11]], 'first-week'),
        greenFirstTry: {
          ...metric([null, null, null, null, null, null, [0.7, 9], null], 'too-few'),
          byWorkflow: [],
        },
      }),
    );
    expect(ci).toMatchObject({ value: '7m 52s', change: 'First week' });
    expect(green).toMatchObject({
      value: '–',
      basis: 'No PR runs this week',
      change: 'Too few runs',
    });
    // Last week's value still draws.
    expect(green!.weeks?.at(-2)).toBe(0.7);
    expect(qaMetricTiles(metrics({ ciDuration: empty() }))[0]!.weeks).toBeUndefined();
  });
});

describe('release tiles', () => {
  it('show the last release of a quiet week with the week it was in', () => {
    const [, , release] = qaMetricTiles(
      metrics({
        releaseDuration: metric([null, null, null, [252, 1], null, null, null, null], 'too-few'),
      }),
    );
    // A dash after one quiet week once hid the only release number there was.
    expect(release).toMatchObject({
      value: '4m 12s',
      basis: 'Last release · week of Nov 2',
    });
    expect(release!.change).toBeUndefined();
  });

  it('show a dash only without any release in eight weeks', () => {
    const [, , release] = qaMetricTiles(metrics({ releaseDuration: empty('too-few') }));
    expect(release).toMatchObject({ value: '–', basis: 'No release runs this week' });
    expect(release!.change).toBeUndefined();
  });
});

describe('a number’s own page', () => {
  it('states the week, the comparison, the scale and each workflow', () => {
    const view = qaMetricDetail('greenFirstTry', metrics());
    expect(view.summary).toBe('38 of 50 PR runs passed on their first attempt this week.');
    expect(view.comparison).toBe('8 points up on last week (68%, 41 PR runs)');
    expect(view.axis).toEqual({ values: ['76%', '65%', '54%'], from: 'Oct 12', to: 'This week' });
    expect(view.byWorkflow).toEqual([
      { workflowId: 'ci', name: 'PR checks', figure: '79% · 31 of 39', percent: 79 },
    ]);
    expect(view.releaseWorkflows).toBeUndefined();
  });

  it('explains a forge without attempts, a limited listing and where releases come from', () => {
    const green = qaMetricDetail('greenFirstTry', metrics({ attemptsKnown: false }), true);
    expect(green.counting.join(' ')).toMatch(/first saw it finish with/u);
    expect(green.counting.join(' ')).toMatch(/could not list every run/u);
    const release = qaMetricDetail('releaseDuration', metrics());
    expect(release.releaseWorkflows).toEqual([
      { workflowId: 'r', name: 'Release', detectedBy: 'Started by a tag or release' },
    ]);
    expect(release.comparison).toMatch(/^Too few release runs/u);
    const merge = qaMetricDetail('mergeToRelease', metrics());
    expect(merge.summary).toMatch(/nothing to measure/u);
    expect(merge.axis).toBeUndefined();
  });
});
