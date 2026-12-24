import { MaintenanceLoad } from './maintenance-load.js';
import { execFileSync } from 'node:child_process';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuildStorage } from './build-storage.js';
import {
  DataVolumeUsage,
  classifyDataVolumePath,
  describeDataVolumeCapacity,
  type DataVolumeBreakdown,
} from './data-volume-usage.js';

const GiB = 1024 ** 3;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** One file per category, each 64 KiB so it allocates blocks on any filesystem. */
const LAYOUT = {
  sources: 'workspaces/p/.verity-sessions/s/src/index.ts',
  dependencies: 'workspaces/p/.verity-sessions/s/node_modules/dep/index.js',
  nestedDependencies: 'workspaces/p/.verity-sessions/s/.cache/wt/node_modules/dep/index.js',
  git: 'workspaces/p/.git/objects/pack/pack.pack',
  dependencyStore: `workspaces/p/.git/verity-dependencies/${'a'.repeat(64)}/node_modules/dep/index.js`,
  preservedDependencies:
    'workspaces/p/.git/worktrees/s/verity-dependencies-preserved/11111111-1111-4111-8111-111111111111/dep/index.js',
  packageCache: 'runners/p/package-cache/npm/_cacache/content',
  toolCaches: 'runners/p/session-homes/h/cache/ms-playwright/chrome',
  sessionHomes: 'runners/p/session-homes/h/.claude/history.jsonl',
  turns: 'runners/p/turns/t/output.json',
  knowledge: 'knowledge/insights/page.md',
  documentArchives: 'document-archives/archive.tar',
  backups: 'backup-state/tuf-cache/root.json',
  buildStorage: 'build-storage/attempt/layer.tar',
  unknown: 'stray-export/big.bin',
} as const;

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'data-volume-'));
  directories.push(directory);
  const root = join(directory, 'volume');
  for (const relative of Object.values(LAYOUT)) {
    mkdirSync(dirname(join(root, relative)), { recursive: true });
    writeFileSync(join(root, relative), Buffer.alloc(64 * 1024, 1));
  }
  // A hard link to a dependency file must not count its blocks twice.
  linkSync(
    join(root, LAYOUT.dependencies),
    join(root, 'workspaces/p/.verity-sessions/s/node_modules/dep/copy.js'),
  );
  // A link out of the volume is counted as itself and never followed.
  const outside = join(directory, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'huge.bin'), Buffer.alloc(1024 * 1024, 1));
  symlinkSync(outside, join(root, 'workspaces/p/.verity-sessions/s/linked'));
  return { root, outside };
}

/** What `du` reports for everything below the root, on the root's filesystem. */
function du(root: string): number {
  return readdirSync(root).reduce(
    (total, name) =>
      total +
      Number(execFileSync('du', ['-sxB1', join(root, name)], { encoding: 'utf8' }).split('\t')[0]),
    0,
  );
}

async function complete(usage: DataVolumeUsage, limit = 1000): Promise<DataVolumeBreakdown> {
  for (let run = 0; run < limit && usage.lastComplete === undefined; run++) await usage.runOnce();
  return usage.lastComplete!;
}

