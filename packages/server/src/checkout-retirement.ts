import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  opendir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  type FileHandle,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { RETIRED_NAME, RETIRED_PREFIX } from './checkout-inventory.js';
import { matchesPointer } from './checkout-paths.js';
import { assertRegistrationAbsent, checkRemovalLock } from './worktree-removal.js';
import { PURGE_LIST, writePurgeList } from './checkout-purge.js';
import type { Candidate } from './checkout-review.js';

// Sized for a large repository, still finite: every file is read and hashed.
const MAX_FILES = 25_000;
const MAX_BYTES = 512 * 1024 * 1024;

const DIRECTORY = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const blobHash = (content: Buffer) =>
  createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');

// Never run Git against the original configuration or recursively delete a checkout.
export async function verifiedFiles(
  root: string,
  tree: string,
  admin: string,
  signal: AbortSignal,
  sidecar: string | undefined,
  regenerable: ReadonlySet<string>,
  original = root,
): Promise<number> {
  const files = new Map<string, { mode: string; hash: string }>();
  for (const line of tree.split('\0')) {
    if (!line) continue;
    const match = /^(100644|100755|120000) blob ([a-f0-9]{40})\t(.+)$/u.exec(line);
    if (!match || files.size >= MAX_FILES) throw new Error('Unsupported tree');
    files.set(match[3]!, { mode: match[1]!, hash: match[2]! });
  }
  let directories = 0;
  let remaining = MAX_BYTES;
  // Status changes count as well: a file can be moved in with an old date.
  let changedAt = 0;
  const seen = (stat: Stats) => {
    changedAt = Math.max(changedAt, stat.mtimeMs, stat.ctimeMs);
  };
  // Every step starts from an open directory, so no parent can be swapped for a
  // link meanwhile, and a deep tree is not walked from its root for each file.
  async function visit(dir: FileHandle, prefix: string, depth: number) {
    if (++directories > MAX_FILES || depth > 256) throw new Error('Directory budget');
    const pinned = `/proc/self/fd/${dir.fd}`;
    seen(await dir.stat());
    for await (const entry of await opendir(pinned)) {
      signal.throwIfAborted();
      const path = join(pinned, entry.name);
      const name = prefix + entry.name;
      // A tracked file below a skipped folder stays in `files` and fails below.
      if (regenerable.has(name + (entry.isDirectory() ? '/' : ''))) {
        seen(await lstat(path));
        continue;
      }
      if (entry.isDirectory()) {
        const child = await open(path, DIRECTORY);
        try {
          await visit(child, name + '/', depth + 1);
        } finally {
          await child.close();
        }
        continue;
      }
      const expected = files.get(name);
      if (expected?.mode === '120000') {
        if (!entry.isSymbolicLink()) throw new Error('Symlink replaced');
        seen(await lstat(path));
        const link = await readlink(path, { encoding: 'buffer' });
        if (blobHash(link) !== expected.hash) throw new Error('Symlink changed');
        files.delete(name);
        continue;
      }
      const recovery = name === '.verity-worktree.json' && sidecar !== undefined;
      if (!entry.isFile() || (!expected && name !== '.git' && !recovery))
        throw new Error('Unexpected file');
      const file = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await file.stat();
        if (!stat.isFile()) throw new Error('Unexpected file');
        seen(stat);
        remaining -= stat.size;
        if (remaining < 0 || (!recovery && stat.nlink !== 1)) throw new Error('File budget');
        const bytes = Buffer.alloc(stat.size + 1);
        if ((await file.read(bytes)).bytesRead !== stat.size) throw new Error('File changed');
        const content = bytes.subarray(0, stat.size);
        if (recovery) {
          if (content.toString() !== sidecar) throw new Error('Recovery metadata changed');
        } else if (name === '.git') {
          if (!matchesPointer(content.toString().trim(), original, admin))
            throw new Error('Git pointer changed');
        } else {
          if (((stat.mode & 0o100) !== 0) !== (expected?.mode === '100755'))
            throw new Error('Executable bit changed');
          if (blobHash(content) !== expected?.hash) throw new Error('Local changes');
        }
        files.delete(name);
      } finally {
        await file.close();
      }
    }
  }

  const top = await open(root, DIRECTORY);
  try {
    await visit(top, '', 0);
  } finally {
    await top.close();
  }
  if (files.size) throw new Error('Missing tracked files');
  return changedAt;
}

/** @param copy - a name the caller has already recorded; a new one otherwise. */
export async function recoveryDirectory(checkout: string, copy?: string): Promise<string> {
  if (copy === undefined) return mkdtemp(join(dirname(checkout), RETIRED_PREFIX));
  if (!RETIRED_NAME.test(copy)) throw new Error('Invalid copy name');
  const path = join(dirname(checkout), copy);
  await mkdir(path, { mode: 0o700 });
  return path;
}

export async function retireVerified(
  c: Candidate,
  tree: string,
  identity: string,
  verifyMetadata: () => Promise<void>,
  sidecar: string | undefined,
  regenerable: ReadonlySet<string>,
  signal: AbortSignal,
  copy?: string,
) {
  const name = basename(c.path);
  const admin = checkRemovalLock(c.root, name);
  if ((await realpath(admin)) !== admin || (await realpath(c.path)) !== c.path)
    throw new Error('Invalid path');
  await verifiedFiles(c.path, tree, admin, signal, sidecar, regenerable);
  const current = await lstat(c.path, { bigint: true });
  if ([current.dev, current.ino, current.ctimeNs].join('/') !== identity)
    throw new Error('Checkout changed');
  // Keep the registration and reflog for recovery, but outside `.git`: a backup
  // accepts neither tracked links nor stale worktree pointers in there, and one
  // such copy would make every later backup unrestorable.
  const recovery = await recoveryDirectory(c.path, copy);
  const path = join(recovery, 'checkout');
  const discard = async () => {
    await rm(join(recovery, PURGE_LIST), { force: true });
    // Fails harmlessly while a checkout is still in there.
    await rmdir(recovery);
  };
  try {
    signal.throwIfAborted();
    await writePurgeList(recovery, [...regenerable]);
    await verifyMetadata();
    await rename(c.path, path);
  } catch (error) {
    await discard().catch(() => undefined);
    throw error;
  }

  const pointer = join(path, '.git');
  const parked = join(recovery, 'git-pointer');
  let detached = false;
  try {
    const moved = await lstat(path, { bigint: true });
    if (moved.dev !== current.dev || moved.ino !== current.ino)
      throw new Error('Checkout replaced');
    await verifiedFiles(path, tree, admin, signal, sidecar, regenerable, c.path);
    await verifyMetadata();
    checkRemovalLock(c.root, name);
    // Restore follows every `.git` file it finds, so this one must stop being
    // one before the registration it names moves away.
    await rename(pointer, parked);
    detached = true;
    await rename(admin, join(recovery, 'admin'));
  } catch (error) {
    if (detached) await rename(parked, pointer);
    if (
      await lstat(c.path).then(
        () => false,
        (e: NodeJS.ErrnoException) => e.code === 'ENOENT',
      )
    )
      await rename(path, c.path);
    await discard().catch(() => undefined);
    throw error;
  }
  // Rename preserves even late writes through descriptors opened before
  // retirement. Only what the purge list names is deleted, and only from here on.
  await assertRegistrationAbsent(c.root, c.path, signal);
  if (
    await lstat(c.path).then(
      () => true,
      (e: NodeJS.ErrnoException) => e.code !== 'ENOENT',
    )
  )
    throw new Error('Checkout remains');
}
