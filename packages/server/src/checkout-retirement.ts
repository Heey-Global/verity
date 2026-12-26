import { createHash } from 'node:crypto';
import { lstat, mkdtemp, opendir, readlink, realpath, rename, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { openBackupPath } from './backup/git.js';
import { RETIRED_PREFIX } from './checkout-inventory.js';
import { checkRemovalLock, assertRegistrationAbsent } from './worktree-removal.js';
import { PURGE_LIST, writePurgeList } from './checkout-purge.js';
import type { Candidate } from './checkout-review.js';

export function matchesPointer(text: string, original: string, admin: string) {
  return text === 'gitdir: ' + admin || text === 'gitdir: ' + relative(original, admin);
}
// Never run Git against the original configuration or recursively delete a checkout.
export async function verifiedFiles(
  root: string,
  tree: string,
  admin: string,
  signal: AbortSignal,
  sidecar: string | undefined,
  regenerable: ReadonlySet<string>,
  original = root,
) {
  const files = new Map<string, { mode: string; hash: string }>();
  for (const line of tree.split('\0')) {
    if (!line) continue;
    const match = /^(100644|100755|120000) blob ([a-f0-9]{40})\t(.+)$/u.exec(line);
    if (!match || files.size >= 5000) throw new Error('Unsupported tree');
    files.set(match[3]!, { mode: match[1]!, hash: match[2]! });
  }
  const dirs: string[] = [];
  let remaining = 64 * 1024 * 1024;
  async function visit(dir: string) {
    if (dirs.length >= 5000) throw new Error('Directory budget');
    dirs.push(dir);
    for await (const entry of await opendir(dir)) {
      signal.throwIfAborted();
      const path = join(dir, entry.name);
      // A tracked file below a skipped folder stays in `files` and fails below.
      if (regenerable.has(relative(root, path) + (entry.isDirectory() ? '/' : ''))) continue;
      if (entry.isDirectory()) {
        await visit(path);
        continue;
      }
      const name = relative(root, path);
      if (name === '.verity-worktree.json' && sidecar !== undefined) {
        const file = await openBackupPath(root, name, false);
        try {
          const buf = Buffer.alloc(Buffer.byteLength(sidecar) + 1);
          if (
            (await file.read(buf)).bytesRead !== buf.length - 1 ||
            buf.subarray(0, -1).toString() !== sidecar
          )
            throw new Error('Recovery metadata changed');
        } finally {
          await file.close();
        }
        continue;
      }
      const expected = files.get(name);
      if (expected?.mode === '120000') {
        if (!entry.isSymbolicLink()) throw new Error('Symlink replaced');
        const link = await readlink(path, { encoding: 'buffer' });
        if (
          createHash('sha1')
            .update('blob ' + link.length + '\0')
            .update(link)
            .digest('hex') !== expected.hash
        )
          throw new Error('Symlink changed');
        files.delete(name);
        continue;
      }
      if (!entry.isFile() || (!files.has(name) && name !== '.git'))
        throw new Error('Unexpected file');
      const f = await openBackupPath(root, name, false);
      try {
        const stat = await f.stat();
        if (expected && ((stat.mode & 0o100) !== 0) !== (expected.mode === '100755'))
          throw new Error('Executable bit changed');
        remaining -= stat.size;
        if (remaining < 0 || stat.nlink !== 1) throw new Error('File budget');
        const bytes = Buffer.alloc(stat.size + 1);
        if ((await f.read(bytes)).bytesRead !== stat.size) throw new Error('File changed');
        const content = bytes.subarray(0, stat.size);
        if (name === '.git') {
          if (!matchesPointer(content.toString().trim(), original, admin))
            throw new Error('Git pointer changed');
        } else if (
          createHash('sha1')
            .update('blob ' + stat.size + '\0')
            .update(content)
            .digest('hex') !== expected?.hash
        )
          throw new Error('Local changes');
        files.delete(name);
      } finally {
        await f.close();
      }
    }
  }

  await visit(root);
  if (files.size) throw new Error('Missing tracked files');
}

export async function retireVerified(
  c: Candidate,
  tree: string,
  identity: string,
  verifyMetadata: () => Promise<void>,
  sidecar: string | undefined,
  regenerable: ReadonlySet<string>,
  signal: AbortSignal,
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
  const recovery = await mkdtemp(join(dirname(c.path), RETIRED_PREFIX));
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
