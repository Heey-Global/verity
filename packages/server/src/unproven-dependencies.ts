import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { z } from 'zod';
import {
  proofExists,
  sampleUnresolved,
  usage,
  verifyProof,
  type InventoryObservation,
  type ProofConfig,
} from './dependency-proof.js';

/**
 * Dependency trees whose original installation can no longer be proven.
 *
 * A preserved recovery copy or an idle session's installation is normally
 * removed only after a byte comparison with the central inventory its receipt
 * names. When that inventory is gone and no trusted proof exists, nothing can
 * ever prove the tree redundant, so it used to stay forever and filled the
 * data volume. Such a tree is regenerable from the lockfile; what it may hold
 * beyond that is a local edit. After {@link UNPROVEN_RETENTION_MS} without any
 * change, the tree is removed, and before that a create-only log records how it
 * differs from the nearest available inventory, so an edit stays traceable.
 */
export const UNPROVEN_RETENTION_MS = 14 * 24 * 60 * 60_000;
/** A larger tree is not removed on this path; its scan would not be bounded. */
const MAX_ENTRIES = 400_000;
const MAX_SAMPLES = 200;
/** Logs beyond this count are pruned oldest first. */
const MAX_LOGS = 2000;

interface Entry {
  kind: 'file' | 'directory' | 'symlink' | 'other';
  size: number;
}
interface TreeScan {
  entries: Map<string, Entry>;
  files: number;
  allocatedBytes: number;
  /** Allocated bytes of files with no other name: what removal frees. */
  exclusiveBytes: number;
  newestChangeMs: number;
  rootKey: string;
}

/** Walks a tree without following links, bounded by entry count. */
async function scanTree(tree: string, signal: AbortSignal): Promise<TreeScan> {
  const root = await lstat(tree);
  if (!root.isDirectory()) throw new Error('Dependency tree is not a directory');
  const scan: TreeScan = {
    entries: new Map(),
    files: 0,
    allocatedBytes: 0,
    exclusiveBytes: 0,
    newestChangeMs: Math.max(root.ctimeMs, root.mtimeMs),
    rootKey: `${root.dev}:${root.ino}`,
  };
  const pending = [''];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    for (const entry of await readdir(join(tree, directory), { withFileTypes: true })) {
      signal.throwIfAborted();
      if (scan.entries.size >= MAX_ENTRIES) throw new Error('Dependency tree is too large to log');
      const name = directory === '' ? entry.name : `${directory}/${entry.name}`;
      const stat = await lstat(join(tree, name));
      scan.newestChangeMs = Math.max(scan.newestChangeMs, stat.ctimeMs, stat.mtimeMs);
      const kind = stat.isFile()
        ? 'file'
        : stat.isDirectory()
          ? 'directory'
          : stat.isSymbolicLink()
            ? 'symlink'
            : 'other';
      scan.entries.set(name, { kind, size: kind === 'file' ? stat.size : 0 });
      if (kind === 'directory') pending.push(name);
      if (kind === 'file') {
        scan.files++;
        scan.allocatedBytes += stat.blocks * 512;
        if (stat.nlink === 1) scan.exclusiveBytes += stat.blocks * 512;
      }
    }
  }
  return scan;
}

const sample = z.object({
  path: z.string(),
  change: z.enum(['only-local', 'only-reference', 'differs']),
  size: z.number().int().nonnegative().nullable(),
  referenceSize: z.number().int().nonnegative().nullable(),
});
export const removalLog = z.object({
  version: z.literal(1),
  kind: z.enum(['preserved-copy', 'idle-installation']),
  /** Relative to the project checkout. */
  path: z.string(),
  identity: z.string().nullable(),
  reason: z.string(),
  unchangedSince: z.iso.datetime(),
  removedAt: z.iso.datetime(),
  files: z.number().int().nonnegative(),
  allocatedBytes: z.number().int().nonnegative(),
  exclusiveBytes: z.number().int().nonnegative(),
  /** Relative to the project checkout, or null when no inventory was left. */
  reference: z.string().nullable(),
  comparison: z.enum(['type-and-size', 'no-reference']),
  deviations: z.object({
    onlyLocal: z.number().int().nonnegative(),
    onlyLocalBytes: z.number().int().nonnegative(),
    onlyReference: z.number().int().nonnegative(),
    differs: z.number().int().nonnegative(),
    samples: z.array(sample).max(MAX_SAMPLES),
  }),
});
export type RemovalLog = z.infer<typeof removalLog>;

