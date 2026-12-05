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
import type { SessionStorageReport } from './session-storage.js';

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
const PRESERVED_COPY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function dependencyEntryStamp(stat: BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.ctimeNs}`;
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
  if (
    links === 'content-free' &&
    local.isFile() &&
    shared.isFile() &&
    local.dev === shared.dev &&
    local.ino === shared.ino &&
    ((local.mode & 0o222n) !== 0n ||
      roots.inventoryTime === undefined ||
      local.mtimeNs >= roots.inventoryTime)
  )
    throw new Error('Dependency shares a file that may have changed since central installation');
  if (
    !local.isFile() ||
    !shared.isFile() ||
    local.size !== shared.size ||
    // Shared inventories are read-only; write bits never carry an edit.
    (local.mode & 0o555n) !== (shared.mode & 0o555n) ||
    (await digest(privatePath, signal)) !== (await digest(sharedPath, signal))
  ) {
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
    await file.writeFile(JSON.stringify(value));
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temp, path);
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

async function recoveryMetadata(
  path: string,
): Promise<{ identity?: unknown; treePath?: unknown; below?: unknown; key?: unknown }> {
  try {
    const data = await readBoundedJson(path, 4096);
    return data && typeof data === 'object' ? data : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

function dependencyIdentity(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
}

async function recoveryReference(
  root: string,
  copy: string,
  evidence: string,
): Promise<{ central: string; inventoryTime: bigint; linkCutoff: bigint | undefined }> {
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
  if (!dependencyIdentity(identity))
    throw new Error('Preserved dependencies have no installation receipt');
  const inventory = join(root, '.git', 'verity-dependencies', identity);
  const central = join(inventory, treePath);
  if (!(await optionalStat(central))?.isDirectory() || (await realpath(central)) !== central)
    throw new Error('Central installation for preserved dependencies is unavailable');
  const inventoryModules = join(inventory, 'node_modules');
  const inventoryReceipt = join(inventoryModules, '.verity-install.json');
  if (
    (await realpath(inventoryModules)) !== inventoryModules ||
    (await recoveryMetadata(inventoryReceipt)).identity !== identity
  )
    throw new Error('Central installation for preserved dependencies is unavailable');
  const stamp = await lstat(inventoryReceipt, { bigint: true });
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
  return { central, inventoryTime: stamp.mtimeNs, linkCutoff };
}

/** A preserved tree is recovery data until comparison proves it redundant. */
export async function reclaimPreservedDependencies(
  root: string,
  gitDir: string,
  report: Pick<
    SessionStorageReport,
    'blockers' | 'comparedDependencyBytes' | 'dependenciesRemoved'
  >,
  signal: AbortSignal,
  now: number,
  dryRun = false,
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
  let reachedAll = false;
  try {
    for (const entry of await readdir(preserved, { withFileTypes: true })) {
      signal.throwIfAborted();
      if (!entry.isDirectory() || !PRESERVED_COPY.test(entry.name)) continue;
      const copy = join(preserved, entry.name);
      // A clock that moved backwards must not extend the window indefinitely.
      const since = Math.min(seen[entry.name] ?? now, now);
      observed[entry.name] = since;
      const watchers: FSWatcher[] = [];
      let changed = false;
      let watchQuotaReached = false;
      const watchLimit = (error: unknown) =>
        ['ENOSPC', 'EMFILE', 'ENFILE'].includes((error as NodeJS.ErrnoException).code ?? '');
      const watchDirectory = (path: string) => {
        if (watchQuotaReached) return;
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
        const { central, inventoryTime, linkCutoff } = await recoveryReference(
          root,
          copy,
          evidence,
        );
        if (process.platform === 'linux') {
          const mount = dependencyTreeMount(copy, await readFile('/proc/self/mountinfo', 'utf8'));
          if (mount) throw new Error('Dependency tree contains a mount: ' + mount);
        }
        const observedEntries = new Map<string, string>();
        const bytes = await compareDependencyTrees(
          copy,
          central,
          signal,
          {
            local: copy,
            shared: central,
            observed: observedEntries,
            watchDirectory,
            inventoryTime,
            linkCutoff,
          },
          'content-free',
        );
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
        report.blockers.push({
          path: copy,
          reason: error instanceof Error ? error.message : String(error),
        });
        signal.throwIfAborted();
      } finally {
        for (const watcher of watchers) watcher.close();
      }
    }
    reachedAll = true;
  } finally {
    // Keep first observations of copies not yet reached when a pass stops at
    // its budget or fails, so an interrupted pass never resets their clock.
    const next = { ...(reachedAll ? {} : seen), ...observed };
    // Rewrite only on change: continuation passes would otherwise sync every journal.
    if (!dryRun && JSON.stringify(next) !== JSON.stringify(seen)) await atomicJson(journal, next);
  }
}
