import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { reclaimPreservedDependencies } from './preserved-dependencies.js';
import {
  UNPROVEN_RETENTION_MS,
  describeHold,
  removalLog,
  removeUnproven,
  retentionEnd,
  withoutRetentionDate,
  writeRemovalLog,
  type UnprovenHold,
} from './unproven-dependencies.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true });
});
const DAY = 86_400_000;
const signal = new AbortController().signal;

async function trees() {
  const root = await mkdtemp(join(tmpdir(), 'unproven-'));
  roots.push(root);
  const tree = join(root, 'tree');
  const reference = join(root, 'reference');
  for (const base of [tree, reference]) {
    await mkdir(join(base, 'dep'), { recursive: true });
    await writeFile(join(base, 'dep', 'index.js'), 'same');
  }
  await writeFile(join(tree, 'dep', 'patch.js'), 'local edit');
  await writeFile(join(reference, 'dep', 'index.js'), 'longer reference');
  await writeFile(join(reference, 'dep', 'new.js'), 'only there');
  const logs = join(root, 'logs');
  const removal = {
    kind: 'preserved-copy' as const,
    tree,
    identity: null,
    reason: 'original gone',
    since: Date.now(),
    reference,
  };
  return { root, tree, reference, logs, removal };
}

it('keeps a tree until both its first sighting and its last change pass the retention', async () => {
  const f = await trees();
  const later = Date.now() + UNPROVEN_RETENTION_MS + DAY;
  // Sighted just now: the window starts at the sighting, never earlier.
  expect(await removeUnproven(f.root, f.logs, f.removal, Date.now(), signal, false)).toBe(
    undefined,
  );
  // Sighted long ago, but changed within the window: a tree in use stays.
  const recent = { ...f.removal, since: Date.now() - UNPROVEN_RETENTION_MS - DAY };
  expect(await removeUnproven(f.root, f.logs, recent, Date.now(), signal, false)).toBe(undefined);
  // Without a log directory nothing is removed, however old.
  expect(await removeUnproven(f.root, undefined, f.removal, later, signal, false)).toBe(undefined);
  expect(existsSync(f.tree)).toBe(true);
  expect(existsSync(f.logs)).toBe(false);
});

it('names the clock that holds a tree and when its retention ends', async () => {
  const f = await trees();
  const holds: UnprovenHold[] = [];
  const now = Date.now();
  const note = (hold: UnprovenHold) => holds.push(hold);
  await removeUnproven(f.root, f.logs, f.removal, now, signal, false, undefined, note);
  const recent = { ...f.removal, since: now - UNPROVEN_RETENTION_MS - DAY };
  await removeUnproven(f.root, f.logs, recent, now, signal, false, undefined, note);
  await removeUnproven(f.root, undefined, f.removal, now, signal, false, undefined, note);
  expect(holds[0]).toEqual({ clock: 'first-seen', until: f.removal.since + UNPROVEN_RETENTION_MS });
  // Written moments ago: the last change, not the sighting, holds it now.
  expect(holds[1]).toMatchObject({ clock: 'last-change' });
  const change = (holds[1] as { until: number }).until - UNPROVEN_RETENTION_MS;
  expect(change).toBeGreaterThan(now - 60_000);
  expect(change).toBeLessThanOrEqual(now + 1000);
  expect(holds[2]).toEqual({ clock: 'no-log' });
  expect(existsSync(f.tree)).toBe(true);
});

it('reads a retention end back and groups texts without it', () => {
  const until = Date.parse('2027-01-05T10:00:00.000Z');
  const a = 'Original gone' + describeHold({ clock: 'last-change', until });
  const b = 'Original gone' + describeHold({ clock: 'last-change', until: until + DAY });
  expect(a).toBe('Original gone; retention ends 2027-01-05T10:00:00.000Z (last-change)');
  expect(retentionEnd(a)).toBe('2027-01-05T10:00:00.000Z');
  expect(withoutRetentionDate(a)).toBe(withoutRetentionDate(b));
  expect(withoutRetentionDate(a)).toBe('Original gone; retention pending (last-change)');
  expect(retentionEnd('Original gone; removal log unavailable, retained')).toBeUndefined();
  expect(describeHold(undefined)).toBe('');
});

it('logs every difference from the nearest inventory before it removes the tree', async () => {
  const f = await trees();
  const later = Date.now() + UNPROVEN_RETENTION_MS + DAY;
  const dry = await removeUnproven(f.root, f.logs, f.removal, later, signal, true);
  expect(dry).toMatchObject({ log: null });
  expect(existsSync(f.tree)).toBe(true);
  const removed = await removeUnproven(f.root, f.logs, f.removal, later, signal, false);
  expect(removed!.bytes).toBeGreaterThan(0);
  expect(existsSync(f.tree)).toBe(false);
  const log = removalLog.parse(JSON.parse(await readFile(join(f.logs, removed!.log!), 'utf8')));
  expect(log).toMatchObject({
    path: 'tree',
    reference: 'reference',
    comparison: 'type-and-size',
    deviations: { onlyLocal: 1, onlyReference: 1, differs: 1 },
  });
  expect(log.deviations.samples.map((s) => [s.path, s.change])).toEqual(
    expect.arrayContaining([
      ['dep/patch.js', 'only-local'],
      ['dep/new.js', 'only-reference'],
      ['dep/index.js', 'differs'],
    ]),
  );
});

