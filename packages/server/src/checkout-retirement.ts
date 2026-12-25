import { createHash } from 'node:crypto';
import { lstat, mkdtemp, opendir, realpath, rename, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { openBackupPath } from './backup/git.js';
import { checkRemovalLock, assertRegistrationAbsent } from './worktree-removal.js';
import type { Candidate } from './checkout-review.js';

// Only files whose bytes match the pushed tree may be unlinked. Never run Git
// against the original configuration or recursively delete a checkout.
export async function verifiedFiles(
  root: string,
  tree: string,
  admin: string,
  signal: AbortSignal,
) {
  const files = new Map<string, string>();
  for (const line of tree.split('\0')) {
    if (!line) continue;
    const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/u.exec(line);
    if (!match || files.size >= 5000) throw new Error('Unsupported tree');
    files.set(match[2]!, match[1]!);
  }
  const dirs: string[] = [];
  let remaining = 64 * 1024 * 1024;
  async function visit(dir: string) {
    if (dirs.length >= 5000) throw new Error('Directory budget');
    dirs.push(dir);
    for await (const entry of await opendir(dir)) {
      signal.throwIfAborted();
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(path);
        continue;
      }
      const name = relative(root, path);
      if (!entry.isFile() || (!files.has(name) && name !== '.git'))
        throw new Error('Unexpected file');
      const f = await openBackupPath(root, name, false);
      try {
        const stat = await f.stat();
        remaining -= stat.size;
        if (remaining < 0 || stat.nlink !== 1) throw new Error('File budget');
        const bytes = Buffer.alloc(stat.size + 1);
        if ((await f.read(bytes)).bytesRead !== stat.size) throw new Error('File changed');
        const content = bytes.subarray(0, stat.size);
        if (name === '.git') {
          if (content.toString().trim() !== 'gitdir: ' + admin)
            throw new Error('Git pointer changed');
        } else if (
          createHash('sha1')
            .update('blob ' + stat.size + '\0')
            .update(content)
            .digest('hex') !== files.get(name)
        )
          throw new Error('Local changes');
        files.delete(name);
      } finally {
        await f.close();
      }
    }
  }
  const names = [...files.keys()];
  await visit(root);
  if (files.size) throw new Error('Missing tracked files');
  return { names, dirs: dirs.reverse() };
}

export async function retireVerified(
  c: Candidate,
  tree: string,
  identity: string,
  signal: AbortSignal,
) {
  const name = basename(c.path);
  const admin = checkRemovalLock(c.root, name);
  if ((await realpath(admin)) !== admin || (await realpath(c.path)) !== c.path)
    throw new Error('Invalid path');
  await verifiedFiles(c.path, tree, admin, signal);
  const current = await lstat(c.path, { bigint: true });
  if ([current.dev, current.ino, current.ctimeNs].join('/') !== identity)
    throw new Error('Checkout changed');
  // Keep the registration and reflog for recovery outside Git's active
  // registrations. A crash leaves the exact original path in admin/gitdir.
  const recovery = await mkdtemp(join(c.root, '.git', 'verity-retired-'));
  const path = join(recovery, 'checkout');
  signal.throwIfAborted();
  await rename(c.path, path);
  let manifest;
  try {
    const moved = await lstat(path, { bigint: true });
    if (moved.dev !== current.dev || moved.ino !== current.ino)
      throw new Error('Checkout replaced');
    manifest = await verifiedFiles(path, tree, admin, signal);
    checkRemovalLock(c.root, name);
    await rename(admin, join(recovery, 'admin'));
  } catch (error) {
    if (
      await lstat(c.path).then(
        () => false,
        (e: NodeJS.ErrnoException) => e.code === 'ENOENT',
      )
    )
      await rename(path, c.path);
    throw error;
  }
  for (const file of [...manifest.names, '.git']) {
    signal.throwIfAborted();
    const target = join(path, file);
    if ((await realpath(dirname(target))) !== dirname(target))
      throw new Error('Directory replaced');
    await unlink(target);
  }
  for (const dir of manifest.dirs) await rmdir(dir);
  assertRegistrationAbsent(c.root, c.path);
  if (
    await lstat(c.path).then(
      () => true,
      (e: NodeJS.ErrnoException) => e.code !== 'ENOENT',
    )
  )
    throw new Error('Checkout remains');
}
