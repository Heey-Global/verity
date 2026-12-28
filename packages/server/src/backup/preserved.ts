import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, readlink, type FileHandle } from 'node:fs/promises';
import { createHash, type Hash } from 'node:crypto';
import { readBoundedJson } from '../dependency-recovery.js';
import { checkDependencyFile, PRESERVED_COPY } from '../preserved-dependency-checks.js';

// Bound logical bytes per candidate, including sparse files and nested trees.
// A larger tree stays in the normal backup, even when it shares inodes.
const comparisonLimit = 512n * 1024n * 1024n;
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
    if (stat.size > 0n)
      for await (const chunk of file.createReadStream({
        autoClose: false,
        signal,
        end: Number(stat.size) - 1,
      }))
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
  stamps: Hash,
  verify: boolean,
  staged: boolean,
  proof: Hash,
  budget = { remaining: comparisonLimit },
  prefix = '',
  depth = 0,
): Promise<bigint> {
  if (depth > 128) throw new Error('Dependency nesting limit');
  const a = await local.stat({ bigint: true }),
    b = await central.stat({ bigint: true });
  if (!staged && (a.mode & 0o7777n) !== ((b.mode & 0o7777n) | 0o700n))
    throw new Error('Dependency directory permissions differ');
  const stamp = (info: BigIntStats) =>
    stamps.update(
      [info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size, info.mode].join(':') + ';',
    );
  // The staged inventory has private directory modes and different inodes.
  // Carry the original local metadata through both phases independently.
  const bind = (path: string, info: BigIntStats) =>
    proof.update(
      JSON.stringify(path) +
        [info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size, info.mode].join(':') +
        ';',
    );
  bind(prefix, a);
  stamp(a);
  stamp(b);
  let bytes = 0n,
    count = 0;
  for await (const entry of await opendir(fd(local))) {
    signal.throwIfAborted();
    if (entry.name.includes('\uFFFD')) throw new Error('Invalid dependency name');
    const path = prefix + '/' + entry.name;
    // Git control files may be moved to user-files or rewritten in staging.
    if (
      /\/(hooks|config|config\.worktree|gitdir|commondir)$|\/objects\/info\/alternates$|\/objects\/pack\/[^/]+\.bitmap$/u.test(
        path,
      )
    )
      throw new Error('Git control path');
    count++;
    const left = fd(local) + '/' + entry.name,
      right = fd(central) + '/' + entry.name;
    const x = await lstat(left, { bigint: true });
    // The safe Git tree never contains symlinks. Bind every link to the
    // exact path and raw target proven against the live installation.
    bind(path, x);
    if (x.isSymbolicLink()) {
      const target = await readlink(left, 'buffer');
      proof.update(JSON.stringify([path, target.toString('base64')]));
      stamps.update(JSON.stringify(entry.name));
      stamp(x);
      if (staged) {
        count--;
        continue;
      }
      if (!target.equals(await readlink(right, 'buffer')))
        throw new Error('Dependency link differs');
    }
    const y = await lstat(right, { bigint: true });
    stamps.update(JSON.stringify(entry.name));
    stamp(x);
    stamp(y);
    if (x.isDirectory() && y.isDirectory()) {
      const child = await open(left, directory);
      try {
        const reference = await open(right, directory);
        try {
          unchanged(x, await child.stat({ bigint: true }));
          unchanged(y, await reference.stat({ bigint: true }));
          bytes += await compare(
            child,
            reference,
            time,
            signal,
            stamps,
            verify,
            staged,
            proof,
            budget,
            path,
            depth + 1,
          );
        } finally {
          await reference.close();
        }
      } finally {
        await child.close();
      }
    } else if (!(x.isSymbolicLink() && y.isSymbolicLink())) {
      checkDependencyFile(x, y, true, time);
      budget.remaining -= x.size;
      if (budget.remaining < 0n) throw new Error('Dependency comparison limit');
      if (
        !verify &&
        (x.dev !== y.dev || x.ino !== y.ino) &&
        (await hash(left, x, signal)) !== (await hash(right, y, signal))
      )
        throw new Error('Edited dependency');
      bytes += x.size;
    }
  }
  stamps.update('end;');
  for await (const entry of await opendir(fd(central))) {
    if (entry.name.includes('\uFFFD')) throw new Error('Invalid dependency name');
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
  onSkip: (path: string, size: bigint, proof: string) => void,
  expectedProof?: string,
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
    const staged = expectedProof !== undefined;
    const first = createHash('sha256'),
      second = createHash('sha256');
    let proof: string;
    try {
      const local = (await readBoundedJson(fd(copy) + receipt, 4096)) as
        { identity?: unknown } | undefined;
      const id = local?.identity;
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id)) return false;
      let current = git;
      const parts = ['verity-dependencies', id, 'node_modules'];
      for (const part of parts) {
        current = await open(fd(current) + '/' + part, directory);
        handles.push(current);
      }
      const file = fd(current) + receipt;
      const stamp = await lstat(file, { bigint: true });
      const shared = (await readBoundedJson(file, 4096)) as { identity?: unknown } | undefined;
      if (shared?.identity !== id) return false;
      // Rewalk both pinned trees: an in-place edit does not touch the parent.
      // Keep constant memory. A different enumeration order conservatively retains the copy.
      const before = createHash('sha256'),
        after = createHash('sha256');
      bytes = await compare(copy, current, stamp.mtimeNs, signal, before, false, staged, first);
      await compare(copy, current, stamp.mtimeNs, signal, after, true, staged, second);
      proof = first.digest('hex');
      if (second.digest('hex') !== proof || (staged && expectedProof !== proof)) return false;
      if (!before.digest().equals(after.digest())) return false;
      unchanged(stamp, await lstat(file, { bigint: true }));
      // Check the names as well as the pinned descriptors after comparison.
      for (const [i, handle] of handles.entries()) {
        unchanged(
          await handle.stat({ bigint: true }),
          await lstat(fd(handles[i - 1] ?? git) + '/' + parts[i], { bigint: true }),
        );
      }
    } catch {
      signal.throwIfAborted();
      return false;
    } finally {
      for (const handle of handles.reverse()) await handle.close();
    }
    onSkip(path, bytes, proof);
    return true;
  };
}