it('keeps the tree and writes no log when the final confirmation fails', async () => {
  const f = await trees();
  const later = Date.now() + UNPROVEN_RETENTION_MS + DAY;
  await expect(
    removeUnproven(f.root, f.logs, f.removal, later, signal, false, async () => {
      throw new Error('Session became active');
    }),
  ).rejects.toThrow('Session became active');
  expect(existsSync(f.tree)).toBe(true);
  expect(existsSync(f.logs)).toBe(false);
});

it('never replaces an earlier log', async () => {
  const f = await trees();
  const log = {
    version: 1 as const,
    kind: 'idle-installation' as const,
    path: 'x',
    identity: null,
    reason: 'r',
    unchangedSince: new Date(0).toISOString(),
    removedAt: new Date(DAY).toISOString(),
    files: 0,
    allocatedBytes: 0,
    exclusiveBytes: 0,
    reference: null,
    comparison: 'no-reference' as const,
    deviations: { onlyLocal: 0, onlyLocalBytes: 0, onlyReference: 0, differs: 0, samples: [] },
  };
  // Two removals in the same sweep with the same relative path both keep a log.
  const first = await writeRemovalLog(f.logs, log);
  const second = await writeRemovalLog(f.logs, log);
  expect(first).not.toBe(second);
  expect((await readdir(f.logs)).sort()).toEqual([first, second].sort());
});

async function preserved(ownOriginal: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'unproven-preserved-'));
  roots.push(root);
  const gitDir = join(root, '.git', 'worktrees', 'session');
  const identity = 'a'.repeat(64);
  const copy = join(
    gitDir,
    'verity-dependencies-preserved',
    '11111111-1111-4111-8111-111111111111',
  );
  await mkdir(join(copy, 'package'), { recursive: true });
  await writeFile(join(copy, 'package', 'file.js'), 'edited in the copy');
  await writeFile(join(copy, '.verity-install.json'), JSON.stringify({ identity }));
  if (ownOriginal) {
    const central = join(root, '.git', 'verity-dependencies', identity, 'node_modules');
    await mkdir(join(central, 'package'), { recursive: true });
    await writeFile(join(central, 'package', 'file.js'), 'baseline');
    await writeFile(join(central, '.verity-install.json'), JSON.stringify({ identity }));
  }
  const recoveryAssessment: import('./recovery-witness.js').RecoveryResults = {
    rows: [],
    truncated: false,
  };
  const report = {
    recoveryAssessment,
    blockers: [] as { path: string; reason: string }[],
    comparedDependencyBytes: 0,
    dependenciesRemoved: [] as string[],
  };
  const logs = join(root, 'logs');
  const pass = (now: number) =>
    reclaimPreservedDependencies(root, gitDir, report, signal, now, false, undefined, logs);
  return { root, copy, report, logs, pass };
}

it('removes a preserved copy whose original is gone only after the retention', async () => {
  const f = await preserved(false);
  await f.pass(Date.now());
  expect(existsSync(f.copy)).toBe(true);
  const { recoveryInspector } = await import('./dependency-proof.js');
  await recoveryInspector(
    undefined,
    f.root,
    join(f.root, '.verity-sessions', 'session'),
    signal,
    f.report,
  )(f.copy);
  expect(f.report.recoveryAssessment.rows).toHaveLength(1);
  // The first sighting is journaled, so a restart does not reset the window.
  await f.pass(Date.now() + UNPROVEN_RETENTION_MS + DAY);
  expect(existsSync(f.copy), JSON.stringify(f.report.blockers)).toBe(false);
  expect(f.report.dependenciesRemoved).toContain(f.copy);
  expect(f.report.recoveryAssessment.rows).toHaveLength(0);
  const [name] = await readdir(f.logs);
  expect(JSON.parse(await readFile(join(f.logs, name!), 'utf8'))).toMatchObject({
    kind: 'preserved-copy',
    identity: 'a'.repeat(64),
  });
});

it('keeps a preserved copy that differs from its existing original, however old', async () => {
  const f = await preserved(true);
  await f.pass(Date.now());
  await f.pass(Date.now() + 10 * UNPROVEN_RETENTION_MS);
  expect(existsSync(f.copy)).toBe(true);
  expect(existsSync(f.logs)).toBe(false);
});