/** Type and size comparison; equal sizes say nothing about equal bytes. */
function deviations(local: TreeScan, reference: TreeScan | undefined) {
  // Largest first, so a bounded sample names what mattered most.
  const ordered = [...local.entries].sort((a, b) => b[1].size - a[1].size);
  const result: RemovalLog['deviations'] = {
    onlyLocal: 0,
    onlyLocalBytes: 0,
    onlyReference: 0,
    differs: 0,
    samples: [],
  };
  const add = (entry: RemovalLog['deviations']['samples'][number]) => {
    if (result.samples.length < MAX_SAMPLES) result.samples.push(entry);
  };
  // Without an inventory every entry is local; the samples still name them.
  reference ??= { entries: new Map() } as unknown as TreeScan;
  for (const [path, entry] of ordered) {
    if (entry.kind === 'directory') continue;
    const other = reference.entries.get(path);
    if (!other) {
      result.onlyLocal++;
      result.onlyLocalBytes += entry.size;
      add({ path, change: 'only-local', size: entry.size, referenceSize: null });
    } else if (other.kind !== entry.kind || other.size !== entry.size) {
      result.differs++;
      add({ path, change: 'differs', size: entry.size, referenceSize: other.size });
    }
  }
  for (const [path, entry] of reference.entries)
    if (!local.entries.has(path)) {
      result.onlyReference++;
      add({ path, change: 'only-reference', size: null, referenceSize: entry.size });
    }
  return result;
}

/** Writes a log that never replaces another, then prunes the oldest beyond the cap. */
export async function writeRemovalLog(directory: string, log: RemovalLog): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // The directory itself must not be a link; its parents may be, like a data mount.
  if ((await lstat(directory)).isSymbolicLink())
    throw new Error('Dependency removal log directory is symlinked');
  // Time first for ordering; a random part keeps names of one sweep apart.
  const name = `${log.removedAt.replaceAll(/[^0-9]/gu, '')}-${createHash('sha256')
    .update(log.path)
    .digest('hex')
    .slice(0, 16)}-${randomUUID().slice(0, 8)}.json`;
  const content = JSON.stringify(removalLog.parse(log));
  const file = await open(join(directory, name), 'wx', 0o600);
  try {
    await file.writeFile(content);
    await file.sync();
  } finally {
    await file.close();
  }
  const logs = (await readdir(directory)).filter((entry) => entry.endsWith('.json')).sort();
  for (const old of logs.slice(0, Math.max(0, logs.length - MAX_LOGS)))
    await rm(join(directory, old), { force: true });
  return name;
}

export interface UnprovenRemoval {
  kind: RemovalLog['kind'];
  tree: string;
  identity: string | null;
  reason: string;
  /** When the tree was first known to lack a provable original. */
  since: number;
  reference: string | undefined;
}

/** Why a tree without a provable original is still kept. `last-change` counts
 *  status changes (ctime) as well as content writes. */
export type UnprovenHold =
  { clock: 'no-log' } | { clock: 'first-seen' | 'last-change'; until: number };

