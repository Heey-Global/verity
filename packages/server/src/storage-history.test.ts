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
it('counts each fully covered but deferred round once, separately from cycles', () =>
  fixture(async (root) => {
    const { sessions, history } = setup(root);
    const report = sessions.lastReport as unknown as {
      observedAt: string;
      coverage?: { deferredProjects: number };
      cycle: Record<string, unknown>;
    };
    report.coverage = { deferredProjects: 1 };
    const round = async (startedAt: number) => {
      report.cycle = { ...report.cycle, startedAt: new Date(startedAt).toISOString() };
      report.observedAt = new Date(startedAt + 1000).toISOString();
      await history.record('sessions');
    };
    const base = Date.now() - 10 * 60_000;
    await round(base);
    // A repeated observation of the same round must not count it again.
    report.observedAt = new Date(base + 2000).toISOString();
    await history.record('sessions');
    await round(base + 60_000);
    const hours = (await history.snapshot())?.hours ?? [];
    expect(hours.reduce((sum, h) => sum + h.cycles, 0)).toBe(0);
    expect(hours.reduce((sum, h) => sum + (h.coveredRounds ?? 0), 0)).toBe(2);
  }));
it('does not count a round cut short before full coverage as covered', () =>
  fixture(async (root) => {
    const { sessions, history } = setup(root);
    const report = sessions.lastReport as unknown as { completed: boolean };
    report.completed = false;
    await history.record('sessions');
    const hours = (await history.snapshot())?.hours ?? [];
    expect(hours.reduce((sum, h) => sum + (h.coveredRounds ?? 0), 0)).toBe(0);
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
    const restored = await setup(root).history.snapshot();
    expect(restored?.droppedObservations).toBe(true);
    expect(restored?.progress?.at(-1)?.stop).toBe('checkpoint');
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
    expect(result?.progress?.at(-1)?.stop).toBe(event === 'volume' ? 'unavailable' : 'checkpoint');
  }),
);

import {
  appendPass,
  buildOutlook,
  observation,
  progressJournal,
  view,
} from './storage-progress.js';
import { observeCoverage } from './session-storage-usage.js';
import type { SessionStorageReport } from './session-storage.js';
import type { ProjectRecord, SessionRecord } from '@verity/store';

const epoch = Date.parse('2026-12-19T17:29:05Z');
const interval = 15 * 60000;
function attempt(time: number) {
  const start = new Date(epoch).toISOString();
  return {
    observedAt: new Date(time).toISOString(),
    sessions: { total: 261 },
    cycle: { startedAt: start, sessionsVisited: 168 },
    coverage: {
      uniqueSessions: 198,
      pendingSessions: 67,
      interrupted: true,
      passEndedAt: new Date(time).toISOString(),
    },
  } as SessionStorageReport;
}
it('counts four open retries exactly once in the 261 session fixture', () => {
  const report = attempt(epoch);
  const sessions = Array.from({ length: 261 }, (_, i) => ({
    sessionId: String(i),
    projectId: 'private',
  })) as SessionRecord[];
  const visited = new Set(
    sessions
      .slice(0, 198)
      .map((s, i) => (i >= 194 ? 'retry:' : '') + JSON.stringify(['private', s.sessionId])),
  );
  observeCoverage(
    report,
    [{ id: 'private' } as ProjectRecord],
    sessions,
    visited,
  )(report.cycle, AbortSignal.abort(), epoch);
  expect(observation(epoch, report)).toMatchObject({
    managedFirstVisits: 168,
    total: 261,
    visited: 198,
    pending: 67,
    retryOverlap: 4,
    untouched: 63,
  });
});
it('waits for due attempts and tracks known objects across restart and rolling arrivals', () => {
  let log = progressJournal.parse({ passes: [], scopes: {} });
  const a = 'a'.repeat(16),
    b = 'b'.repeat(16),
    c = 'c'.repeat(16);
  const add = (i: number, open: string[], done: string[]) => {
    const time = epoch + interval * i;
    return appendPass(
      log,
      observation(time, attempt(time), undefined, undefined, false, false, interval)!,
      { open, done },
      0,
    );
  };
  add(0, [a], []);
  expect(view(log, epoch + 240000, 0)[0]?.status).toBe('waiting');
  expect(view(log, epoch + interval + 1, 0)[0]?.status).toBe('overdue');
  add(1, [a, b], []);
  log = progressJournal.parse(JSON.parse(JSON.stringify(log)));
  expect(add(1, [a, b], [])).toBe(false);
  add(2, [a, b], [c]);
  expect(view(log, epoch + 2 * interval, 0).at(-1)?.status).toBe('stalled');
  add(3, [b, c], [a]);
  expect(view(log, epoch + 3 * interval, 0).at(-1)).toMatchObject({
    progress: 'advanced',
    misses: 0,
    status: 'waiting',
  });
  expect(view(log, epoch + 3 * interval, epoch + 3 * interval).at(-1)?.status).toBe('gap');
  for (let i = 4; i < 55; i++) add(i, [b], [a]);
  expect(log.passes).toHaveLength(32);
});
it('persists two distinct completions across replays and a restart', () =>
  fixture(async (root) => {
    const base = Date.now() - 10000;
    for (const i of [0, 1, 2, 3]) {
      const { sessions, history } = setup(root);
      const r = sessions.lastReport!;
      r.observedAt = new Date(base + i).toISOString();
      r.cycle!.startedAt = new Date(base + Math.floor(i / 2) * 2).toISOString();
      await history.record('sessions');
      await history.record('sessions');
    }
    const result = await setup(root).history.snapshot();
    expect(result?.hours.reduce((n, h) => n + h.cycles, 0)).toBe(2);
    expect(result?.hours.reduce((n, h) => n + (h.removedTrees ?? 0), 0)).toBe(2);
  }));
