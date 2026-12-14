import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { buildStoragePolicy } from '../packages/server/src/build-storage-policy.js';
import { dependencyReservation } from '../packages/server/src/dependency-capacity.js';

interface Amounts {
  bytes: number;
  inodes: number;
}
const helper = (await import(
  pathToFileURL(resolve('agent-seed/bin/verity-dependency-storage.mjs')).href
)) as {
  preparationEstimate: (cacheRoot: string, now?: number) => Amounts;
  recordPreparation: (cacheRoot: string, measured: unknown, now?: number) => void;
};

const GiB = 1024 ** 3;
const DAY = 24 * 60 * 60_000;
const now = Date.parse('2026-11-01T00:00:00Z');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function cacheRoot() {
  const root = mkdtempSync(join(tmpdir(), 'verity-preparation-history-'));
  roots.push(root);
  return root;
}
const history = (root: string) => join(root, 'preparation-history.json');

describe('central preparation estimate', () => {
  it('asks for nothing without a measurement, so the broker keeps its fallback', () => {
    const root = cacheRoot();
    const estimate = helper.preparationEstimate(root, now);
    expect(estimate).toEqual({ bytes: 0, inodes: 0 });
    // The broker is the other half of this contract: zeros must reach its fallback.
    expect(
      dependencyReservation({ kind: 'dependency-prepare', ...estimate }, buildStoragePolicy({})),
    ).toEqual({ bytes: 24 * GiB, inodes: 1_000_000 });
  });

  it('estimates from the largest recent preparation with room for growth', () => {
    const root = cacheRoot();
    helper.recordPreparation(root, { bytes: 2 * GiB, inodes: 80_000 }, now - 2 * DAY);
    helper.recordPreparation(root, { bytes: 3 * GiB, inodes: 70_000 }, now - DAY);
    const estimate = helper.preparationEstimate(root, now);
    expect(estimate).toEqual({ bytes: 4.5 * GiB, inodes: 120_000 });
    // A measured installation of ordinary size is reserved as measured, not
    // raised back to the 24 GiB fallback.
    expect(
      dependencyReservation({ kind: 'dependency-prepare', ...estimate }, buildStoragePolicy({})),
    ).toEqual(estimate);
  });

  it('keeps five measurements and ignores stale ones', () => {
    const root = cacheRoot();
    helper.recordPreparation(root, { bytes: 30 * GiB, inodes: 900_000 }, now - 10 * DAY);
    for (let day = 5; day >= 1; day--)
      helper.recordPreparation(root, { bytes: 2 * GiB, inodes: 50_000 }, now - day * DAY);
    expect(JSON.parse(readFileSync(history(root), 'utf8')).preparations).toHaveLength(5);
    expect(helper.preparationEstimate(root, now)).toEqual({ bytes: 3 * GiB, inodes: 75_000 });
    expect(helper.preparationEstimate(root, now + 100 * DAY)).toEqual({ bytes: 0, inodes: 0 });
  });

  it('drops a stale measurement that the five-entry limit would have kept', () => {
    const root = cacheRoot();
    // Two entries, so only age can remove the large one.
    helper.recordPreparation(root, { bytes: 30 * GiB, inodes: 900_000 }, now - 91 * DAY);
    helper.recordPreparation(root, { bytes: 2 * GiB, inodes: 50_000 }, now - DAY);
    expect(helper.preparationEstimate(root, now)).toEqual({ bytes: 3 * GiB, inodes: 75_000 });
  });

  it.each([
    ['truncated JSON', '{"version":1,"preparations":['],
    ['another version', '{"version":2,"preparations":[{"at":1,"bytes":1,"inodes":1}]}'],
    ['a non-list', '{"version":1,"preparations":{}}'],
    // Valid JSON, so only the size limit can be what rejects it.
    [
      'an oversized file',
      JSON.stringify({
        version: 1,
        preparations: [{ at: now - DAY, bytes: 2 * GiB, inodes: 40_000 }],
        padding: 'x'.repeat(20_000),
      }),
    ],
  ])('treats %s as no measurement', (_name, content) => {
    const root = cacheRoot();
    writeFileSync(history(root), content);
    expect(helper.preparationEstimate(root, now)).toEqual({ bytes: 0, inodes: 0 });
  });

  it('skips invalid entries and measurements dated in the future', () => {
    const root = cacheRoot();
    writeFileSync(
      history(root),
      JSON.stringify({
        version: 1,
        preparations: [
          { at: now - DAY, bytes: -5, inodes: 10 },
          { at: now - DAY, bytes: 1.5, inodes: 10 },
          { at: now - DAY, bytes: '9999999999', inodes: 10 },
          { at: now + DAY, bytes: 50 * GiB, inodes: 10 },
          null,
          { at: now - DAY, bytes: 2 * GiB, inodes: 40_000 },
        ],
      }),
    );
    expect(helper.preparationEstimate(root, now)).toEqual({ bytes: 3 * GiB, inodes: 60_000 });
  });

  it('records nothing for an invalid measurement and leaves no temporary file', () => {
    const root = cacheRoot();
    for (const measured of [undefined, {}, { bytes: 0, inodes: 5 }, { bytes: 5, inodes: 1.5 }])
      helper.recordPreparation(root, measured, now);
    expect(readdirSync(root)).toEqual([]);
    helper.recordPreparation(root, { bytes: GiB, inodes: 20_000 }, now);
    expect(readdirSync(root)).toEqual(['preparation-history.json']);
    // A cache root that cannot be written must not fail a finished preparation.
    expect(() =>
      helper.recordPreparation(join(root, 'missing'), { bytes: GiB, inodes: 1 }, now),
    ).not.toThrow();
  });
});

describe('central preparation wiring', () => {
  const source = readFileSync('agent-seed/bin/verity-dependencies', 'utf8');

  it('reserves the estimate it was admitted for and measures the finished staging tree', () => {
    // The helper script runs npm and cannot be driven here. Without these two
    // calls the history is never written or never read, and every preparation
    // silently keeps reserving the fallback.
    expect(source).toMatch(
      /const expected = preparationEstimate\(cacheRoot\);\s+admitCopy\(cacheRoot, expected\);\s+storageLease = await beginCapacityLease\('dependency-prepare', expected\);/u,
    );
    expect(source).toMatch(/recordPreparation\(cacheRoot, measureTrees\(\[stage\]/u);
    expect(source).not.toMatch(/beginCapacityLease\('dependency-prepare', \{ bytes: 0/u);
  });
});