// An inventory that reappears, or an installation that became tracked, makes
// the ordinary comparison responsible again; the retention must not act.
it('keeps an idle installation whose comparison inputs changed', async () => {
  const { verifyMissingReference } = await import('./unproven-dependencies.js');
  const f = await trees();
  const later = Date.now() + UNPROVEN_RETENTION_MS + DAY;
  const { lstat } = await import('node:fs/promises');
  const stat = await lstat(f.tree);
  let changed = true;
  const tree = {
    root: f.root,
    logs: f.logs,
    modules: f.tree,
    identity: 'e'.repeat(64),
    idleSince: Date.now() - UNPROVEN_RETENTION_MS - DAY,
    reference: f.reference,
    now: later,
    signal,
    dryRun: false,
    rootStat: stat,
    confirm: async () => {},
    inputsChanged: async () => changed,
  };
  const report = { dependenciesRemoved: [] as string[], comparedDependencyBytes: 0 };
  await expect(verifyMissingReference(report, undefined, tree)).rejects.toThrow(
    'Dependency comparison inputs changed',
  );
  expect(existsSync(f.tree)).toBe(true);
  // The first sweep that sees the original missing only starts the window, and
  // daily sweeps keep it running.
  changed = false;
  const start = tree.now - UNPROVEN_RETENTION_MS - DAY;
  for (let day = 0; day <= 13; day++)
    await expect(
      verifyMissingReference(report, undefined, { ...tree, now: start + day * DAY }),
    ).rejects.toThrow('comparison unavailable');
  expect(existsSync(f.tree)).toBe(true);
  // The inputs turn stale only once confirmation runs: still kept.
  let calls = 0;
  const late = { ...tree, inputsChanged: async () => ++calls > 1 };
  await expect(verifyMissingReference(report, undefined, late)).rejects.toThrow('inputs changed');
  expect(existsSync(f.tree)).toBe(true);
  expect(await readdir(f.logs)).toEqual(['pending']);
  expect(await verifyMissingReference(report, undefined, tree)).toBe(undefined);
  expect(existsSync(f.tree)).toBe(false);
  // Freed bytes reach the cycle totals like any other removal.
  expect(report.comparedDependencyBytes).toBeGreaterThan(0);
  // The marker goes with the tree.
  expect(await readdir(join(f.logs, 'pending'))).toEqual([]);
});

// Only a proof that does not exist makes a tree unprovable; an unreadable proof
// store says nothing about the tree and must never lead to its removal.
it('keeps the tree when reading its proof fails for another reason', async () => {
  const { verifyMissingReference } = await import('./unproven-dependencies.js');
  const { lstat } = await import('node:fs/promises');
  const f = await trees();
  // A file where the proof directory should be: reading a proof fails with ENOTDIR.
  const blocked = join(f.root, 'proofs');
  await writeFile(blocked, 'not a directory');
  const tree = {
    root: f.root,
    logs: f.logs,
    modules: f.tree,
    identity: 'e'.repeat(64),
    idleSince: 1,
    reference: f.reference,
    now: Date.now() + 10 * UNPROVEN_RETENTION_MS,
    signal,
    dryRun: false,
    rootStat: await lstat(f.tree),
    confirm: async () => {},
    inputsChanged: async () => false,
  };
  const report = { dependenciesRemoved: [] as string[], comparedDependencyBytes: 0 };
  // Two sweeps a full retention apart: an unprovable tree would be gone by now.
  for (const now of [tree.now, tree.now + 2 * UNPROVEN_RETENTION_MS])
    await expect(
      verifyMissingReference(report, { mode: 'enforce', directory: blocked }, { ...tree, now }),
    ).rejects.toThrow('no matching trusted proof');
  expect(existsSync(f.tree)).toBe(true);
});

// A dry run or a sighting months ago must not let a later sweep delete at once.
it('starts the window afresh after a dry run or a gap in sightings', async () => {
  const { verifyMissingReference } = await import('./unproven-dependencies.js');
  const { lstat } = await import('node:fs/promises');
  const f = await trees();
  const tree = {
    root: f.root,
    logs: f.logs,
    modules: f.tree,
    identity: 'e'.repeat(64),
    idleSince: 1,
    reference: f.reference,
    now: Date.now(),
    signal,
    dryRun: true,
    rootStat: await lstat(f.tree),
    confirm: async () => {},
    inputsChanged: async () => false,
  };
  const report = { dependenciesRemoved: [] as string[], comparedDependencyBytes: 0 };
  await expect(verifyMissingReference(report, undefined, tree)).rejects.toThrow('unavailable');
  expect(existsSync(f.logs)).toBe(false);
  const live = { ...tree, dryRun: false };
  await expect(verifyMissingReference(report, undefined, live)).rejects.toThrow('unavailable');
  // Seen again only after the retention: the earlier sighting no longer counts.
  const later = { ...live, now: live.now + UNPROVEN_RETENTION_MS + DAY };
  await expect(verifyMissingReference(report, undefined, later)).rejects.toThrow('unavailable');
  expect(existsSync(f.tree)).toBe(true);
});