/** Blocker text for a hold. {@link retentionEnd} reads the date back. */
export function describeHold(hold: UnprovenHold | undefined): string {
  if (hold === undefined) return '';
  if (hold.clock === 'no-log') return '; removal log unavailable, retained';
  return `; retention ends ${new Date(hold.until).toISOString()} (${hold.clock})`;
}
/** The blocker text without its date, so copies held by the same clock group together. */
export function withoutRetentionDate(reason: string): string {
  return reason.replace(/ retention ends \S+ \(/u, ' retention pending (');
}
export function retentionEnd(reason: string): string | undefined {
  return / retention ends (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z) /u.exec(reason)?.[1];
}

/**
 * Removes a tree without a provable original once it and its first sighting
 * are older than the retention. Returns the freed bytes, or undefined when the
 * tree must stay for now. `confirm` runs right before removal and throws when
 * the caller's exclusion or the tree's owner changed.
 */
export async function removeUnproven(
  root: string,
  logs: string | undefined,
  removal: UnprovenRemoval,
  now: number,
  signal: AbortSignal,
  dryRun: boolean,
  confirm: () => Promise<void> = async () => {},
  /** Told why nothing was removed: which clock holds the tree, and until when. */
  pending?: (hold: UnprovenHold) => void,
): Promise<{ bytes: number; log: string | null } | undefined> {
  if (!logs) {
    pending?.({ clock: 'no-log' });
    return undefined;
  }
  if (now - removal.since < UNPROVEN_RETENTION_MS) {
    pending?.({ clock: 'first-seen', until: removal.since + UNPROVEN_RETENTION_MS });
    return undefined;
  }
  const first = await scanTree(removal.tree, signal);
  if (now - first.newestChangeMs < UNPROVEN_RETENTION_MS) {
    pending?.({ clock: 'last-change', until: first.newestChangeMs + UNPROVEN_RETENTION_MS });
    return undefined;
  }
  const reference =
    removal.reference === undefined
      ? undefined
      : await scanTree(removal.reference, signal).catch(() => undefined);
  const log: RemovalLog = {
    version: 1,
    kind: removal.kind,
    path: relative(root, removal.tree),
    identity: removal.identity,
    reason: removal.reason,
    unchangedSince: new Date(first.newestChangeMs).toISOString(),
    removedAt: new Date(now).toISOString(),
    files: first.files,
    allocatedBytes: first.allocatedBytes,
    exclusiveBytes: first.exclusiveBytes,
    reference:
      reference && removal.reference !== undefined ? relative(root, removal.reference) : null,
    comparison: reference ? 'type-and-size' : 'no-reference',
    deviations: deviations(first, reference),
  };
  // A write during the scan must keep the tree: compare a second walk.
  const second = await scanTree(removal.tree, signal);
  if (
    second.rootKey !== first.rootKey ||
    second.newestChangeMs !== first.newestChangeMs ||
    second.entries.size !== first.entries.size
  )
    throw new Error('Dependency tree changed while it was logged');
  if (dryRun) return { bytes: first.exclusiveBytes, log: null };
  await confirm();
  const name = await writeRemovalLog(logs, log);
  signal.throwIfAborted();
  await rm(removal.tree, { recursive: true });
  return { bytes: first.exclusiveBytes, log: name };
}

export const unprovenRemovals = z.object({
  count: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  /** Newest log names, bounded; the log directory keeps the full records. */
  logs: z.array(z.string()).max(50),
});
export type UnprovenRemovals = z.infer<typeof unprovenRemovals>;
export function recordUnproven(
  report: { unprovenRemovals?: UnprovenRemovals },
  removed: { bytes: number; log: string | null },
): void {
  const summary = (report.unprovenRemovals ??= { count: 0, bytes: 0, logs: [] });
  summary.count++;
  summary.bytes += removed.bytes;
  if (removed.log !== null) summary.logs = [...summary.logs, removed.log].slice(-50);
}

export interface UnprovenInstallation {
  root: string;
  logs: string | undefined;
  modules: string;
  identity: string;
  idleSince: number | undefined;
  reference: string | undefined;
  now: number;
  signal: AbortSignal;
  dryRun: boolean;
  /** The installation root as first seen; a replaced root is never removed. */
  rootStat: { ino: number; dev: number };
  /** The caller's exclusion check, right before removal. */
  confirm: () => Promise<void>;
}

/**
 * An idle installation whose named inventory is gone and that no proof vouches
 * for: removed after the retention, logged against the project's own
 * installation, or kept by throwing `reason`.
 */
async function retireUnprovenInstallation(
  report: {
    unprovenRemovals?: UnprovenRemovals;
    dependenciesRemoved: string[];
    comparedDependencyBytes: number;
  },
  reason: string,
  cause: unknown,
  tree: UnprovenInstallation,
): Promise<void> {
  // The window starts when the missing original was first seen, never earlier
  // than the idle time: a briefly absent inventory restarts nothing it should not.
  const firstMissing =
    tree.logs === undefined
      ? undefined
      : await firstSeen(tree.logs, tree.modules, tree.identity, tree.now, tree.dryRun);
  const since =
    tree.idleSince === undefined || firstMissing === undefined
      ? undefined
      : Math.max(tree.idleSince, firstMissing);
  let hold: UnprovenHold | undefined;
  const removed =
    since === undefined
      ? undefined
      : await removeUnproven(
          tree.root,
          tree.logs,
          {
            kind: 'idle-installation',
            tree: tree.modules,
            identity: tree.identity,
            reason,
            since,
            reference: tree.reference,
          },
          tree.now,
          tree.signal,
          tree.dryRun,
          async () => {
            await tree.confirm();
            const latest = await lstat(tree.modules);
            if (latest.ino !== tree.rootStat.ino || latest.dev !== tree.rootStat.dev)
              throw new Error('Dependency root changed');
          },
          (pending) => (hold = pending),
        );
  if (!removed)
    throw new Error(reason + describeHold(hold), cause === undefined ? undefined : { cause });
  if (!tree.dryRun && tree.logs !== undefined)
    await rm(marker(tree.logs, tree.modules), { force: true });
  recordUnproven(report, removed);
  report.comparedDependencyBytes += removed.bytes;
  report.dependenciesRemoved.push(tree.modules);
}

const marker = (logs: string, tree: string) =>
  join(logs, 'pending', `${createHash('sha256').update(tree).digest('hex')}.json`);
/** Sweeps run hours apart; a longer silence means the state was not continuous. */
const CONTINUITY_MS = 2 * 24 * 60 * 60_000;
/**
 * When this tree was first seen without its original, in an unbroken series of
 * sightings. A sighting after a longer gap, for example once the inventory
 * reappeared and went again, starts a new window. A dry run records nothing.
 */
async function firstSeen(
  logs: string,
  tree: string,
  identity: string,
  now: number,
  dryRun: boolean,
) {
  const file = marker(logs, tree);
  const record = z.object({
    identity: z.string(),
    since: z.number().int().positive(),
    last: z.number().int().positive(),
  });
  let since = now;
  try {
    const saved = record.safeParse(JSON.parse(await readFile(file, 'utf8')));
    if (saved.success && saved.data.identity === identity && now - saved.data.last <= CONTINUITY_MS)
      since = Math.min(saved.data.since, now);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError))
      return undefined;
  }
  if (dryRun) return since;
  await mkdir(join(logs, 'pending'), { recursive: true, mode: 0o700 });
  if ((await lstat(join(logs, 'pending'))).isSymbolicLink())
    throw new Error('Dependency retention marker directory is symlinked');
  await writeFile(file, JSON.stringify({ identity, since, last: now }), { mode: 0o600 });
  return since;
}