describe('data volume usage', () => {
  it('attributes every category and matches du for the whole tree', async () => {
    const f = fixture();
    const usage = new DataVolumeUsage({ root: f.root, continueAfterMs: 0 });
    const breakdown = await complete(usage);
    for (const [category, relative] of Object.entries(LAYOUT)) {
      const expected = category === 'nestedDependencies' ? 'dependencies' : category;
      expect(classifyDataVolumePath(relative.split('/'))).toBe(expected);
      expect(breakdown.categories[expected as keyof typeof breakdown.categories]).toBeGreaterThan(
        64 * 1024 - 1,
      );
    }
    const total = Object.values(breakdown.categories).reduce((sum, bytes) => sum + bytes, 0);
    expect(total).toBe(du(f.root));
    expect(breakdown.regenerableBytes + breakdown.protectedBytes + breakdown.unknownBytes).toBe(
      total,
    );
    expect(breakdown.unknown).toEqual([
      { name: 'stray-export', bytes: breakdown.categories.unknown },
    ]);
    // du does not follow the link either; the file behind it was never counted.
    expect(breakdown.categories.sources).toBeLessThan(1024 * 1024);
  });

  // A round that has not finished must never be published, and in particular
  // never as an empty breakdown that reads as "nothing to reclaim".
  it('publishes nothing until a round finishes and resumes within the entry budget', async () => {
    const f = fixture();
    const reference = await complete(new DataVolumeUsage({ root: f.root, continueAfterMs: 0 }));
    const usage = new DataVolumeUsage({ root: f.root, entryBudget: 3, continueAfterMs: 0 });
    let previous = 0;
    let runs = 0;
    while (usage.lastComplete === undefined) {
      await usage.runOnce();
      runs++;
      const entries = usage.progress()?.entries;
      if (entries !== undefined) {
        expect(entries - previous).toBeLessThanOrEqual(3);
        previous = entries;
        expect(usage.diagnostics().complete).toBeNull();
      }
    }
    expect(runs).toBeGreaterThan(5);
    expect(usage.lastComplete.categories).toEqual(reference.categories);
    expect(usage.lastComplete.entries).toBe(reference.entries);
    expect(usage.progress()).toBeNull();
  });

  it('does not follow a pending directory replaced with a symlink between runs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'volume-link-'));
    directories.push(root);
    mkdirSync(join(root, 'a'));
    writeFileSync(join(root, 'a', 'file'), 'initial');
    const usage = new DataVolumeUsage({ root, entryBudget: 1, continueAfterMs: 0 });
    await usage.runOnce();
    rmSync(join(root, 'a'), { recursive: true });
    symlinkSync(fixture().root, join(root, 'a'));
    await usage.runOnce();
    expect(usage.lastComplete?.entries).toBe(1);
    expect(usage.lastComplete?.unreadable).toBe(1);
  });
  it('restarts an interrupted volume measurement without publishing partial totals', async () => {
    const f = fixture();
    const options = { root: f.root, entryBudget: 2, continueAfterMs: 0 };
    const first = new DataVolumeUsage(options);
    await first.runOnce();
    await first.stop();
    expect(first.lastComplete).toBeUndefined();
    const restarted = await complete(new DataVolumeUsage(options));
    const baseline = await complete(new DataVolumeUsage({ root: f.root, continueAfterMs: 0 }));
    expect(restarted.categories).toEqual(baseline.categories);
    expect(restarted.sharedBytes).toBe(baseline.sharedBytes);
  });
  it.each([true, false])(
    'retries slow validation before omitting a branch (persistent %s)',
    async (persistent) => {
      const root = mkdtempSync(join(tmpdir(), 'slow-volume-'));
      directories.push(root);
      mkdirSync(join(root, 'dir'));
      writeFileSync(join(root, 'dir', 'file'), 'data');
      let ticks = 0;
      const usage = new DataVolumeUsage({
        root,
        entryBudget: 1,
        timeBudgetMs: 5,
        continueAfterMs: 0,
        now: () => ticks,
        lstat: (async (path: string) => {
          if (path !== root && (persistent || ticks < 20)) ticks += 10;
          return lstat(path);
        }) as typeof lstat,
      });
      await usage.runOnce();
      await usage.runOnce();
      await usage.runOnce();
      expect(usage.lastComplete?.unreadable).toBe(persistent ? 1 : 0);
    },
  );
  it('retries separated validation delays independently', async () => {
    const root = mkdtempSync(join(tmpdir(), 'slow-volume-'));
    directories.push(root);
    const dir = join(root, 'dir');
    mkdirSync(dir);
    for (const name of ['one', 'two']) writeFileSync(join(dir, name), 'data');
    let ticks = 0,
      attempt = 0;
    const usage = new DataVolumeUsage({
      root,
      entryBudget: 1,
      timeBudgetMs: 5,
      continueAfterMs: 0,
      now: () => ticks,
      lstat: (async (path: string) => {
        if (path === dir && ++attempt % 2 === 0) ticks += 10;
        return lstat(path);
      }) as typeof lstat,
    });
    expect(await complete(usage, 6)).toMatchObject({ unreadable: 0, entries: 3 });
  });
  it('stops at its time budget', async () => {
    const f = fixture();
    let clock = 0;
    const usage = new DataVolumeUsage({
      root: f.root,
      now: () => (clock += 10),
      timeBudgetMs: 25,
      continueAfterMs: 0,
    });
    await usage.runOnce();
    expect(usage.lastComplete).toBeUndefined();
    expect(usage.progress()?.entries).toBeLessThanOrEqual(2);
  });

  it('keeps the last complete breakdown while the next round runs', async () => {
    const f = fixture();
    const usage = new DataVolumeUsage({ root: f.root, continueAfterMs: 0 });
    const first = await complete(usage);
    const slow = new DataVolumeUsage({ root: f.root, entryBudget: 2, continueAfterMs: 0 });
    slow.lastComplete = first;
    await slow.runOnce();
    expect(slow.lastComplete).toBe(first);
    expect(slow.describe()).toContain(first.observedAt);
  });

  it('does not descend into another filesystem mounted inside the volume', async () => {
    const f = fixture();
    const mounted = join(f.root, 'knowledge');
    const usage = new DataVolumeUsage({
      root: f.root,
      continueAfterMs: 0,
      lstat: (async (path: string) => {
        const stat = await lstat(path);
        return path.startsWith(mounted) ? Object.assign(stat, { dev: stat.dev + 1 }) : stat;
      }) as typeof lstat,
    });
    const breakdown = await complete(usage);
    expect(breakdown.categories.knowledge).toBe(0);
  });

  // A sandbox-private directory the Server cannot read used to discard every
  // round, leaving refusals at "not yet complete" for good.
  it('reports unreadable entries as unmeasured and still finishes the round', async () => {
    const f = fixture();
    const denied = (path: string) =>
      Object.assign(new Error(`EACCES: ${path}`), {
        code: path.endsWith('.json') ? 'ESTALE' : 'EACCES',
      });
    const homes = join(f.root, 'runners/p/session-homes/h/.claude');
    const turn = join(f.root, LAYOUT.turns);
    const usage = new DataVolumeUsage({
      root: f.root,
      continueAfterMs: 0,
      readdir: async (path) => {
        if (path === homes) throw denied(path);
        return (await import('node:fs/promises')).readdir(path);
      },
      lstat: (async (path: string) => {
        if (path === turn) throw denied(path);
        return lstat(path);
      }) as typeof lstat,
    });
    const breakdown = await complete(usage);
    expect(breakdown.unreadable).toBe(2);
    expect(breakdown.categories.turns).toBeGreaterThan(0); // its directories still count
    expect(usage.describe()).toContain('2 unreadable entries not measured');
  });

  it('marks the breakdown approximate once it stops remembering hard links', async () => {
    const f = fixture();
    const exact = await complete(new DataVolumeUsage({ root: f.root, continueAfterMs: 0 }));
    expect(exact.approximate).toBe(false);
    // The fixture's hard link is the saving that shared dependency files report.
    expect(exact.sharedBytes).toBeGreaterThan(0);
    const bounded = await complete(
      new DataVolumeUsage({ root: f.root, continueAfterMs: 0, linkedLimit: 0 }),
    );
    expect(bounded.approximate).toBe(true);
    expect(bounded.categories.dependencies).toBeLessThanOrEqual(exact.categories.dependencies);
    expect(bounded.untrackedLinkedEntries).toBeGreaterThan(0);
  });

  it('continues an unfinished round on its own and stops for shutdown', async () => {
    const f = fixture();
    const usage = new DataVolumeUsage({ root: f.root, entryBudget: 5, continueAfterMs: 5 });
    await usage.runOnce();
    await vi.waitFor(() => expect(usage.lastComplete).toBeDefined(), { timeout: 10_000 });

    let seen = 0;
    const stopping = new DataVolumeUsage({
      root: f.root,
      continueAfterMs: 5,
      lstat: (async (path: string) => {
        if (++seen === 4) void stopping.stop();
        return lstat(path);
      }) as typeof lstat,
    });
    await stopping.runOnce();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stopping.lastComplete).toBeUndefined();
    expect(seen).toBeLessThan(6);
    await stopping.runOnce();
    expect(seen).toBeLessThan(6);
  });

  it('restarts the round when the volume root disappears', async () => {
    const f = fixture();
    const usage = new DataVolumeUsage({ root: f.root, entryBudget: 2, continueAfterMs: 0 });
    await usage.runOnce();
    rmSync(f.root, { recursive: true });
    await usage.runOnce();
    await usage.runOnce();
    expect(usage.lastComplete).toBeUndefined();
    expect(usage.progress()).toBeNull();
  });

  it('starts over when the volume root is replaced mid-round', async () => {
    const f = fixture();
    const usage = new DataVolumeUsage({ root: f.root, entryBudget: 4, continueAfterMs: 0 });
    await usage.runOnce();
    rmSync(f.root, { recursive: true });
    mkdirSync(join(f.root, 'knowledge'), { recursive: true });
    writeFileSync(join(f.root, 'knowledge', 'only.md'), Buffer.alloc(64 * 1024, 1));
    const breakdown = await complete(usage);
    expect(breakdown.categories.sources).toBe(0);
    expect(Object.values(breakdown.categories).reduce((a, b) => a + b, 0)).toBe(du(f.root));
  });
});

