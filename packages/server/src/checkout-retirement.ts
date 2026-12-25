import { createHash } from 'node:crypto';
import { lstat, mkdtemp, opendir, realpath, rename } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { openBackupPath } from './backup/git.js';
import { checkRemovalLock, assertRegistrationAbsent } from './worktree-removal.js';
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
  original = root,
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
          if (!matchesPointer(content.toString().trim(), original, admin))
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

  await visit(root);
  if (files.size) throw new Error('Missing tracked files');
}

export async function retireVerified(
  c: Candidate,
  tree: string,
  identity: string,
  sidecar: string | undefined,
  signal: AbortSignal,
) {
  const name = basename(c.path);
  const admin = checkRemovalLock(c.root, name);
  if ((await realpath(admin)) !== admin || (await realpath(c.path)) !== c.path)
    throw new Error('Invalid path');
  await verifiedFiles(c.path, tree, admin, signal, sidecar);
  const current = await lstat(c.path, { bigint: true });
  if ([current.dev, current.ino, current.ctimeNs].join('/') !== identity)
    throw new Error('Checkout changed');
  // Keep the registration and reflog for recovery outside Git's active
  // registrations. A crash leaves the exact original path in admin/gitdir.
  const recovery = await mkdtemp(join(c.root, '.git', 'verity-retired-'));
  const path = join(recovery, 'checkout');
  signal.throwIfAborted();
  await rename(c.path, path);

  try {
    const moved = await lstat(path, { bigint: true });
    if (moved.dev !== current.dev || moved.ino !== current.ino)
      throw new Error('Checkout replaced');
    await verifiedFiles(path, tree, admin, signal, sidecar, c.path);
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
  // Rename preserves even late writes through descriptors opened before
  // retirement. No automatic purge and no claim of reclaimed bytes.
  assertRegistrationAbsent(c.root, c.path);
  if (
    await lstat(c.path).then(
      () => true,
      (e: NodeJS.ErrnoException) => e.code !== 'ENOENT',
    )
  )
    throw new Error('Checkout remains');
}
