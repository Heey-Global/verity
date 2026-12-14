import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BuildPeakHistory,
  BuildPeakTrace,
  buildPeakKey,
  estimateFromPeaks,
} from './build-peak-history.js';
import { BuildStorageCapacityError } from './build-storage-capacity-error.js';

const GiB = 1024 ** 3;
const DAY = 24 * 60 * 60_000;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
function file() {
  const directory = mkdtempSync(join(tmpdir(), 'build-peaks-'));
  directories.push(directory);
  return join(directory, 'build-storage-peaks.json');
}

describe('build peak history', () => {
  it('estimates from the largest recent peak with a margin and a floor', () => {
    expect(estimateFromPeaks([])).toBeUndefined();
    expect(estimateFromPeaks([0])).toBe(4 * GiB);
    expect(estimateFromPeaks([4 * GiB, 8 * GiB, 6 * GiB])).toBe(12 * GiB);
    // No ceiling: one would admit a build for less than it is known to need.
    expect(estimateFromPeaks([200 * GiB])).toBe(252 * GiB);
    // An estimate from damaged figures would admit a build for an invented size.
    expect(estimateFromPeaks([8 * GiB, Number.NaN])).toBeUndefined();
    expect(estimateFromPeaks([-1])).toBeUndefined();
  });

  it('compares only builds of the same project and inputs', () => {
    const history = new BuildPeakHistory(file());
    const key = buildPeakKey('project-a', 'verity-devc-a:1 no-cache')!;
    history.record(key, 8 * GiB);
    expect(history.estimate(key)).toBe(12 * GiB);
    expect(history.estimate(buildPeakKey('project-a', 'verity-devc-a:1'))).toBeUndefined();
    expect(history.estimate(buildPeakKey('project-b', 'verity-devc-a:1 no-cache'))).toBeUndefined();
    // Without a project or inputs nothing is comparable, so nothing is looked up.
    expect(buildPeakKey(undefined, 'verity-devc-a:1')).toBeUndefined();
    expect(buildPeakKey('project-a', undefined)).toBeUndefined();
    expect(history.estimate(undefined)).toBeUndefined();
  });

  it('keeps a bounded number of observations and forgets stale ones', () => {
    let now = Date.parse('2026-10-01T00:00:00Z');
    const path = file();
    const history = new BuildPeakHistory(path, () => now);
    history.record('k', 40 * GiB);
    for (let index = 0; index < 5; index++) history.record('k', 2 * GiB);
    // The large peak is the sixth-newest: it no longer describes the build.
    expect(history.peaks('k')).toEqual(Array.from({ length: 5 }, () => 2 * GiB));
    now += 91 * DAY;
    expect(history.estimate('k')).toBeUndefined();
    history.record('fresh', GiB);
    const stored = JSON.parse(readFileSync(path, 'utf8')) as { builds: Record<string, unknown> };
    expect(Object.keys(stored.builds)).toEqual(['fresh']);
  });

  it('treats an unreadable or malformed history as no evidence', () => {
    const path = file();
    for (const content of ['{', '{"version":2,"builds":{}}', '{"version":1,"builds":{"k":[{}]}}']) {
      writeFileSync(path, content);
      expect(new BuildPeakHistory(path).estimate('k')).toBeUndefined();
    }
    writeFileSync(path, ' '.repeat(300_000));
    expect(new BuildPeakHistory(path).estimate('k')).toBeUndefined();
    // Recording replaces the damaged file instead of failing the build.
    const history = new BuildPeakHistory(path);
    history.record('k', GiB);
    expect(history.peaks('k')).toEqual([GiB]);
  });
});

