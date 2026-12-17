import * as headroom from './storage-headroom.js';
import { it, expect, vi } from 'vitest';
import { mkdtemp, rm, writeFile, readFile, symlink, rename, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { forecast, StorageHistory, type Hour } from './storage-history.js';
import { capacity } from './storage-headroom.js';
const hour = 3600000;
const rows = (values: number[]): Hour[] =>
  values.map((available, i) => ({
    at: (i + 1) * 12 * hour,
    cycles: 1,
    scan: {
      at: (i + 1) * 12 * hour,
      total: 1000,
      available,
      reserve: 30,
      categories: { dependencies: 900 - available },
      projects: [],
      complete: true,
    },
  }));
it('warns at 91% after sustained growth and separates unexplained consumption', () => {
  const data = rows([130, 110, 90]);
  expect(forecast(data, 36 * hour)).toMatchObject({
    state: 'warning',
    hoursToReserve: 36,
    drivers: [{ category: 'dependencies', growth: 40 }],
  });
  expect(
    capacity(
      { total: 1000, available: 90, free: 95, inodes: 50, totalInodes: 100 },
      {
        reserveBytes: 30,
        reserveInodes: 10,
        active: 5,
        unresolved: 10,
        dependencies: 4,
        dependencyInodes: 2,
        estimate: 100,
      },
      800,
    ),
  ).toMatchObject({ unexplained: 105, headroom: 41, inodeHeadroom: 38 });
});
it('does not extrapolate a single build, partial scans, stale data or missing cycles', () => {
  for (const data of [
    rows([130, 130, 90]),
    rows([130, 90]),
    rows([130, 110, 90]).map((r) => ({ ...r, cycles: 0 })),
    rows([130, 110, 90]).map((r) => ({ ...r, scan: { ...r.scan!, complete: false } })),
  ])
    expect(forecast(data, 36 * hour).state).not.toBe('warning');
  expect(forecast(rows([130, 110, 90]), 100 * hour).state).toBe('stale');
});
import { DataVolumeUsage } from './data-volume-usage.js';
import { BuildStorage } from './build-storage.js';
import { runtimeDiagnosticSnapshotSchema } from './runtime-diagnostics.js';
import type { SessionStorage } from './session-storage.js';

async function fixture(run: (root: string) => Promise<void>) {
  const base = await mkdtemp(join(tmpdir(), 'timeline-'));
  try {
    await mkdir(join(base, 'root'));
    await run(join(base, 'root'));
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}
function setup(root: string) {
  const volume = new DataVolumeUsage({ root, persist: true, listProjects: async () => [] });
  const build = new BuildStorage(join(root, 'build-storage'));
  build.setDependencyReservations(() => ({ bytes: 50, inodes: 2 }));
  const sessions = {
    lastReport: {
      observedAt: new Date().toISOString(),
      completed: true,
      dryRun: false,
      cycle: { worktreesRetired: 1, dependenciesRemoved: 1, dependencyBytesRemoved: 32 },
    },
  } as SessionStorage;
  const history = new StorageHistory({
    root,
    volume,
    sessions,
    build,
    runner: undefined,
    docker: () => undefined,
  });
  return { history, volume, sessions, build };
}
it('joins collector events, preserves summaries through restart and starts over on a new root', () =>
  fixture(async (root) => {
    await mkdir(join(root, 'build-storage'));
    await writeFile(join(root, 'PRIVATE-FILE'), 'hello');
    const { history, volume, sessions } = setup(root);
    await Promise.all([history.record('sessions'), history.record('sessions'), volume.runOnce()]);
    await history.stop();
    const file = join(root, 'storage-history.json');
    const bytes = await readFile(file);
    expect(bytes.length).toBeLessThan(4 * 1024 * 1024);
    expect(bytes.toString()).not.toContain('PRIVATE-FILE');
    const restarted = setup(root);
    restarted.sessions.lastReport!.observedAt = sessions.lastReport!.observedAt;
    await restarted.history.record('sessions');
    const result = await restarted.history.snapshot();
    expect(result?.hours).toMatchObject([
      { cycles: 1, passes: 1, removedTrees: 1, scan: { complete: true } },
    ]);
    expect(result?.capacity.pressure?.dependencies).toBe(50);
    const parsed = runtimeDiagnosticSnapshotSchema.shape.storageReclamation.parse({
      accounting: 'test',
      history: result,
      dataVolume: volume.diagnostics(),
      lastGc: null,
      worktrees: null,
      databaseBytes: null,
      nativeBuildkit: null,
      activeBuildkitBytes: null,
    });
    expect(parsed?.history?.hours.length).toBe(1);
    await rename(root, root + '-old');
    await mkdir(root);
    await writeFile(file, bytes);
    expect(await restarted.history.snapshot()).toMatchObject({
      hours: [],
      issue: 'volume-changed',
    });
  }));
it('does not follow a history symlink or fail the collector on write errors', () =>
  fixture(async (root) => {
    const file = join(root, 'storage-history.json');
    await writeFile(root + '-outside', 'secret');
    await symlink(root + '-outside', file);
    const { history } = setup(root);
    expect((await history.snapshot())?.issue).toBe('invalid');
    await history.record('sessions');
    expect(await readFile(root + '-outside', 'utf8')).toBe('secret');
    await rm(file);
    await mkdir(file);
    await history.record('docker');
    expect((await history.snapshot())?.issue).toBe('write');
  }));
it('rejects unknown history versions and bounds old hourly samples', () =>
  fixture(async (root) => {
    const file = join(root, 'storage-history.json');
    await writeFile(file, '{"version":99}');
    const { history } = setup(root);
    expect((await history.snapshot())?.issue).toBe('invalid');
    await history.record('docker');
    const saved = JSON.parse(await readFile(file, 'utf8')) as { volume: string };
    const at = Math.floor(Date.now() / hour) * hour;
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        volume: saved.volume,
        hours: Array.from({ length: 720 }, (_, i) => ({ at: at - (720 - i) * hour, cycles: 0 })),
      }),
    );
    const next = setup(root).history;
    await next.record('docker');
    expect((await next.snapshot())?.hours).toHaveLength(720);
  }));
