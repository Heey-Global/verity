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
const maximumList = 1024 * 1024;
const purgeList = z.array(z.string().min(1)).max(5000);

export async function writePurgeList(recovery: string, paths: readonly string[]): Promise<void> {
  if (!paths.length) return;
  const content = JSON.stringify(purgeList.parse(paths));
  if (Buffer.byteLength(content) > maximumList) throw new Error('Purge list too large');
  await writeFile(join(recovery, PURGE_LIST), content, { flag: 'wx', mode: 0o600 });
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

// Sandboxes can write below the clone, so a directory may turn into a link at
// any moment. Every step goes through a descriptor instead of a path.
async function removeEntry(parent: FileHandle, name: string, depth = 0): Promise<void> {
  // One descriptor per level; the same bound the backup walk uses.
  if (depth > 256) throw new Error('Directory depth exceeds limit');
  const path = `/proc/self/fd/${parent.fd}/${name}`;
  const stat = await lstat(path).catch((error: unknown) => {
    if (missing(error)) return undefined;
    throw error;
  });
  if (!stat) return;
  if (!stat.isDirectory()) return unlink(path);
  const directory = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    // Installed packages may be read-only directories.
    if ((stat.mode & 0o700) !== 0o700) await directory.chmod(stat.mode | 0o700);
    for (const child of await readdir(`/proc/self/fd/${directory.fd}`))
      await removeEntry(directory, child, depth + 1);
  } finally {
    await directory.close();
  }
  await rmdir(path);
}

/** @returns whether nothing is left to delete. */
async function purge(recovery: string, projectIds: string[]): Promise<boolean> {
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
  for (const listed of paths)
    // A capture walks these folders too. Enter per entry, so that a long purge
    // does not keep a backup from starting.
    await backupLifecycle
      .mutate(projectIds, () => purgeListed(recovery, listed))
      .catch((error: unknown) => {
        // Gone already, by an earlier interrupted run. Anything else is retried,
        // without holding up the entries after it.
        if (!missing(error)) done = false;
      });
  if (done) await unlink(list);
  return done;
}

async function purgeListed(recovery: string, listed: string): Promise<void> {
  // The list lies where a sandbox can edit it, so it grants nothing by itself.
  if (!regenerableOutput(listed)) throw new Error('Unexpected purge entry');
  const path = 'checkout/' + listed.replace(/\/$/, '');
  validateBackupPath(path);
  const parent = await openBackupPath(recovery, dirname(path), true);
  try {
    await removeEntry(parent, basename(path));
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
): Promise<number> {
  let unfinished = 0;
  for (const [clone, projectIds] of clones) {
    const sessions = `${clone}/.verity-sessions`;
    for (const name of await readdir(join(cloneRoot, sessions)).catch(() => [])) {
      if (!RETIRED_NAME.test(name)) continue;
      try {
        const recovery = await openBackupPath(cloneRoot, `${sessions}/${name}`, true);
        try {
          if (!(await purge(`/proc/self/fd/${recovery.fd}/.`, projectIds))) unfinished++;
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