/**
 * An idle installation whose receipt names a central inventory that is gone.
 * A trusted proof may still show it unchanged; then its bytes are returned.
 * One that shows different contents keeps the edit for good. Without either,
 * the installation follows {@link retireUnprovenInstallation}, and undefined
 * means it was removed.
 */
export async function verifyMissingReference(
  report: {
    inventoryProofs?: InventoryObservation[];
    unprovenRemovals?: UnprovenRemovals;
    dependenciesRemoved: string[];
    comparedDependencyBytes: number;
  },
  config: ProofConfig | undefined,
  tree: UnprovenInstallation & { inputsChanged: () => Promise<boolean> },
): Promise<number | undefined> {
  const observation: InventoryObservation = {
    path: tree.modules,
    identity: tree.identity,
    reason: 'unverified',
    usage: usage(),
  };
  (report.inventoryProofs ??= []).push(observation);
  const changed = 'Dependency comparison inputs changed';
  // Removal re-checks the inputs last: a reappearing inventory or a tracked
  // installation makes the ordinary comparison responsible again.
  const retire = {
    ...tree,
    confirm: async () => {
      await tree.confirm();
      if (await tree.inputsChanged()) throw new Error(changed);
    },
  };
  const unavailable = 'Dependency reference missing, comparison unavailable';
  const unproven = 'Dependency reference missing, no matching trusted proof';
  if (!config) {
    if (await tree.inputsChanged()) throw new Error(changed);
    await retireUnprovenInstallation(report, unavailable, undefined, retire);
    return undefined;
  }
  // Only a proof file that does not exist makes the tree unprovable. Asked
  // before the comparison, so a file vanishing mid-check never looks like it.
  let absent: boolean;
  try {
    absent = !(await proofExists(config, tree.root, tree.modules));
  } catch (error) {
    await sampleUnresolved(tree.modules, tree.signal, observation.usage).catch(() => undefined);
    throw new Error(unproven, { cause: error });
  }
  // Unresolved: measure what the tree holds, as the check would.
  if (absent) await sampleUnresolved(tree.modules, tree.signal, observation.usage);
  if (absent) {
    if (await tree.inputsChanged()) throw new Error(changed);
    await retireUnprovenInstallation(report, unproven, undefined, retire);
    return undefined;
  }
  let bytes: number;
  try {
    bytes = await verifyProof(
      config,
      tree.root,
      tree.modules,
      tree.identity,
      tree.signal,
      observation.usage,
      async () => {
        if (config.mode !== 'enforce') return;
        await tree.confirm();
        if (await tree.inputsChanged()) throw new Error(changed);
      },
    );
  } catch (error) {
    observation.reason =
      error instanceof Error && error.message === 'Dependency contents changed'
        ? 'different'
        : 'unverified';
    if (observation.reason === 'different') throw new Error(unproven, { cause: error });
    if (error instanceof Error && error.message === changed) throw error;
    // The proof exists: whatever failed, it may still vouch for the tree later.
    throw new Error(unproven, { cause: error });
  }
  observation.reason = 'verified';
  if (config.mode !== 'enforce') throw new Error('Dependency proof verified in observation mode');
  return bytes;
}