it('excludes concurrent builds and changing volumes from extrapolation', () => {
  const data = rows([130, 110, 90]);
  data[1]!.scan!.busy = true;
  expect(forecast(data, 36 * hour).state).toBe('insufficient');
  data[1]!.scan!.busy = false;
  data[1]!.scan!.total = 1100;
  expect(forecast(data, 36 * hour).state).toBe('insufficient');
});
it('captures independent pass totals before overlapping writes and uses finish times', () =>
  fixture(async (root) => {
    const { sessions, history } = setup(root);
    const report = sessions.lastReport!;
    const end = Math.floor(Date.now() / hour) * hour - 1000;
    const pending = [];
    for (let i = 0; i < 4; i++) {
      report.observedAt = new Date(end - 3000 + i).toISOString();
      report.coverage = { passEndedAt: new Date(end + i).toISOString() } as NonNullable<
        typeof report.coverage
      >;
      pending.push(history.record('sessions'));
    }
    await Promise.all(pending);
    expect((await history.snapshot())?.hours).toMatchObject([
      { cycles: 4, passes: 4, removedTrees: 4, cycleAt: end + 3 },
    ]);
  }));
it('retains the earlier qualifying finish when a later cycle lands after the scan', () => {
  const data = rows([130, 110, 90]);
  data[2]!.firstCycleAt = 36 * hour - 1;
  data[2]!.cycleAt = 36 * hour + 1;
  data[2]!.cycles = 2;
  expect(forecast(data, 36 * hour + 2).state).toBe('warning');
});
it('does not compare project totals across incomplete attribution', () => {
  const data = rows([130, 110, 90]);
  for (const h of data) h.scan!.projects = [{ project: 'a'.repeat(16), bytes: h.at }];
  for (const h of data) h.scan!.attributed = true;
  expect(forecast(data, 36 * hour).projectGrowth).toHaveLength(1);
  data[1]!.scan!.attributed = false;
  expect(forecast(data, 36 * hour).projectGrowth).toEqual([]);
});
it('assigns a delayed callback to the actual cleanup hour without dropping newer observations', () =>
  fixture(async (root) => {
    const { history, sessions } = setup(root);
    const boundary = Math.floor(Date.now() / hour) * hour;
    await history.record('docker');
    const report = sessions.lastReport!;
    report.observedAt = new Date(boundary - 2000).toISOString();
    report.coverage = { passEndedAt: new Date(boundary - 1).toISOString() } as NonNullable<
      typeof report.coverage
    >;
    await history.record('sessions');
    expect((await history.snapshot())?.hours).toMatchObject([
      { at: boundary - hour, cycles: 1 },
      { at: boundary, cycles: 0 },
    ]);
  }));
