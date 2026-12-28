import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, readlink, type FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { readBoundedJson } from '../dependency-recovery.js';
import { checkDependencyFile, PRESERVED_COPY } from '../preserved-dependencies.js';

const fd = (file: FileHandle) => '/proc/self/fd/' + file.fd;
const receipt = '/.verity-install.json';
const directory = constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY;

function unchanged(before: BigIntStats, after: BigIntStats) {
  if (before.dev !== after.dev || before.ino !== after.ino || before.ctimeNs !== after.ctimeNs)
    throw new Error('Dependency changed');
}

async function hash(path: string, stat: BigIntStats, signal: AbortSignal) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    unchanged(stat, await file.stat({ bigint: true }));
    const digest = createHash('sha256');
    for await (const chunk of file.createReadStream({ autoClose: false, signal }))
      digest.update(chunk as Buffer);
    unchanged(stat, await file.stat({ bigint: true }));
    return digest.digest('hex');
  } finally {
    await file.close();
  }
}

// Keep directory descriptors pinned throughout. Unlike reclamation, do not
// ignore caches or receipt differences, follow links, or update any journal.
async function compare(
  local: FileHandle,
  central: FileHandle,
  time: bigint,
  signal: AbortSignal,
  depth = 0,
): Promise<bigint> {
  if (depth > 128) throw new Error('Dependency nesting limit');
  const a = await local.stat({ bigint: true }),
    b = await central.stat({ bigint: true });
  let bytes = 0n,
    count = 0;
  for await (const entry of await opendir(fd(local))) {
    signal.throwIfAborted();
    if (entry.name.includes('\uFFFD')) throw new Error('Invalid dependency name');
    count++;
    const left = fd(local) + '/' + entry.name,
      right = fd(central) + '/' + entry.name;
    const x = await lstat(left, { bigint: true }),
      y = await lstat(right, { bigint: true });
    if (x.isDirectory() && y.isDirectory()) {
      const child = await open(left, directory);
      try {
        const reference = await open(right, directory);
        try {
          unchanged(x, await child.stat({ bigint: true }));
          unchanged(y, await reference.stat({ bigint: true }));
          bytes += await compare(child, reference, time, signal, depth + 1);
        } finally {
          await reference.close();
        }
      } finally {
        await child.close();
      }
    } else if (x.isSymbolicLink() && y.isSymbolicLink()) {
      if (!(await readlink(left, 'buffer')).equals(await readlink(right, 'buffer')))
        throw new Error('Dependency link differs');
    } else {
      checkDependencyFile(x, y, true, time);
      if (
        (x.dev !== y.dev || x.ino !== y.ino) &&
        (await hash(left, x, signal)) !== (await hash(right, y, signal))
      )
        throw new Error('Edited dependency');
      bytes += x.size;
    }
  }
  for await (const _entry of await opendir(fd(central))) {
    signal.throwIfAborted();
    count--;
  }
  if (count !== 0) throw new Error('Incomplete dependency tree');
  unchanged(a, await local.stat({ bigint: true }));
  unchanged(b, await central.stat({ bigint: true }));
  return bytes;
}

export function preservedCopies(
  git: FileHandle,
  signal: AbortSignal,
  onSkip: (path: string, size: bigint) => void,
) {
  return async (path: string, copy: FileHandle) => {
    const parts = path.split('/');
    if (
      parts.length !== 4 ||
      parts[0] !== 'worktrees' ||
      parts[2] !== 'verity-dependencies-preserved' ||
      !PRESERVED_COPY.test(parts[3]!)
    )
      return false;
    const handles: FileHandle[] = [];
    let bytes: bigint;
    try {
      const local = (await readBoundedJson(fd(copy) + receipt, 4096)) as
        { identity?: unknown } | undefined;
      const id = local?.identity;
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id)) return false;
      let current = git;
      for (const part of ['verity-dependencies', id, 'node_modules']) {
        current = await open(fd(current) + '/' + part, directory);
        handles.push(current);
      }
      const file = fd(current) + receipt;
      const stamp = await lstat(file, { bigint: true });
      const shared = (await readBoundedJson(file, 4096)) as { identity?: unknown } | undefined;
      if (shared?.identity !== id) return false;
      bytes = await compare(copy, current, stamp.mtimeNs, signal);
      unchanged(stamp, await lstat(file, { bigint: true }));
    } catch {
      signal.throwIfAborted();
      return false;
    } finally {
      for (const handle of handles.reverse()) await handle.close();
    }
    onSkip(path, bytes);
    return true;
  };
}