it('retains the last finished inventory during a bounded rescan after restart', () =>
  fixture(async (root) => {
    const first = setup(root);
    await writeFile(join(root, 'PRIVATE-NAME'), 'x');
    await first.volume.runOnce();
    await first.history.stop();
    const volume = new DataVolumeUsage({
      root,
      persist: true,
      entryBudget: 1,
      continueAfterMs: 0,
      listProjects: async () => [],
    });
    await writeFile(join(root, 'zzz'), 'x');
    const next = new StorageHistory({
      root,
      volume,
      build: first.build,
      sessions: undefined,
      runner: undefined,
      docker: () => undefined,
    });
    await volume.runOnce();
    await next.stop();
    const snapshot = await setup(root).history.snapshot();
    expect(snapshot?.inventory?.complete?.entries).toBeGreaterThan(0);
    expect(snapshot?.inventory?.partial).toMatchObject({
      entries: 1,
      remainderBytes: null,
      complete: false,
    });
    expect(snapshot?.inventory?.growth).toBeNull();
    expect(await readFile(join(root, 'storage-history.json'), 'utf8')).not.toContain(
      'PRIVATE-NAME',
    );
  }));
it('separates estimated build shortfall from current reserve', () => {
  const disk = capacity(
    { available: 1000, free: 1000, total: 2000, totalInodes: 50, inodes: 50 },
    {
      reserveBytes: 100,
      reserveInodes: 5,
      active: 100,
      dependencies: 100,
      unresolved: 100,
      dependencyInodes: 0,
      estimate: 11472973824 + 600,
    },
    null,
  );
  expect(disk.belowReserve).toBe(false);
  expect(buildOutlook(disk.afterEstimatedBuild)).toEqual({
    status: 'shortfall',
    shortfallBytes: 11472973824,
  });
  expect(buildOutlook(null)).toEqual({ status: 'unknown', shortfallBytes: null });
});
it('accumulates rotated runner coverage without claiming a complete usage measurement', () => {
  const log = progressJournal.parse({ passes: [], scopes: {} });
  const keys = ['a', 'b'].map((x) => x.repeat(16));
  for (const [i, key] of keys.entries()) {
    const t = epoch + i * interval;
    const r = {
      observedAt: new Date(t).toISOString(),
      usageComplete: false,
      coverage: { interrupted: true, total: 2, pending: 1, visited: 1 },
    } as import('./storage-evidence.js').RunnerObservation;
    appendPass(
      log,
      observation(t, undefined, r)!,
      { done: [key], open: keys.filter((x) => x !== key) },
      0,
    );
  }
  expect(log.passes[1]).toMatchObject({
    cycle: log.passes[0]?.cycle,
    roundVisited: 2,
    roundPending: 0,
    stop: 'interrupted',
    progress: 'advanced',
  });
});
it('only compares dated complete volume samples from matching capacity and uninterrupted history', async () => {
  const { describeInventory, inventories } = await import('./storage-progress.js');
  const sample = (at: number, size: number) => ({
    at,
    started: at - 1,
    entries: 1,
    unreadable: 0,
    approximate: false,
    complete: true,
    attributed: true,
    categories: { git: size },
    sharedBytes: 0,
    unassignedBytes: 0,
    omitted: 0,
    projects: [{ project: 'b'.repeat(16), bytes: size, categories: { git: size } }],
    remainderBytes: 0,
    capacity: 800,
    busy: false,
  });
  const state = inventories.parse({ baseline: sample(10, 100), complete: sample(20, 120) });
  expect(describeInventory(state, 30, 0).growth).toMatchObject({
    categories: { git: 20 },
    projects: [{ bytes: 20, categories: { git: 20 } }],
  });
  state.baseline!.projects[0]!.categories.sources = 11;
  state.complete!.projects[0]!.categories.turns = 12;
  expect(describeInventory(state, 30, 0).growth?.projects?.[0]?.categories).toEqual({
    git: 20,
    sources: -11,
    turns: 12,
  });
  expect(describeInventory(state, 30, 15).growth).toBeNull();
  state.complete!.capacity++;
  expect(describeInventory(state, 30, 0).growth).toBeNull();
});
it('uses the replacement deadline after an early pass', () => {
  const log = progressJournal.parse({ passes: [], scopes: {} });
  for (const offset of [0, 240000, interval]) {
    const time = epoch + offset;
    appendPass(
      log,
      observation(time, attempt(time), undefined, undefined, false, false, interval)!,
      { done: [], open: ['a'.repeat(16)] },
      0,
    );
  }
  expect(log.passes.at(-1)).toMatchObject({ due: epoch + 2 * interval, misses: 0 });
});
it('separates checkpoint failure from project names even with a full blocker list', () =>
  fixture(async (root) => {
    const { RunnerCacheStorage } = await import('./runner-cache-storage.js');
    const runner = new RunnerCacheStorage({
      listRuntimes: async () => [{ projectId: 'checkpoint', sessionIds: [] }],
      request: async () => {
        throw new Error('test');
      },
    });
    await runner.runOnce();
    const { build } = setup(root);
    const history = new StorageHistory({
      root,
      build,
      runner,
      volume: undefined,
      sessions: undefined,
      docker: () => undefined,
    });
    await history.record('runner');
    expect((await history.snapshot())?.progress?.at(-1)?.stop).not.toBe('checkpoint');
    runner.lastReport!.observedAt = new Date(Date.now() + 1).toISOString();
    runner.lastReport!.blockers = Array(100).fill('unrelated');
    runner.checkpointFailed = true;
    await history.record('runner');
    expect((await history.snapshot())?.progress?.at(-1)?.stop).toBe('checkpoint');
    await runner.stop();
  }));
// Continuation passes share their cycle's start. A cut-short pass that was
// recorded first used to hide the pass that completed the same cycle.
it('counts a cycle once and all of its removals across continuation passes', () =>
  fixture(async (root) => {
    const { sessions, history } = setup(root);
    // The fixture report is a partial stand-in; change it the way passes do.
    const report = sessions.lastReport as unknown as {
      observedAt: string;
      coverage?: { deferredProjects: number };
      cycle: Record<string, unknown>;
    };
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    report.cycle = { ...report.cycle, startedAt };
    report.coverage = { deferredProjects: 1 };
    await history.record('sessions');
    report.observedAt = new Date(Date.parse(report.observedAt) + 1000).toISOString();
    delete report.coverage;
    report.cycle = {
      ...report.cycle,
      worktreesRetired: 3,
      dependenciesRemoved: 2,
      dependencyBytesRemoved: 96,
    };
    await history.record('sessions');
    expect((await history.snapshot())?.hours).toMatchObject([
      { cycles: 1, removedTrees: 3, removedDependencies: 2, dependencyAllocation: 96 },
    ]);
  }));