it('does not count a deferred orphan inventory as a finished cleanup', () =>
  fixture(async (root) => {
    const { sessions, history } = setup(root);
    sessions.lastReport!.coverage = { deferredProjects: 1 } as NonNullable<
      typeof sessions.lastReport
    >['coverage'] & { deferredProjects: number };
    await history.record('sessions');
    expect((await history.snapshot())?.hours).toMatchObject([
      {
        cycles: 0,
        partial: true,
        removedTrees: 1,
        removedDependencies: 1,
        dependencyAllocation: 32,
      },
    ]);
  }));
it('expires an overflow gap after retention', () =>
  fixture(async (root) => {
    const { history } = setup(root);
    await Promise.all(Array.from({ length: 68 }, () => history.record('docker')));
    expect((await history.snapshot())?.droppedObservations).toBe(true);
    const original = Date.now;
    try {
      const now = original() + 721 * hour;
      Date.now = () => now;
      expect((await history.snapshot())?.droppedObservations).toBe(false);
    } finally {
      Date.now = original;
    }
  }));
it('leaves unexplained allocation unknown when journal measurement failed', () =>
  fixture(async (root) => {
    const { volume, history } = setup(root);
    await mkdir(join(root, 'volume-scan.json'));
    await volume.runOnce();
    await history.stop();
    expect(volume.diagnostics().checkpointIssue).toBe('write');
    expect((await history.snapshot())?.capacity.unexplained).toBeNull();
  }));
it('allows daily schedule jitter without comparing missed days', () => {
  const data = rows([130, 110, 90]);
  for (const [i, h] of data.entries()) {
    h.at = (i + 1) * 25 * hour;
    h.scan!.at = h.at;
  }
  expect(forecast(data, 75 * hour).state).toBe('warning');
  data[0]!.scan!.at = hour;
  expect(forecast(data, 75 * hour).state).toBe('insufficient');
});
it('does not report healthy reserves without host measurements', () =>
  fixture(async (root) => {
    await mkdir(join(root, 'build-storage'));
    const { history } = setup(root);
    const stub = vi.spyOn(headroom, 'hostSamples').mockReturnValue([]);
    const snapshot = await history.snapshot().finally(() => stub.mockRestore());
    expect(snapshot?.host).toEqual([]);
    expect(snapshot?.reserveAlert).not.toBe(false);
  }));
it('assigns delayed runner events to the end of the pass', () =>
  fixture(async (root) => {
    const ended = Date.now() - 2 * hour;
    const observedAt = new Date(ended).toISOString();
    const { build } = setup(root);
    const history = new StorageHistory({
      root,
      build,
      sessions: undefined,
      volume: undefined,
      docker: () => undefined,
      runner: {
        lastReport: { observedAt, removedBytes: 32, coverage: { endedAt: observedAt } },
      } as import('./runner-cache-storage.js').RunnerCacheStorage,
    });
    await history.record('runner');
    expect((await history.snapshot())?.hours).toMatchObject([
      { at: Math.floor(ended / hour) * hour, cacheRemoved: 32 },
    ]);
  }));
it('rejects unaligned buckets before appending', () =>
  fixture(async (root) => {
    await setup(root).history.record('sessions');
    const path = join(root, 'storage-history.json');
    const saved = JSON.parse(await readFile(path, 'utf8')) as {
      hours: { at: number; cycles: number }[];
    };
    saved.hours = Array.from({ length: 720 }, (_, i) => ({
      at: Math.floor(Date.now() / hour) * hour - hour + i,
      cycles: 0,
    }));
    await writeFile(path, JSON.stringify(saved));
    const { history } = setup(root);
    await history.record('sessions');
    expect((await history.snapshot())?.hours).toHaveLength(1);
  }));
it.each(['volume', 'sessions'] as const)('breaks forecast continuity on %s failure', (event) =>
  fixture(async (root) => {
    const { history, sessions, volume } = setup(root);
    volume.lastPassFailed = true;
    sessions.lastReport!.blockers = [{ path: 'ignored', reason: 'Cannot save storage cycle' }];
    await history.record(event);
    const result = await history.snapshot();
    expect(result?.droppedObservations).toBe(true);
    expect(result?.hours[0]?.cycles).toBe(0);
    expect(result?.hours[0]?.removedTrees).toBeUndefined();
  }),
);
