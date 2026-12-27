import { lstat, opendir, realpath, rename, rmdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { openBackupPath } from './backup/git.js';
import { recoveryDirectory } from './checkout-retirement.js';
import { assertNoNestedRepository, type Candidate } from './checkout-review.js';
import { REGENERABLE_DIRECTORIES } from './session-storage-usage.js';

const SIDECAR = '.verity-worktree.json';
const sidecar = z.strictObject({
  adminName: z.string(),
  headRef: z.string(),
  headSha: z.string().optional(),
});
const caches = new Set([...REGENERABLE_DIRECTORIES, '.vite-temp', '.vitest-cache']);

const missing = (path: string) =>
  lstat(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
  );

/** Whether a directory is no checkout at all, so that only its content can speak for it. */
export const isLeftover = (c: Candidate) => missing(join(c.path, '.git'));

/**
 * A directory without Git whose complete content a build or install recreates.
 *
 * @returns when it last changed. Throws for anything it cannot account for.
 */
export async function inspectLeftover(c: Candidate, signal: AbortSignal): Promise<number> {
  const name = basename(c.path);
  if (dirname(c.path) !== join(c.root, '.verity-sessions') || (await realpath(c.path)) !== c.path)
    throw new Error('Invalid candidate');
  if (!(await isLeftover(c))) throw new Error('Not a leftover');
  // Git still knows it, so this may be a damaged checkout instead.
  if (!(await missing(join(c.root, '.git', 'worktrees', name)))) throw new Error('Registered');
  const seen = async (path: string) => {
    const stat = await lstat(path);
    return Math.max(stat.mtimeMs, stat.ctimeMs);
  };
  let changedAt = await seen(c.path);
  let remaining = 1000;
  const folders: string[] = [];
  for await (const entry of await opendir(c.path)) {
    signal.throwIfAborted();
    if (--remaining < 0) throw new Error('Directory budget');
    const path = join(c.path, entry.name);
    changedAt = Math.max(changedAt, await seen(path));
    if (entry.isDirectory() && (caches.has(entry.name) || name === 'node_modules')) {
      folders.push(path);
      continue;
    }
    if (entry.name !== SIDECAR || !entry.isFile()) throw new Error('Not regenerable');
    const file = await openBackupPath(c.path, SIDECAR, false);
    try {
      if ((await file.stat()).size > 4096) throw new Error('Not regenerable');
      sidecar.parse(JSON.parse(await file.readFile('utf8')));
    } finally {
      await file.close();
    }
  }
  await assertNoNestedRepository(folders, signal);
  return changedAt;
}

/** Move a leftover aside. It is checked once more where nothing can address it any longer. */
export async function retireLeftover(c: Candidate, changedAt: number, copy: string): Promise<void> {
  const identity = await lstat(c.path);
  const recovery = await recoveryDirectory(c.path, copy);
  try {
    const current = await lstat(c.path);
    if (current.ino !== identity.ino || Math.max(current.mtimeMs, current.ctimeMs) > changedAt)
      throw new Error('Leftover changed');
    await rename(c.path, join(recovery, 'checkout'));
  } catch (error) {
    await rmdir(recovery).catch(() => undefined);
    throw error;
  }
}