describe('build peak trace', () => {
  it('records the drop from admission to the lowest sample of a clean build', () => {
    const path = file();
    const trace = new BuildPeakTrace(path);
    expect(trace.estimate('project-a', 'tag')).toBeUndefined();
    trace.begin(50 * GiB);
    trace.sample(44 * GiB);
    trace.sample(47 * GiB);
    trace.finish(() => trace.sample(49 * GiB));
    expect(new BuildPeakTrace(path).estimate('project-a', 'tag')).toBe(
      estimateFromPeaks([6 * GiB]),
    );
  });

  it('records nothing for a failed build, an unnamed build or one never admitted', () => {
    const path = file();
    const failed = new BuildPeakTrace(path);
    failed.estimate('project-a', 'tag');
    failed.begin(50 * GiB);
    failed.sample(49 * GiB);
    failed.fail();
    failed.finish(() => undefined);
    const unnamed = new BuildPeakTrace(path);
    unnamed.estimate('project-a', undefined);
    unnamed.begin(50 * GiB);
    unnamed.finish(() => undefined);
    const unadmitted = new BuildPeakTrace(path);
    unadmitted.estimate('project-a', 'tag');
    unadmitted.finish(() => undefined);
    // A build that stopped early used less than a full one: learning from it
    // would admit the next full build for too little.
    expect(new BuildPeakHistory(path).peaks(buildPeakKey('project-a', 'tag')!)).toEqual([]);
  });

  it('lets a failed build raise a history that reads low, and never lower one', () => {
    const path = file();
    const key = buildPeakKey('project-a', 'tag')!;
    new BuildPeakHistory(path).record(key, 5 * GiB);
    const failing = (drawn: number) => {
      const trace = new BuildPeakTrace(path);
      trace.estimate('project-a', 'tag');
      trace.begin(50 * GiB);
      trace.sample(50 * GiB - drawn);
      trace.fail();
      trace.finish(() => undefined);
    };
    // Stopped short of the recorded peak: says nothing about the estimate.
    failing(3 * GiB);
    expect(new BuildPeakHistory(path).peaks(key)).toEqual([5 * GiB]);
    // Stopped by the reserve check after drawing more than any recorded peak:
    // without this the same too-small estimate would admit and stop every retry.
    failing(9 * GiB);
    expect(new BuildPeakHistory(path).peaks(key)).toEqual([5 * GiB, 9 * GiB]);
    expect(new BuildPeakTrace(path).estimate('project-a', 'tag')).toBe(
      estimateFromPeaks([9 * GiB]),
    );
  });

  it('keeps the measurement of the check that refused', () => {
    const trace = new BuildPeakTrace(file());
    trace.estimate('project-a', 'tag');
    trace.begin(50 * GiB);
    const refusal = Object.assign(new BuildStorageCapacityError('refused'), {
      availableBytes: 38 * GiB,
    });
    // The refusal still reaches the caller, which stops the build on it.
    expect(() =>
      trace.observe(() => {
        throw refusal;
      }),
    ).toThrow(refusal);
    expect(() =>
      trace.observe(() => {
        throw new Error('unrelated');
      }),
    ).toThrow('unrelated');
    const path = file();
    new BuildPeakHistory(path).record(buildPeakKey('project-a', 'tag')!, GiB);
    const failed = new BuildPeakTrace(path);
    failed.estimate('project-a', 'tag');
    failed.begin(50 * GiB);
    expect(() =>
      failed.observe(() => {
        throw refusal;
      }),
    ).toThrow();
    failed.fail();
    failed.finish(() => undefined);
    // The last passing sample alone would have recorded no draw at all.
    expect(new BuildPeakHistory(path).peaks(buildPeakKey('project-a', 'tag')!)).toEqual([
      GiB,
      12 * GiB,
    ]);
  });

  it('records nothing for a draw too small to be a build', () => {
    const path = file();
    const trace = new BuildPeakTrace(path);
    trace.estimate('project-a', 'tag');
    trace.begin(50 * GiB);
    trace.sample(50 * GiB - 5);
    trace.finish(() => undefined);
    expect(new BuildPeakHistory(path).peaks(buildPeakKey('project-a', 'tag')!)).toEqual([]);
  });

  it('keeps the earlier samples when the final one is refused', () => {
    const path = file();
    const trace = new BuildPeakTrace(path);
    trace.estimate('project-a', 'tag');
    trace.begin(50 * GiB);
    trace.sample(40 * GiB);
    trace.finish(() => {
      throw new Error('capacity check refused');
    });
    expect(new BuildPeakHistory(path).peaks(buildPeakKey('project-a', 'tag')!)).toEqual([10 * GiB]);
  });
});
