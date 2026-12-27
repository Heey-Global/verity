import { constants } from 'node:fs';
import { lstat, open, readdir, rmdir, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { validateBackupPath } from './backup/format.js';
import { openBackupPath } from './backup/git.js';
import { backupLifecycle } from './backup/lifecycle.js';
import { RETIRED_NAME } from './checkout-inventory.js';
import { regenerableOutput } from './session-storage-usage.js';

/** What an approved retirement still has to delete from its recovery copy. */
export const PURGE_LIST = 'regenerable.json';
const PURGE_SLICE_MS = 500;
const maximumList = 1024 * 1024;
const purgeList = z.array(z.string().min(1)).max(5000);

/** Throws for a list no retirement could store, so that a review can refuse it first. */
export function serializePurgeList(paths: readonly string[]): string {
  const content = JSON.stringify(purgeList.parse(paths.filter(regenerableOutput)));
  if (Buffer.byteLength(content) > maximumList) throw new Error('Purge list too large');
  return content;
}

export async function writePurgeList(recovery: string, paths: readonly string[]): Promise<void> {
  if (!paths.some(regenerableOutput)) return;
  const content = serializePurgeList(paths);
  await writeFile(join(recovery, PURGE_LIST), content, { flag: 'wx', mode: 0o600 });
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

const gone = (error: unknown) => {
  if (!missing(error)) throw error;
  return undefined;
};

// Sandboxes can write below the clone, so a directory may turn into a link at
// any moment. Every step goes through a descriptor instead of a path.
/** @returns false when time ran out; calling again continues with what is left. */
async function removeEntry(
  parent: FileHandle,
  name: string,
  until: number,
  depth = 0,
): Promise<boolean> {
  // One descriptor per level; the same bound the backup walk uses.
  if (depth > 256) throw new Error('Directory depth exceeds limit');
  const path = `/proc/self/fd/${parent.fd}/${name}`;
  const stat = await lstat(path).catch(gone);
  if (!stat) return true;
  if (!stat.isDirectory()) {
    await unlink(path).catch(gone);
    return true;
  }
  const directory = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  ).catch(gone);
  if (!directory) return true;
  try {
    // Installed packages may be read-only directories.
    if ((stat.mode & 0o700) !== 0o700) await directory.chmod(stat.mode | 0o700);
    for (const child of await readdir(`/proc/self/fd/${directory.fd}`)) {
      if (!(await removeEntry(directory, child, until, depth + 1))) return false;
      // Checked after a removal, so that every slice makes progress.
      if (Date.now() >= until) return false;
    }
  } finally {
    await directory.close();
  }
  await rmdir(path).catch(gone);
  return true;
}

/** @returns whether nothing is left to delete. */
async function purge(
  recovery: string,
  projectIds: string[],
  signal?: AbortSignal,
): Promise<boolean> {
  const list = join(recovery, PURGE_LIST);
  // The registration moves last. Before that, startup may still put this back.
  for (const path of [list, join(recovery, 'admin')])
    if (!(await lstat(path).catch(() => undefined))) return true;
  const file = await openBackupPath(recovery, PURGE_LIST, false);
  let paths: string[];
  try {
    if ((await file.stat()).size > maximumList) throw new Error('Purge list too large');
    paths = purgeList.parse(JSON.parse(await file.readFile('utf8')));
  } finally {
    await file.close();
  }
  let done = true;
  for (const listed of paths) {
    try {
      // A capture walks these folders too, and the barrier is shared by all
      // projects: hold it briefly, however large the folder is.
      do signal?.throwIfAborted();
      while (!(await backupLifecycle.mutate(projectIds, () => purgeListed(recovery, listed))));
    } catch {
      // Retried on the next run, without holding up the entries after it.
      done = false;
    }
  }
  // Inside the barrier as well: a capture may already have seen the file.
  if (done) await backupLifecycle.mutate(projectIds, () => unlink(list));
  return done;
}

async function purgeListed(recovery: string, listed: string): Promise<boolean> {
  // The list lies where a sandbox can edit it, so it grants nothing by itself.
  if (!regenerableOutput(listed)) throw new Error('Unexpected purge entry');
  const path = 'checkout/' + listed.replace(/\/$/, '');
  validateBackupPath(path);
  // Gone already, by an earlier interrupted run.
  const parent = await openBackupPath(recovery, dirname(path), true).catch(gone);
  if (!parent) return true;
  try {
    return await removeEntry(parent, basename(path), Date.now() + PURGE_SLICE_MS);
  } finally {
    await parent.close();
  }
}

/**
 * Finish every outstanding purge below the project clones; safe to repeat.
 *
 * @param clones - clone directory names with the projects that use them.
 * @returns how many copies still hold something they should not.
 */
export async function purgeRetired(
  cloneRoot: string,
  clones: ReadonlyMap<string, string[]>,
  signal?: AbortSignal,
): Promise<number> {
  let unfinished = 0;
  for (const [clone, projectIds] of clones) {
    const sessions = `${clone}/.verity-sessions`;
    // Unreadable is not empty: it may hide a copy that still waits.
    const names = await readdir(join(cloneRoot, sessions)).catch((error: unknown) => {
      if (!missing(error)) unfinished++;
      return [];
    });
    for (const name of names) {
      if (!RETIRED_NAME.test(name)) continue;
      try {
        const recovery = await openBackupPath(cloneRoot, `${sessions}/${name}`, true);
        try {
          if (!(await purge(`/proc/self/fd/${recovery.fd}/.`, projectIds, signal))) unfinished++;
        } finally {
          await recovery.close();
        }
      } catch {
        unfinished++;
      }
    }
  }
  return unfinished;
}

/**
 * Delete a whole recovery copy in short slices. The registration goes last: a
 * copy without one looks like an interrupted retirement to the next start.
 *
 * @param confirm - asked right before the first slice. Waiting for a backup can
 * take long, and what was true before it may not hold any more.
 * @returns whether the copy is gone.
 */
export async function deleteCopy(
  cloneRoot: string,
  path: string,
  projectId: string,
  signal: AbortSignal,
  confirm: () => Promise<boolean>,
): Promise<boolean> {
  const recovery = await openBackupPath(cloneRoot, path, true).catch(gone);
  if (!recovery) return true;
  let confirmed = false;
  try {
    const names = await readdir(`/proc/self/fd/${recovery.fd}`);
    for (const name of [...names.filter((n) => n !== 'admin'), 'admin']) {
      for (let done = false; !done;) {
        signal.throwIfAborted();
        done = await backupLifecycle.mutate([projectId], async () => {
          confirmed ||= await confirm();
          return !confirmed || removeEntry(recovery, name, Date.now() + PURGE_SLICE_MS);
        });
        if (!confirmed) return false;
      }
    }
  } finally {
    await recovery.close();
  }
  await backupLifecycle.mutate([projectId], () => rmdir(join(cloneRoot, path)).catch(gone));
  return true;
}