describe('data volume capacity description', () => {
  const breakdown = (regenerable: number, sources: number): DataVolumeBreakdown => ({
    startedAt: '2026-11-16T00:00:00.000Z',
    observedAt: '2026-11-16T01:00:00.000Z',
    durationMs: 1,
    entries: 1,
    unreadable: 0,
    approximate: false,
    sharedBytes: 0,
    categories: {
      dependencies: regenerable,
      preservedDependencies: 0,
      dependencyStore: 0,
      packageCache: 0,
      toolCaches: 0,
      sources,
      git: 1 * GiB,
      sessionHomes: 0,
      turns: 0,
      runnerState: 0,
      knowledge: 0,
      documentArchives: 0,
      backups: 0,
      buildStorage: 0,
      unknown: 0,
    },
    regenerableBytes: regenerable,
    protectedBytes: sources + 1 * GiB,
    unknownBytes: 0,
    unknown: [],
  });

  it('never reports zero for an unfinished breakdown', () => {
    const text = describeDataVolumeCapacity(undefined, 10 * GiB);
    expect(text).toContain('not yet complete');
    expect(text).not.toMatch(/0\.0 GiB/u);
  });

  it('avoids definitive advice when the measurement is a lower bound', () => {
    for (const patch of [{ approximate: true }, { unreadable: 1 }]) {
      expect(
        describeDataVolumeCapacity({ ...breakdown(2 * GiB, 40 * GiB), ...patch }, 10 * GiB),
      ).not.toContain('cannot cover');
    }
  });
  it('says when reclaiming regenerable data cannot cover the shortfall', () => {
    const short = describeDataVolumeCapacity(breakdown(2 * GiB, 40 * GiB), 10 * GiB);
    expect(short).toContain('2.0 GiB regenerable');
    expect(short).toContain('41.0 GiB protected');
    expect(short).toContain('cannot cover the 10.0 GiB shortfall');
    expect(short).toContain('largest share is sources (40.0 GiB)');
    const covered = describeDataVolumeCapacity(breakdown(20 * GiB, 40 * GiB), 10 * GiB);
    expect(covered).not.toContain('cannot cover');
  });

  it('is appended to a build admission refusal with its shortfall', () => {
    const directory = mkdtempSync(join(tmpdir(), 'build-storage-capacity-'));
    directories.push(directory);
    const report = join(directory, 'storage.json');
    writeFileSync(report, '{}');
    const storage = new BuildStorage(
      join(directory, 'owned'),
      report,
      { estimateBytes: 8 * GiB, reserveBytes: 2 * GiB, reserveInodes: 1000 },
      () => ({ availableBytes: 3 * GiB, freeInodes: 100_000 }),
    );
    const shortfalls: number[] = [];
    storage.setCapacityDescriber((shortfall) => {
      shortfalls.push(shortfall);
      return ' Data volume breakdown is not yet complete.';
    });
    let message = '';
    try {
      storage.acquire();
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/admission rejected.*breakdown is not yet complete/su);
    // The shortfall is what the refusal itself names as missing.
    const [, available, growth, reserve] =
      /available (\d+) GiB.*requires (\d+) GiB estimated growth plus (\d+) GiB reserve/su.exec(
        message,
      )!;
    expect(shortfalls).toEqual([(Number(growth) + Number(reserve) - Number(available)) * GiB]);
  });
});

