import { randomUUID } from 'node:crypto';
import { watch, type BigIntStats, type FSWatcher } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { digest } from './dependency-sharing.js';
import { readBoundedJson } from './dependency-recovery.js';
import type { WorkspaceDependencyLinks } from './dependency-workspace-links.js';
import { recoveryScope, type RemovalHold } from './recovery-witness.js';
import type { SessionStorageReport } from './session-storage.js';
import {
  describeHold,
  recordUnproven,
  removeUnproven,
  type UnprovenHold,
} from './unproven-dependencies.js';

async function optionalStat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

const DEPENDENCY_CACHE_DIRECTORIES = ['.cache', '.vite', '.vite-temp', '.vitest-cache'];

async function dependencyEntries(
  path: string,
  preservedRoot: boolean,
  skipNpmReceipt: boolean,
): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true });
  return entries
    .filter((entry) => {
      if (skipNpmReceipt && entry.name === '.package-lock.json') return false;
      // The installation receipt names a reference; it holds no package content.
      // A copy that lost it, or one whose inventory is gone, can still match another.
      if (preservedRoot && entry.isFile() && entry.name === '.verity-install.json') return false;
      return !(
        preservedRoot &&
        entry.isDirectory() &&
        DEPENDENCY_CACHE_DIRECTORIES.includes(entry.name)
      );
    })
    .map((entry) => entry.name)
    .sort();
}

/** Beside `verity-dependencies-preserved` in a worktree's Git directory, so it
 *  goes with the worktree: when this collector first saw each preserved copy. */
