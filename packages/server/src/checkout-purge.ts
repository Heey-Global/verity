import { constants } from 'node:fs';
import { lstat, open, readdir, rmdir, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { validateBackupPath } from './backup/format.js';
import { openBackupPath } from './backup/git.js';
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
async function removeEntry(parent: FileHandle, name: string): Promise<void> {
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
      await removeEntry(directory, child);
  } finally {
    await directory.close();
  }
  await rmdir(path);
}

async function purge(recovery: string): Promise<void> {
  const list = join(recovery, PURGE_LIST);
  // The registration moves last. Before that, startup may still put this back.
  for (const path of [list, join(recovery, 'admin')])
    if (!(await lstat(path).catch(() => undefined))) return;
  const file = await openBackupPath(recovery, PURGE_LIST, false);
  let paths: string[];
  try {
    if ((await file.stat()).size > maximumList) throw new Error('Purge list too large');
    paths = purgeList.parse(JSON.parse(await file.readFile('utf8')));
  } finally {
    await file.close();
  }
  for (const listed of paths) {
    // The list lies where a sandbox can edit it, so it grants nothing by itself.
    if (!regenerableOutput(listed)) throw new Error('Unexpected purge entry');
    const path = 'checkout/' + listed.replace(/\/$/, '');
    validateBackupPath(path);
    const parent = await openBackupPath(recovery, dirname(path), true).catch((error: unknown) => {
      if (missing(error)) return undefined;
      throw error;
    });
    if (!parent) continue;
    try {
      await removeEntry(parent, basename(path));
    } finally {
      await parent.close();
    }
  }
  await unlink(list);
}

/** Finish every outstanding purge below the project clones; safe to repeat. */
export async function purgeRetired(cloneRoot: string): Promise<void> {
  for (const clone of await readdir(cloneRoot).catch(() => [])) {
    const sessions = join(cloneRoot, clone, '.verity-sessions');
    for (const name of await readdir(sessions).catch(() => [])) {
      if (!RETIRED_NAME.test(name)) continue;
      // One copy that resists stays listed for the next run and blocks no other.
      await purge(join(sessions, name)).catch(() => undefined);
    }
  }
}