it('resumes across repeated restarts without recounting hardlinks or the checkpoint', async () => {
  const { root } = fixture();
  const baseline = new DataVolumeUsage({ root });
  await baseline.runOnce();
  writeFileSync(join(root, 'session-storage-cycle.json'), '{}');
  let result;
  for (let i = 0; i < 100; i++) {
    const scan = new DataVolumeUsage({ root, persist: true, entryBudget: 3, continueAfterMs: 0 });
    await Promise.all([scan.runOnce(), scan.runOnce()]);
    await scan.stop();
    result = scan.diagnostics().complete;
    if (result) break;
  }
  expect(result?.categories).toEqual(baseline.diagnostics().complete?.categories);
  expect(result?.sharedBytes).toEqual(baseline.diagnostics().complete?.sharedBytes);
});
it.each(['corrupt', 'symlink', 'future'] as const)(
  'rejects a %s volume checkpoint',
  async (kind) => {
    const { root, outside } = fixture();
    const file = join(root, 'volume-scan.json');
    if (kind === 'symlink') symlinkSync(join(outside, 'huge.bin'), file);
    else writeFileSync(file, kind === 'future' ? '{"version":99}' : '{');
    const scan = new DataVolumeUsage({ root, persist: true, entryBudget: 1, continueAfterMs: 0 });
    await scan.runOnce();
    expect(scan.diagnostics().checkpointIssue).toBe('invalid');
    expect(scan.progress()?.entries).toBe(1);
    expect((await lstat(join(outside, 'huge.bin'))).size).toBe(1024 * 1024);
    const reason = { corrupt: 'syntax', symlink: 'ELOOP', future: 'schema' }[kind];
    expect(scan.diagnostics().checkpointProblem).toMatchObject({ kind: 'restore', reason });
    // The cause outlives the pass that saw it; the validity flag does not.
    await scan.runOnce();
    expect(scan.diagnostics().checkpointIssue).toBeUndefined();
    expect(scan.diagnostics().checkpointProblem).toMatchObject({ kind: 'restore', reason });
    expect(scan.diagnostics().checkpointWrittenAt).toEqual(expect.any(String));
  },
);
it('names an oversized volume checkpoint as such', async () => {
  const { root } = fixture();
  const { truncate } = await import('node:fs/promises');
  writeFileSync(join(root, 'volume-scan.json'), '');
  await truncate(join(root, 'volume-scan.json'), 16 * 1024 * 1024 + 1);
  const scan = new DataVolumeUsage({ root, persist: true, entryBudget: 1, continueAfterMs: 0 });
  await scan.runOnce();
  expect(scan.diagnostics().checkpointProblem).toMatchObject({
    kind: 'restore',
    reason: 'oversized',
  });
});
it.each(['directory', 'fifo'] as const)(
  'names a %s volume checkpoint as not a file',
  async (kind) => {
    const { root } = fixture();
    const file = join(root, 'volume-scan.json');
    if (kind === 'directory') mkdirSync(file);
    else execFileSync('mkfifo', [file]);
    const { restoreVolume, CheckpointNotFileError } = await import('./data-volume-checkpoint.js');
    await expect(restoreVolume(root, {} as never, 1)).rejects.toBeInstanceOf(
      CheckpointNotFileError,
    );
  },
);