const PRESERVED_JOURNAL = 'verity-dependencies-preserved.observed.json';
async function readObservations(path: string): Promise<Record<string, number>> {
  try {
    const stat = await lstat(path);
    // A journal that is not a regular file is replaced, never read through.
    if (!stat.isFile()) return {};
    const value = JSON.parse(await readFile(path, 'utf8')) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        ([name, at]) =>
          PRESERVED_COPY.test(name) && typeof at === 'number' && Number.isFinite(at) && at > 0,
      ),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    // A corrupt journal restarts the window; it never shortens it.
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}
export const PRESERVED_COPY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function dependencyEntryStamp(stat: BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.ctimeNs}`;
}

export function checkDependencyFile(
  local: BigIntStats,
  shared: BigIntStats,
  preserved: boolean,
  inventoryTime?: bigint,
) {
  if (
    preserved &&
    local.isFile() &&
    shared.isFile() &&
    local.dev === shared.dev &&
    local.ino === shared.ino &&
    ((local.mode & 0o222n) !== 0n || inventoryTime === undefined || local.mtimeNs >= inventoryTime)
  )
    throw new Error('Dependency shares a file that may have changed since central installation');
  if (
    !local.isFile() ||
    !shared.isFile() ||
    local.size !== shared.size ||
    // Shared inventories are read-only; write bits never carry an edit.
    (local.mode & 0o555n) !== (shared.mode & 0o555n)
  )
    throw new Error('Dependency has local edits or no shared copy');
}

export async function compareDependencyTrees(
  privatePath: string,
  sharedPath: string,
  signal: AbortSignal,
  roots: {
    local: string;
    shared: string;
    workspaceLinks?: WorkspaceDependencyLinks;
    observed?: Map<string, string>;
    watchDirectory?: (path: string) => void;
    inventoryTime?: bigint;
    linkCutoff?: bigint | undefined;
  } = {
    local: privatePath,
    shared: sharedPath,
  },
  links: 'exact' | 'content-free' = 'exact',
): Promise<number> {
  signal.throwIfAborted();
  const [local, shared] = await Promise.all([
    lstat(privatePath, { bigint: true }),
    lstat(sharedPath, { bigint: true }),
  ]);
  if (!local.isDirectory()) roots.observed?.set(privatePath, dependencyEntryStamp(local));
  // Activation rewrites workspace package links. Existing command links
  // retain their text, and differently targeted links in a recorded tree
  // must predate placement to qualify as an activation rewrite.
  if (links === 'content-free' && local.isSymbolicLink()) {
    if (!shared.isSymbolicLink()) throw new Error('Dependency link differs');
    const exactTarget =
      basename(dirname(privatePath)) === '.bin' ||
      (roots.linkCutoff !== undefined && local.ctimeNs >= roots.linkCutoff);
    if (exactTarget && (await readlink(privatePath)) !== (await readlink(sharedPath)))
      throw new Error('Dependency link differs');
    return 0;
  }
  if (local.isSymbolicLink()) {
    const workspace = roots.workspaceLinks?.get(relative(roots.local, privatePath));
    if (workspace) {
      if (
        !shared.isSymbolicLink() ||
        (await realpath(privatePath)) !== workspace.local ||
        (await realpath(sharedPath)) !== workspace.shared
      )
        throw new Error('Workspace dependency link differs from its declared source');
      return 0;
    }
    if (!shared.isSymbolicLink() || (await readlink(privatePath)) !== (await readlink(sharedPath)))
      throw new Error('Dependency link differs');
    const target = await readlink(privatePath);
    const localRelative = relative(roots.local, resolve(dirname(privatePath), target));
    const sharedRelative = relative(roots.shared, resolve(dirname(sharedPath), target));
    const internal =
      !isAbsolute(target) &&
      !isAbsolute(localRelative) &&
      !isAbsolute(sharedRelative) &&
      localRelative !== '..' &&
      !localRelative.startsWith('../') &&
      sharedRelative !== '..' &&
      !sharedRelative.startsWith('../');
    if (!internal && (await realpath(privatePath)) !== (await realpath(sharedPath)))
      throw new Error('Dependency link resolves to different source trees');
    return 0;
  }
  if (local.isDirectory() && shared.isDirectory()) {
    roots.watchDirectory?.(privatePath);
    // Activation makes private directories owner-accessible even when the
    // central inventory's directory had more restrictive owner permissions.
    if (links === 'content-free' && (local.mode & 0o7777n) !== ((shared.mode & 0o7777n) | 0o700n))
      throw new Error('Dependency directory permissions differ');
    let bytes = 0;
    const preservedRoot = links === 'content-free' && privatePath === roots.local;
    const [entries, sharedEntries] = await Promise.all([
      dependencyEntries(
        privatePath,
        preservedRoot,
        links === 'exact' && privatePath.endsWith('/node_modules'),
      ),
      dependencyEntries(
        sharedPath,
        preservedRoot,
        links === 'exact' && sharedPath.endsWith('/node_modules'),
      ),
    ]);
    if (JSON.stringify(entries) !== JSON.stringify(sharedEntries))
      throw new Error('Dependency directory entries differ');
    for (const entry of entries) {
      bytes += await compareDependencyTrees(
        join(privatePath, entry),
        join(sharedPath, entry),
        signal,
        roots,
        links,
      );
    }
    // Validate directories after their descendants so a new entry added
    // while validating an existing descendant changes its parent's stamp.
    roots.observed?.set(privatePath, dependencyEntryStamp(local));
    return bytes;
  }
  checkDependencyFile(local, shared, links === 'content-free', roots.inventoryTime);
  if ((await digest(privatePath, signal)) !== (await digest(sharedPath, signal))) {
    throw new Error('Dependency has local edits or no shared copy');
  }
  return Number(local.blocks) * 512;
}

export async function atomicJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  if ((await lstat(dirname(path))).isSymbolicLink())
    throw new Error('Storage journal is a symlink');
  const temp = `${path}.${randomUUID()}.tmp`;
  const file = await open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(value));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, path);
  } catch (error) {
    // Only the exclusive temporary file from this attempt belongs to us.
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  const dir = await open(dirname(path), 'r');
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}
// Match mount targets even when a bind mount shares the copy's device.
export function dependencyTreeMount(tree: string, mountinfo: string): string | undefined {
  for (const row of mountinfo.split('\n')) {
    const target = row
      .split(' ')[4]
      ?.replace(/\\([0-7]{3})/gu, (_, octal: string) =>
        String.fromCharCode(Number.parseInt(octal, 8)),
      );
    if (target === tree || target?.startsWith(tree + '/')) return target;
  }
}

async function copyIdentity(copy: string): Promise<string | null> {
  const identity = (await recoveryMetadata(join(copy, '.verity-install.json'))).identity;
  return typeof identity === 'string' && /^[a-f0-9]{64}$/u.test(identity) ? identity : null;
}
async function recoveryMetadata(
  path: string,
): Promise<{ identity?: unknown; treePath?: unknown; below?: unknown; key?: unknown }> {
  try {
    const data = await readBoundedJson(path, 4096);
    return data && typeof data === 'object' ? data : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    // A corrupt receipt names no reference; it never proves a copy redundant.
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

function dependencyIdentity(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
}

/** A dependency tree a preserved copy may be proven redundant against. */
interface RecoveryReference {
  central: string;
  inventoryTime: bigint | undefined;
}

/** Inventories compared with a copy that names none, newest first. Each costs a
 *  tree walk, so the bound keeps a maintenance pass bounded. */
const MAX_CANDIDATE_INVENTORIES = 8;

function removalBlocker(message: string): RemovalHold['blocker'] {
  switch (message) {
    case 'Dependency directory entries differ':
      return 'entries-differ';
    case 'Dependency has local edits or no shared copy':
      return 'local-edits-or-no-shared-copy';
    case 'Dependency directory permissions differ':
      return 'permissions-differ';
    case 'Dependency shares a file that may have changed since central installation':
      return 'shared-file-changed';
    case 'Dependency link differs':
    case 'Workspace dependency link differs from its declared source':
    case 'Dependency link resolves to different source trees':
      return 'link-differs';
    case 'Dependency entry changed during comparison':
      return 'changed';
    case UNAVAILABLE:
      return 'central-unavailable';
    default:
      return message.startsWith('Dependency tree contains a mount:') ? 'mount' : 'unknown';
  }
}

const UNAVAILABLE = 'Central installation for preserved dependencies is unavailable';

/** The sealed central inventory `identity`: its own receipt names it. Undefined
 *  when it is gone; a symlinked or mismatched inventory is refused outright. */
async function centralInventory(
  root: string,
  identity: string,
  treePath = 'node_modules',
): Promise<RecoveryReference | undefined> {
  const inventory = join(root, '.git', 'verity-dependencies', identity);
  const central = join(inventory, treePath);
  const inventoryModules = join(inventory, 'node_modules');
  const [centralStat, modulesStat] = await Promise.all([
    optionalStat(central),
    optionalStat(inventoryModules),
  ]);
  if (!centralStat || !modulesStat) return;
  if (!centralStat.isDirectory() || (await realpath(central)) !== central)
    throw new Error(UNAVAILABLE);
  const inventoryReceipt = join(inventoryModules, '.verity-install.json');
  if (
    (await realpath(inventoryModules)) !== inventoryModules ||
    (await recoveryMetadata(inventoryReceipt)).identity !== identity
  )
    throw new Error(UNAVAILABLE);
  const stamp = await lstat(inventoryReceipt, { bigint: true });
  return { central, inventoryTime: stamp.mtimeNs };
}

/**
 * References for a copy whose own reference is unknown or gone: the project
 * root's `node_modules` and the newest sealed central inventories. A shared
 * file is never proof against the root installation (no inventory time).
 */
async function candidateReferences(root: string): Promise<RecoveryReference[]> {
  const references: RecoveryReference[] = [];
  const rootModules = join(root, 'node_modules');
  const rootStat = await optionalStat(rootModules);
  if (rootStat?.isDirectory() && (await realpath(rootModules)) === rootModules)
    references.push({ central: rootModules, inventoryTime: undefined });
  const inventories = join(root, '.git', 'verity-dependencies');
  let names: string[];
  try {
    names = (await readdir(inventories)).filter(dependencyIdentity);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return references;
    throw error;
  }
  const stamped: Array<{ identity: string; at: number }> = [];
  for (const identity of names) {
    const receipt = await optionalStat(
      join(inventories, identity, 'node_modules', '.verity-install.json'),
    ).catch(() => undefined);
    if (receipt?.isFile()) stamped.push({ identity, at: receipt.mtimeMs });
  }
  stamped.sort((a, b) => b.at - a.at);
  let inventoriesFound = 0;
  for (const { identity } of stamped) {
    if (inventoriesFound >= MAX_CANDIDATE_INVENTORIES) break;
    const reference = await centralInventory(root, identity).catch(() => undefined);
    if (!reference) continue;
    references.push(reference);
    inventoriesFound++;
  }
  return references;
}

async function recoveryReferences(
  root: string,
  copy: string,
  evidence: string,
): Promise<{
  references: RecoveryReference[];
  /** Why nothing proves the copy redundant when no candidate matches. */
  unmatched?: string;
  linkCutoff: bigint | undefined;
}> {
  const receipt = await recoveryMetadata(join(copy, '.verity-install.json'));
  let identity = receipt.identity;
  let treePath = 'node_modules';
  const activation = (await optionalStat(dirname(evidence)))?.isDirectory()
    ? await recoveryMetadata(evidence)
    : undefined;
  if (!dependencyIdentity(identity) && activation) {
    const path = activation.treePath;
    // A sidecar can select only a nested dependency tree in a central inventory.
    // The full content comparison still determines whether the copy is redundant.
    if (
      typeof path === 'string' &&
      path.endsWith('/node_modules') &&
      path.split('/').every((part) => part && part !== '.' && part !== '..')
    ) {
      identity = activation.identity;
      treePath = path;
    }
  }
  let linkCutoff: bigint | undefined;
  if (activation?.below !== undefined) {
    const stat = await lstat(copy, { bigint: true });
    linkCutoff =
      activation.key === `${stat.dev}:${stat.ino}` &&
      typeof activation.below === 'string' &&
      /^[1-9][0-9]{0,20}$/u.test(activation.below)
        ? BigInt(activation.below)
        : 0n;
  }
  if (dependencyIdentity(identity)) {
    const reference = await centralInventory(root, identity, treePath);
    if (reference) return { references: [reference], linkCutoff };
    // The named inventory is gone; only another reference's content can prove redundancy.
    return {
      references: await candidateReferences(root),
      unmatched: UNAVAILABLE + ' and no other reference matches',
      linkCutoff,
    };
  }
  return {
    references: await candidateReferences(root),
    unmatched: 'Preserved dependencies have no installation receipt and match no reference',
    linkCutoff,
  };
}

/** A preserved tree is recovery data until comparison proves it redundant. */
export async function reclaimPreservedDependencies(
  root: string,
  gitDir: string,
  report: Pick<
    SessionStorageReport,
    | 'blockers'
    | 'comparedDependencyBytes'
    | 'dependenciesRemoved'
    | 'unprovenRemovals'
    | 'recoveryAssessment'
  >,
  signal: AbortSignal,
  now: number,
  dryRun = false,
  inspect?: (copy: string, hold: RemovalHold) => Promise<void>,
  /** Where removals of copies without a provable original are logged; none disables them. */
  removalLogs?: string,
): Promise<void> {
  if (dirname(gitDir) !== join(root, '.git', 'worktrees') || (await realpath(gitDir)) !== gitDir)
    throw new Error('Worktree Git directory is unknown or symlinked');
  const preserved = join(gitDir, 'verity-dependencies-preserved');
  const journal = join(gitDir, PRESERVED_JOURNAL);
  if (!(await optionalStat(preserved))) {
    if (!dryRun && (await optionalStat(journal))) await rm(journal);
    return;
  }
  if ((await realpath(preserved)) !== preserved)
    throw new Error('Preserved dependency directory is symlinked');
  const seen = await readObservations(journal);
  const observed: Record<string, number> = {};
  const pendingDates: { diagnostic: RemovalHold; date: string }[] = [];
  let reachedAll = false;
  try {
    for (const entry of await readdir(preserved, { withFileTypes: true })) {
      signal.throwIfAborted();
      if (!entry.isDirectory() || !PRESERVED_COPY.test(entry.name)) continue;
      const copy = join(preserved, entry.name);
      // A clock that moved backwards must not extend the window indefinitely.
      const since = Math.min(seen[entry.name] ?? now, now);
      observed[entry.name] = since;
      let hold: UnprovenHold | undefined;
      let reference: RemovalHold['reference'] = null;
      let blocker: RemovalHold['blocker'] = 'unknown';
      const watchers: FSWatcher[] = [];
      let changed = false;
      let watchQuotaReached = false;
      const watchLimit = (error: unknown) =>
        ['ENOSPC', 'EMFILE', 'ENFILE'].includes((error as NodeJS.ErrnoException).code ?? '');
      const watched = new Set<string>();
      const watchDirectory = (path: string) => {
        // Several candidate references walk the same copy.
        if (watchQuotaReached || watched.has(path)) return;
        watched.add(path);
        try {
          watchers.push(
            watch(path, { persistent: false }, () => {
              changed = true;
            }).on('error', (error) => {
              if (watchLimit(error)) watchQuotaReached = true;
              else changed = true;
            }),
          );
        } catch (error) {
          if (!watchLimit(error)) throw error;
          // The worktree exclusion and per-entry revalidation still apply.
          watchQuotaReached = true;
        }
      };
      try {
        const evidence = join(preserved + '-activation', entry.name + '.json');
        const { references, unmatched, linkCutoff } = await recoveryReferences(
          root,
          copy,
          evidence,
        );
        // The named inventory is already known to be absent even if a mount
        // prevents checking whether any alternative reference matches.
        if (unmatched?.startsWith(UNAVAILABLE)) reference = 'central-missing';
        if (process.platform === 'linux') {
          const mount = dependencyTreeMount(copy, await readFile('/proc/self/mountinfo', 'utf8'));
          if (mount) throw new Error('Dependency tree contains a mount: ' + mount);
        }
        let observedEntries = new Map<string, string>();
        let bytes: number | undefined;
        for (const { central, inventoryTime } of references) {
          signal.throwIfAborted();
          observedEntries = new Map<string, string>();
          try {
            bytes = await compareDependencyTrees(
              copy,
              central,
              signal,
              {
                local: copy,
                shared: central,
                observed: observedEntries,
                watchDirectory,
                ...(inventoryTime === undefined ? {} : { inventoryTime }),
                linkCutoff,
              },
              'content-free',
            );
            break;
          } catch (error) {
            // The copy's own reference reports its difference as before; a
            // candidate that differs only means the next one is tried.
            if (!unmatched) throw error;
            signal.throwIfAborted();
          }
        }
        // Without a matching reference the copy may be the only one: a recovery
        // hold. Only a copy whose own original is gone (`unmatched`) is removed,
        // after the retention without change and with a log of its differences;
        // one that differs from its existing original keeps a real edit.
        if (bytes === undefined) {
          const reason = unmatched ?? UNAVAILABLE;
          if (unmatched && !reference) reference = 'no-matching-reference';

          const removed =
            unmatched === undefined
              ? undefined
              : await removeUnproven(
                  root,
                  removalLogs,
                  {
                    kind: 'preserved-copy',
                    tree: copy,
                    identity: await copyIdentity(copy),
                    reason,
                    since,
                    reference: references[0]?.central,
                  },
                  now,
                  signal,
                  dryRun,
                  async () => {
                    if (process.platform === 'linux') {
                      const mount = dependencyTreeMount(
                        copy,
                        await readFile('/proc/self/mountinfo', 'utf8'),
                      );
                      if (mount) throw new Error('Dependency tree contains a mount: ' + mount);
                    }
                    if (changed) throw new Error('Dependency entry changed during comparison');
                  },
                  (pending) => (hold = pending),
                );
          if (!removed) throw new Error(reason + describeHold(hold));
          recordUnproven(report, removed);
          report.comparedDependencyBytes += removed.bytes;
          report.dependenciesRemoved.push(copy);
          delete observed[entry.name];
          if (!dryRun) await rm(evidence, { force: true }).catch(() => undefined);
          continue;
        }
        // A nested in-place write leaves the recovery root's inode unchanged.
        const revalidate = async () => {
          for (const [path, stamp] of observedEntries) {
            signal.throwIfAborted();
            const latest = await lstat(path, { bigint: true });
            if (dependencyEntryStamp(latest) !== stamp)
              throw new Error('Dependency entry changed during comparison');
          }
        };
        await revalidate();
        if (watchQuotaReached) await revalidate();
        // Drain queued watcher events from edits to entries already revalidated.
        await setImmediate();
        if (process.platform === 'linux') {
          const mount = dependencyTreeMount(copy, await readFile('/proc/self/mountinfo', 'utf8'));
          if (mount) throw new Error('Dependency tree contains a mount: ' + mount);
        }
        if (changed) throw new Error('Dependency entry changed during comparison');
        signal.throwIfAborted();
        report.comparedDependencyBytes += bytes;
        if (!dryRun) await rm(copy, { recursive: true });
        report.dependenciesRemoved.push(copy);
        delete observed[entry.name];
        if (!dryRun) {
          try {
            if ((await optionalStat(dirname(evidence)))?.isDirectory())
              await rm(evidence, { force: true });
          } catch {
            // A leftover diagnostic marker cannot hold an inventory without its copy.
          }
        }
      } catch (error) {
        if (error instanceof Error) blocker = removalBlocker(error.message);
        report.blockers.push({
          path: copy,
          reason: error instanceof Error ? error.message : String(error),
        });
        signal.throwIfAborted();
      } finally {
        for (const watcher of watchers) watcher.close();
        // A simulated or actual removal supersedes earlier holds in this report.
        if (observed[entry.name] === undefined && report.recoveryAssessment) {
          const results = report.recoveryAssessment;
          const scope = recoveryScope(copy);
          results.rows = results.rows.filter(
            (row) => row.copy !== entry.name || (row.scope !== undefined && row.scope !== scope),
          );
        }
      }
      // Only inspect retained copies. No diagnostic result enters the removal decision.
      if (inspect && observed[entry.name] !== undefined) {
        const diagnostic: RemovalHold = {
          reference,
          blocker: hold?.clock ?? blocker,
          recheckAt: null,
        };
        if (hold && hold.clock !== 'no-log') {
          const date = new Date(hold.until).toISOString();
          if (hold.clock === 'first-seen' && seen[entry.name] !== since) {
            // The inspector stores this object on the row. Publish new dates
            // only after the journal is durable, bounded like the report.
            if (!dryRun) {
              if (pendingDates.length >= 100) pendingDates.shift();
              pendingDates.push({ diagnostic, date });
            }
          } else diagnostic.recheckAt = date;
        }
        await inspect(copy, diagnostic).catch(() => undefined);
      }
    }
    reachedAll = true;
  } finally {
    // Keep first observations of copies not yet reached when a pass stops at
    // its budget or fails, so an interrupted pass never resets their clock.
    const next = { ...(reachedAll ? {} : seen), ...observed };
    // Rewrite only on change: continuation passes would otherwise sync every journal.
    if (!dryRun && JSON.stringify(next) !== JSON.stringify(seen)) {
      await atomicJson(journal, next);
      for (const { diagnostic, date } of pendingDates) diagnostic.recheckAt = date;
    }
  }
}
