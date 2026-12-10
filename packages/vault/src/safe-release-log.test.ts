import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  SAFE_RELEASE_LOG_LIMIT,
  SafeReleaseLogDamagedError,
  readSafeReleaseLog,
  recordSafeRelease,
  recordSafeReleases,
  safeReleaseLogPath,
} from './safe-release-log.js';

const release = (version: number) => ({
  secretId: 'sec_1',
  projectId: 'shop',
  usedInProjectId: 'shop',
  name: 'API_KEY',
  version,
});

describe('Safe release log', () => {
  let dir: string;
  let path: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'safe-release-log-'));
    path = join(dir, 'safe-releases.json');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('lives beside the master key on the state volume', () => {
    expect(safeReleaseLogPath('/var/lib/verity-agent-gateway/safe-master.key')).toBe(
      '/var/lib/verity-agent-gateway/safe-releases.json',
    );
  });

  it('appends privately and remembers when it began', async () => {
    const times = ['2026-12-07T10:00:00.000Z', '2026-12-07T11:00:00.000Z'];
    for (const [index, at] of times.entries())
      await recordSafeRelease(path, release(index + 1), () => new Date(at));
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const log = await readSafeReleaseLog(path);
    expect(log).toMatchObject({ format: 1, since: times[0], total: 2 });
    expect(log?.entries.map((entry) => [entry.at, entry.version])).toEqual([
      [times[0], 1],
      [times[1], 2],
    ]);
  });

  it('keeps the previous audit log intact when any entry in a batch is invalid', async () => {
    await recordSafeRelease(path, release(1));
    await expect(recordSafeReleases(path, [release(2), release(0)])).rejects.toThrow();
    expect((await readSafeReleaseLog(path))?.entries.map((entry) => entry.version)).toEqual([1]);
    await recordSafeReleases(path, [release(2), release(3)]);
    expect((await readSafeReleaseLog(path))?.entries.map((entry) => entry.version)).toEqual([
      1, 2, 3,
    ]);
  });

  // Flooding the log pushes old entries out; the counter must still show that it happened.
  it('keeps the newest entries but never lowers its count', async () => {
    const releases = SAFE_RELEASE_LOG_LIMIT + 5;
    for (let version = 1; version <= releases; version += 1)
      await recordSafeRelease(path, release(version));
    const log = await readSafeReleaseLog(path);
    expect(log?.total).toBe(releases);
    expect(log?.entries).toHaveLength(SAFE_RELEASE_LOG_LIMIT);
    expect(log?.entries[0]?.version).toBe(6);
    expect(log?.entries.at(-1)?.version).toBe(releases);
  });

  // Releases arrive on separate connections; two appends reading the same old log
  // would each drop the other's entry.
  it('loses no entry to concurrent releases', async () => {
    await Promise.all(
      Array.from({ length: 12 }, (_, index) => recordSafeRelease(path, release(index + 1))),
    );
    const log = await readSafeReleaseLog(path);
    expect(log?.total).toBe(12);
    expect(new Set(log?.entries.map((entry) => entry.version)).size).toBe(12);
  });

  // Starting over would erase what the log showed, which is what a tamperer wants.
  it('refuses to append to a damaged log and leaves it in place', async () => {
    const entry = { at: '2026-12-07T10:00:00.000Z', ...release(1) };
    for (const damaged of [
      '{"format":1',
      '{"format":1,"since":"x","total":0,"entries":[]}',
      JSON.stringify({ format: 1, since: entry.at, total: 0, entries: [entry] }),
    ]) {
      await writeFile(path, damaged);
      await expect(recordSafeRelease(path, release(1))).rejects.toBeInstanceOf(
        SafeReleaseLogDamagedError,
      );
      expect(await readFile(path, 'utf8')).toBe(damaged);
    }
  });
});