it.each([
  ['a FIFO', 'not-file'],
  ['an inconsistent checkpoint', 'inconsistent'],
] as const)('reports %s as %s when restoring', async (kind, reason) => {
  const { root } = fixture();
  const file = join(root, 'volume-scan.json');
  if (reason === 'not-file') execFileSync('mkfifo', [file]);
  else {
    await new DataVolumeUsage({
      root,
      persist: true,
      entryBudget: 4,
      continueAfterMs: 0,
    }).runOnce();
    const saved = JSON.parse(await readFile(file, 'utf8')) as { entries: number };
    writeFileSync(file, JSON.stringify({ ...saved, entries: 0 }));
  }
  const scan = new DataVolumeUsage({ root, persist: true, entryBudget: 1, continueAfterMs: 0 });
  await scan.runOnce();
  expect(scan.diagnostics().checkpointIssue).toBe('invalid');
  expect(scan.diagnostics().checkpointProblem).toMatchObject({ kind: 'restore', reason });
});
it('rejects a checkpoint copied to another volume root', async () => {
  const { root } = fixture();
  const other = fixture().root;
  const scan = new DataVolumeUsage({ root, persist: true, entryBudget: 4, continueAfterMs: 0 });
  await scan.runOnce();
  const { copyFile } = await import('node:fs/promises');
  await copyFile(join(root, 'volume-scan.json'), join(other, 'volume-scan.json'));
  const next = new DataVolumeUsage({
    root: other,
    persist: true,
    entryBudget: 1,
    continueAfterMs: 0,
  });
  await next.runOnce();
  expect(next.progress()?.entries).toBe(1);
  expect(next.diagnostics().checkpointIssue).toBe('invalid');
  expect(next.diagnostics().checkpointProblem).toMatchObject({
    kind: 'root-changed',
    reason: expect.stringContaining('inode'),
  });
});
it('keeps the previous checkpoint across an interrupted write and permits rollback', async () => {
  const { root } = fixture();
  const options = { root, persist: true, entryBudget: 2, continueAfterMs: 0 };
  await new DataVolumeUsage(options).runOnce();
  writeFileSync(join(root, 'volume-scan.json.123.tmp'), '{');
  const next = new DataVolumeUsage(options);
  await next.runOnce();
  expect(next.progress()?.entries).toBe(4);
  expect(next.diagnostics().checkpointBytes).toBeGreaterThan(0);
  const old = new DataVolumeUsage({ root });
  await old.runOnce();
  expect(old.diagnostics().complete).toBeTruthy();
});
it('discards only the failed write and clears the fault after recovery', async () => {
  const { root } = fixture();
  const file = join(root, 'volume-scan.json');
  mkdirSync(file);
  const scan = new DataVolumeUsage({ root, persist: true, entryBudget: 2, continueAfterMs: 0 });
  await scan.runOnce();
  expect(scan.diagnostics().checkpointIssue).toBe('write');
  expect(scan.diagnostics().checkpointProblem?.kind).toBe('write');
  expect(scan.diagnostics().checkpointWrittenAt).toBeUndefined();
  expect(readdirSync(root).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  rmSync(file, { recursive: true });
  await scan.runOnce();
  expect(scan.diagnostics().checkpointIssue).toBeUndefined();
  expect(scan.diagnostics().checkpointProblem?.kind).toBe('write');
  expect(scan.diagnostics().checkpointWrittenAt).toEqual(expect.any(String));
});

it('matches owner directories, caps each ranking and keeps one hardlink allocation across restarts', async () => {
  const { root } = fixture();
  for (let i = 0; i < 24; i++) {
    const path = join(root, 'runners', 'id', 'package-cache', 'sensitive-' + i);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.alloc((i + 1) * 4096));
  }
  const options = {
    root,
    listProjects: async () => [{ id: 'id', owner: 'o', repo: 'r', cloneDir: 'p' }],
    persist: true,
    continueAfterMs: 0,
  };
  const scan = new DataVolumeUsage(options);
  await scan.runOnce();
  const summary = scan.lastComplete!.attribution!;
  expect(summary.projects).toHaveLength(1);
  expect(summary.projects[0]?.categories.dependencies).toBe(
    scan.lastComplete!.categories.dependencies,
  );
  expect(summary.projects[0]?.categories.packageCache).toBeGreaterThan(0);
  expect(summary.largest.filter((row) => row.category === 'packageCache')).toHaveLength(20);
  expect(
    summary.largest.some((row) => row.category === 'preservedDependencies' && row.bytes >= 65536),
  ).toBe(true);
  expect(summary.omittedObjects).toBeGreaterThanOrEqual(4);
  expect(summary.largest.reduce((n, row) => n + row.linkedBytes, 0)).toBe(65536);
  expect(summary.unassignedBytes + summary.projects[0]!.bytes).toBe(
    Object.values(scan.lastComplete!.categories).reduce((a, b) => a + b, 0),
  );
  expect(JSON.stringify(summary)).not.toContain('sensitive-');
  writeFileSync(join(root, 'storage-history.json'), 'test');
  let result;
  for (let i = 0; i < 30; i++) {
    const next = new DataVolumeUsage({ ...options, entryBudget: 9 });
    await next.runOnce();
    result = next.lastComplete;
    if (result) break;
  }
  expect(result?.attribution).toEqual(summary);
});
it('does not assign ambiguous workspaces to a project', async () => {
  const { root } = fixture();
  const scan = new DataVolumeUsage({
    root,
    listProjects: async () =>
      ['id1', 'id2'].map((id) => ({ id, owner: 'o', repo: 'r', cloneDir: 'p' })),
  });
  await scan.runOnce();
  expect(scan.lastComplete?.attribution?.projects).toEqual([]);
  expect(scan.lastComplete?.attribution?.unassignedEntries).toBeGreaterThan(0);
});
it('preserves accounting if project lookup and history fail', async () => {
  const { root } = fixture();
  const scan = new DataVolumeUsage({
    root,
    listProjects: async () => {
      throw new Error('offline');
    },
  });
  scan.onPass = () => {
    throw new Error('unavailable');
  };
  await scan.runOnce();
  expect(scan.lastComplete?.attribution?.complete).toBe(false);
  expect(scan.lastComplete?.attribution?.unassignedBytes).toBe(du(root));
});
it('preserves the last usable volume checkpoint when the next is oversized', async () => {
  const { root } = fixture();
  const scan = new DataVolumeUsage({ root, persist: true, entryBudget: 1, continueAfterMs: 0 });
  await scan.runOnce();
  const { saveVolume, volumeFile } = await import('./data-volume-checkpoint.js');
  const { readFile } = await import('node:fs/promises');
  const before = await readFile(join(root, volumeFile), 'utf8');
  await expect(
    saveVolume(root, {
      unknown: new Map(),
      stack: [{ names: new Array(250001) }],
    } as unknown as import('./data-volume-usage.js').Round),
  ).rejects.toThrow('capacity');
  expect(await readFile(join(root, volumeFile), 'utf8')).toBe(before);
});
it('does not let stalled ownership prevent volume progress or spawn repeated lookups', async () => {
  const { root } = fixture();
  const listProjects = vi.fn(() => new Promise<never>(() => {}));
  const scan = new DataVolumeUsage({
    root,
    listProjects,
    timeBudgetMs: 100,
    entryBudget: 2,
    continueAfterMs: 0,
  });
  await scan.runOnce();
  await scan.runOnce();
  await scan.stop();
  expect(scan.progress()?.entries).toBe(4);
  expect(listProjects).toHaveBeenCalledOnce();
});
it('marks undecodable entries as missing instead of counting a replacement filename twice', async () => {
  const { root } = fixture();
  writeFileSync(Buffer.concat([Buffer.from(root + '/'), Buffer.from([255])]), 'bad');
  writeFileSync(join(root, '\ufffd'), 'valid');
  const usage = new DataVolumeUsage({ root });
  await usage.runOnce();
  expect(usage.lastComplete?.unreadable).toBe(1);
});
it('refuses a directory replaced with an outside link after discovery', async () => {
  const { root, outside } = fixture();
  const dir = join(root, '000first');
  mkdirSync(dir);
  let swapped = false;
  const usage = new DataVolumeUsage({
    root,
    persist: true,
    continueAfterMs: 0,
    entryBudget: 1,
    lstat: (async (path: string) => {
      const stat = await lstat(path);
      if (path === dir && !swapped) {
        swapped = true;
        rmSync(dir, { recursive: true });
        symlinkSync(outside, dir);
      }
      return stat;
    }) as typeof lstat,
  });
  await usage.runOnce();
  expect(swapped).toBe(true);
  const { readFile } = await import('node:fs/promises');
  expect(await readFile(join(root, 'volume-scan.json'), 'utf8')).not.toContain('huge.bin');
});
it.runIf(process.platform === 'linux')(
  'resumes nested directories beyond the absolute path limit',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'deep-volume-'));
    const { openSync, closeSync, rmdirSync, unlinkSync } = await import('node:fs');
    const dirs = [openSync(root, 'r')];
    const child = (fd: number) => '/proc/self/fd/' + fd + '/' + 'x'.repeat(220);
    try {
      for (let depth = 0; depth < 20; depth++) {
        const path = child(dirs.at(-1)!);
        mkdirSync(path);
        dirs.push(openSync(path, 'r'));
      }
      writeFileSync(child(dirs.at(-1)!), Buffer.alloc(4096, 1));
      const opts = { root, persist: true, continueAfterMs: 0, entryBudget: 20 };
      await new DataVolumeUsage(opts).runOnce();
      const resumed = new DataVolumeUsage(opts);
      await resumed.runOnce();
      expect(resumed.lastComplete).toMatchObject({ entries: 21, unreadable: 0 });
    } finally {
      try {
        unlinkSync(child(dirs.at(-1)!));
      } catch {
        /* fixture setup failed */
      }
      while (dirs.length > 1) {
        closeSync(dirs.pop()!);
        rmdirSync(child(dirs.at(-1)!));
      }
      closeSync(dirs[0]!);
      rmSync(root, { recursive: true, force: true });
    }
  },
);
it('accounts for checkpoint-named directories and bounds active directory descriptors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bounded-volume-'));
  directories.push(root);
  const dir = join(root, 'runner-cache-cycle.json');
  mkdirSync(join(dir, ...Array<string>(70).fill('x')), { recursive: true });
  writeFileSync(join(dir, 'payload'), Buffer.alloc(65536, 1));
  const usage = new DataVolumeUsage({ root, persist: true });
  await usage.runOnce();
  expect(usage.lastComplete?.unreadable).toBe(1);
  expect(usage.lastComplete?.unknownBytes).toBeGreaterThanOrEqual(65536);
});
it('restores a root cursor after separately accounted checkpoint files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-root-'));
  directories.push(root);
  for (const name of ['storage-history.json', 'z1', 'z2', 'z3'])
    writeFileSync(join(root, name), 'data');
  const options = { root, persist: true, entryBudget: 1, continueAfterMs: 0 };
  await new DataVolumeUsage(options).runOnce();
  const resumed = new DataVolumeUsage(options);
  await resumed.runOnce();
  expect(resumed.diagnostics().checkpointIssue).toBeUndefined();
  expect(resumed.progress()?.entries).toBe(2);
});
it('does not credit a checkpoint-named directory as skipped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'resume-folder-'));
  directories.push(root);
  mkdirSync(join(root, 'storage-history.json'));
  writeFileSync(join(root, 'z'), 'data');
  const options = { root, persist: true, entryBudget: 1, continueAfterMs: 0 };
  await new DataVolumeUsage(options).runOnce();
  const path = join(root, 'volume-scan.json');
  const saved = JSON.parse(await readFile(path, 'utf8')) as { entries: number };
  saved.entries = 0;
  writeFileSync(path, JSON.stringify(saved));
  const resumed = new DataVolumeUsage(options);
  await resumed.runOnce();
  expect(resumed.diagnostics().checkpointIssue).toBe('invalid');
});

describe('quiet continuation', () => {
  const MINUTE = 60_000;
  type Signal = {
    busy?: 'build' | 'start';
    quiet: boolean;
    pressure?: 'cpu' | 'event-loop' | 'unknown';
  };
  const signals = (state: Signal) => ({
    settle: () => undefined,
    // Pressure while a quiet run works; the scan's own load reports none.
    watch: () => ({ pressure: () => state.pressure, stop: () => undefined }),
    busy: () => state.busy,
    check: () =>
      state.busy
        ? ({ quiet: false, reason: state.busy } as const)
        : state.quiet
          ? ({ quiet: true } as const)
          : ({ quiet: false, reason: 'cpu' } as const),
  });
  const flight = (scan: DataVolumeUsage) =>
    (scan as unknown as { flight?: Promise<void> }).flight ?? Promise.resolve();
  /** Advances the simulated clock minute by minute, letting every run finish. */
  async function advance(scan: DataVolumeUsage, minutes: number) {
    for (let i = 0; i < minutes; i++) {
      await vi.advanceTimersByTimeAsync(MINUTE);
      await flight(scan);
    }
  }
  afterEach(() => {
    vi.useRealTimers();
  });

  it('measures only eligible pauses and releases monitors on replacement, check and stop', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { root } = fixture();
    const disable = vi.fn();
    const measure = vi.fn(() => ({ active: 43, idle: 57, utilization: 0.43 }));
    let building = true;
    const load = new MaintenanceLoad({
      builds: () => building,
      inFlight: () => [],
      cpus: () => 4,
      loadavg: () => [1],
      eventLoop: measure,
      delayMonitor: () => ({
        enable: () => true,
        disable,
        reset: () => undefined,
        count: 100,
        percentile: () => 21e6,
      }),
    });
    const scan = new DataVolumeUsage({ root, entryBudget: 1, load });
    await scan.runOnce();
    expect(measure).not.toHaveBeenCalled();
    building = false;
    await scan.runOnce();
    expect(measure).toHaveBeenCalledTimes(1);
    await scan.runOnce();
    expect(disable).toHaveBeenCalledTimes(1);
    await advance(scan, 4);
    expect(measure).toHaveBeenCalledTimes(2);
    await advance(scan, 1);
    // The pause monitor and the separate in-run pressure monitor both stop.
    expect(disable).toHaveBeenCalledTimes(3);
    expect(scan.diagnostics().schedule.eventLoop).toEqual({
      utilizationLimit: 0.6,
      p95LimitMs: 100,
      lastPause: { utilization: 0.43, p95Ms: 21, measuredAt: new Date().toISOString() },
    });
    await scan.stop();
    expect(disable).toHaveBeenCalledTimes(4);
  });

  it('continues after five quiet minutes and at least doubles entries per hour with identical totals', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { root } = fixture();
    // Large enough that neither schedule finishes within the measured hour.
    mkdirSync(join(root, 'workspaces/p/.verity-sessions/s/node_modules/many'));
    for (let i = 0; i < 100; i++)
      writeFileSync(join(root, 'workspaces/p/.verity-sessions/s/node_modules/many', `f${i}`), 'x');
    const results = [];
    for (const state of [undefined, { quiet: true }]) {
      const scan = new DataVolumeUsage({
        root,
        entryBudget: 3,
        ...(state ? { load: signals(state) } : {}),
      });
      let runs = 0;
      scan.onPass = () => runs++;
      await scan.runOnce();
      // The hour after the first run, measured as counted entries, not runs.
      const before = scan.progress()!.entries;
      runs = 0;
      await advance(scan, 60);
      expect(scan.lastComplete).toBeUndefined();
      const perHour = scan.progress()!.entries - before;
      const hourRuns = runs;
      while (!scan.lastComplete) await advance(scan, 15);
      await scan.stop();
      results.push({ perHour, hourRuns, complete: scan.lastComplete });
    }
    const [regular, quiet] = results;
    expect(regular!.hourRuns).toBe(4);
    expect(quiet!.hourRuns).toBe(12);
    expect(regular!.perHour).toBe(12);
    expect(quiet!.perHour).toBe(36);
    expect(quiet!.complete.categories).toEqual(regular!.complete.categories);
    expect(quiet!.complete.sharedBytes).toEqual(regular!.complete.sharedBytes);
    expect(quiet!.complete.entries).toEqual(regular!.complete.entries);
  });

  it.each([
    ['a failing signal', 'unknown'],
    ['a build', 'build'],
  ] as const)('pauses a quiet run at its next safe point on %s', async (_, reason) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { root } = fixture();
    const load = signals({ quiet: true });
    let failing = false;
    const scan = new DataVolumeUsage({
      root,
      entryBudget: 3,
      load: {
        ...load,
        busy: () => {
          if (!failing) return undefined;
          if (reason === 'unknown') return 'unknown';
          return 'build';
        },
      },
    });
    await scan.runOnce();
    failing = true;
    await advance(scan, 5);
    expect(scan.progress()?.entries).toBe(3);
    expect(scan.diagnostics().schedule).toMatchObject({
      mode: 'regular',
      reason: 'interrupted',
      lastRun: { entries: 0, stop: 'interrupted' },
    });
    await scan.stop();
  });

  it.each(['cpu', 'event-loop', 'unknown'] as const)(
    'pauses a quiet run on %s pressure and keeps the round for the regular run',
    async (pressure) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const { root } = fixture();
      const state: Signal = { quiet: true };
      const options = { root, persist: true, entryBudget: 3 };
      const scan = new DataVolumeUsage({ ...options, load: signals(state) });
      // The scan's own load during the first quiet run is no pressure.
      await scan.runOnce();
      await advance(scan, 5);
      expect(scan.diagnostics().schedule).toMatchObject({
        mode: 'quiet',
        lastRun: { entries: 3, stop: 'budget' },
      });
      const started = scan.progress()!.startedAt;
      state.pressure = pressure;
      await advance(scan, 5);
      expect(scan.progress()).toEqual({ startedAt: started, entries: 6 });
      expect(scan.diagnostics().schedule).toMatchObject({
        mode: 'regular',
        reason: 'interrupted',
        lastRun: { entries: 0, stop: 'interrupted', cause: pressure },
      });
      // Regular runs neither watch pressure nor count anything twice.
      await advance(scan, 14);
      expect(scan.progress()?.entries).toBe(6);
      await advance(scan, 1);
      expect(scan.progress()).toEqual({ startedAt: started, entries: 9 });
      expect(scan.diagnostics().schedule.lastRun).toMatchObject({ entries: 3, stop: 'budget' });
      await scan.stop();
      const resumed = new DataVolumeUsage(options);
      await resumed.runOnce();
      expect(resumed.progress()).toEqual({ startedAt: started, entries: 12 });
      await resumed.stop();
    },
  );

  it('watches pressure only in quiet runs and stops watching when each ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { root } = fixture();
    const state: Signal = { quiet: true };
    const load = signals(state);
    let started = 0;
    let stopped = 0;
    const scan = new DataVolumeUsage({
      root,
      entryBudget: 3,
      load: {
        ...load,
        watch: () => {
          started++;
          return { pressure: () => state.pressure, stop: () => void stopped++ };
        },
      },
    });
    // A run the maintenance pass starts is a regular one.
    await scan.runOnce();
    expect(started).toBe(0);
    await advance(scan, 5);
    expect({ started, stopped }).toEqual({ started: 1, stopped: 1 });
    state.pressure = 'event-loop';
    await advance(scan, 5);
    expect({ started, stopped }).toEqual({ started: 2, stopped: 2 });
    // The regular run after the pause is not watched.
    await advance(scan, 15);
    expect(scan.progress()?.entries).toBe(9);
    expect({ started, stopped }).toEqual({ started: 2, stopped: 2 });
    await scan.stop();
  });

  it('returns from quiet to regular spacing on the same checkpointed round', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { root } = fixture();
    const state: Signal = { quiet: true };
    const options = { root, persist: true, entryBudget: 3 };
    const scan = new DataVolumeUsage({ ...options, load: signals(state) });
    await scan.runOnce();
    const started = scan.progress()!.startedAt;
    await advance(scan, 5);
    expect(scan.progress()).toEqual({ startedAt: started, entries: 6 });
    state.quiet = false;
    await advance(scan, 5);
    expect(scan.diagnostics().schedule).toMatchObject({ mode: 'regular', reason: 'load-cpu' });
    await advance(scan, 10);
    expect(scan.progress()).toEqual({ startedAt: started, entries: 9 });
    await scan.stop();
    const saved = JSON.parse(await readFile(join(root, 'volume-scan.json'), 'utf8')) as {
      startedAt: number;
      entries: number;
    };
    expect({ startedAt: new Date(saved.startedAt).toISOString(), entries: saved.entries }).toEqual({
      startedAt: started,
      entries: 9,
    });
    const resumed = new DataVolumeUsage(options);
    await resumed.runOnce();
    expect(resumed.progress()).toEqual({ startedAt: started, entries: 12 });
    await resumed.stop();
  });

  it('reports the quiet schedule with its last run, and the regular one with a reason', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { root } = fixture();
    const state: Signal = { quiet: true };
    const load = signals(state);
    const check = vi.fn(load.check);
    const scan = new DataVolumeUsage({ root, entryBudget: 3, load: { ...load, check } });
    await scan.runOnce();
    // CPU and event loop are not judged over the run's own work.
    expect(check).not.toHaveBeenCalled();
    const quiet = scan.diagnostics().schedule;
    expect(quiet).toMatchObject({
      mode: 'quiet',
      nextAt: new Date(Date.now() + 5 * MINUTE).toISOString(),
      lastRun: { entries: 3, stop: 'budget' },
    });
    expect(quiet.reason).toBeUndefined();
    // History records the latest the run is due, which a fallback still meets.
    expect(scan.historySample(Date.now()).delay).toBe(15 * MINUTE);
    state.quiet = false;
    await advance(scan, 5);
    expect(scan.diagnostics().schedule).toMatchObject({ mode: 'regular', reason: 'load-cpu' });
    expect(scan.historySample(Date.now()).delay).toBe(15 * MINUTE);
    await scan.stop();
  });

  it('keeps the regular spacing and the checkpoint without load signals', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { root } = fixture();
    const options = { root, persist: true, entryBudget: 3 };
    const scan = new DataVolumeUsage(options);
    await scan.runOnce();
    expect(scan.diagnostics().schedule).toMatchObject({ mode: 'regular', reason: 'no-signal' });
    await advance(scan, 14);
    expect(scan.progress()?.entries).toBe(3);
    await advance(scan, 1);
    expect(scan.progress()?.entries).toBe(6);
    await scan.stop();
    // A Server with signals resumes the saved round rather than starting over.
    const resumed = new DataVolumeUsage({ ...options, load: signals({ quiet: true }) });
    await resumed.runOnce();
    expect(resumed.progress()?.entries).toBe(9);
    expect(resumed.diagnostics().schedule.mode).toBe('quiet');
    await resumed.stop();
  });

  it('waits out the regular spacing when load returns during the pause', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { root } = fixture();
    const state: Signal = { quiet: true };
    const scan = new DataVolumeUsage({ root, entryBudget: 3, load: signals(state) });
    await scan.runOnce();
    state.busy = 'build';
    await advance(scan, 5);
    expect(scan.progress()?.entries).toBe(3);
    expect(scan.diagnostics().schedule).toMatchObject({ mode: 'regular', reason: 'load-build' });
    await advance(scan, 9);
    expect(scan.progress()?.entries).toBe(3);
    await advance(scan, 1);
    expect(scan.progress()?.entries).toBe(6);
    await scan.stop();
  });

  it.each(['start', 'build'] as const)(
    'yields a quiet run to %s at its next entry and falls back',
    async (cause) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const { root } = fixture();
      const state: Signal = { quiet: true };
      const load = signals(state);
      let busy = false;
      const scan = new DataVolumeUsage({
        root,
        entryBudget: 3,
        // Quiet when the pause ends, busy at the run's first safe point.
        load: { ...load, busy: () => (busy ? cause : undefined) },
      });
      await scan.runOnce();
      busy = true;
      await advance(scan, 5);
      expect(scan.progress()?.entries).toBe(3);
      expect(scan.diagnostics().schedule).toMatchObject({
        mode: 'regular',
        reason: 'interrupted',
        lastRun: { entries: 0, stop: 'interrupted', cause },
      });
      expect(scan.lastComplete).toBeUndefined();
      await scan.stop();
    },
  );

  it('never overlaps runs and keeps an interrupted round partial', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { root } = fixture();
    const scan = new DataVolumeUsage({ root, entryBudget: 3, load: signals({ quiet: true }) });
    const first = scan.runOnce();
    expect(scan.runOnce()).toBe(first);
    await first;
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    const timed = flight(scan);
    expect(scan.runOnce()).toBe(timed);
    await timed;
    expect(scan.progress()?.entries).toBe(6);
    expect(scan.lastComplete).toBeUndefined();
    await scan.stop();
  });

  it('falls back to the regular spacing after a failed run', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { root } = fixture();
    const scan = new DataVolumeUsage({ root, entryBudget: 3, load: signals({ quiet: true }) });
    await scan.runOnce();
    rmSync(root, { recursive: true });
    await advance(scan, 5);
    expect(scan.lastPassFailed).toBe(true);
    // The round restarts on the next maintenance pass; no early retry is scheduled.
    expect(scan.diagnostics().schedule).toMatchObject({
      nextAt: null,
      lastRun: { stop: 'failed' },
    });
    await scan.stop();
  });
});
