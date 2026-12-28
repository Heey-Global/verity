import { constants, type BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { BackupFileChangedError } from './capture-errors.js';

// One index per Git directory. Never share a destination with a relocated,
// rewritten or skipped Git control file. Cap retained paths as well as keys.
export class GitHardlinks {
  private readonly copies = new Map<string, { stamp: string; path: string }>();
  private remaining = 4 * 1024 * 1024;

  observe(path: string, info: BigIntStats, freeze: boolean) {
    if (
      !info.isFile() ||
      info.ino === 0n ||
      /(^|\/)(hooks(\/|$)|config(\.worktree)?$|gitdir$|commondir$|objects\/info\/alternates$|objects\/pack\/[^/]+\.bitmap$)/u.test(
        path,
      )
    )
      return undefined;
    const key = info.dev + ':' + info.ino;
    const copy = this.copies.get(key);
    if (!copy && info.nlink < 2n) return undefined;
    const stamp = version(info);
    if (copy) {
      if (copy.stamp !== stamp) {
        if (freeze) throw new BackupFileChangedError();
        return undefined;
      }
      return { from: copy.path };
    }
    const cost = 512 + 2 * path.length;
    if (cost > this.remaining || this.copies.size >= 8192) return undefined;
    this.remaining -= cost;
    this.copies.set(key, { stamp, path });
    return { from: undefined };
  }
}

function version(info: BigIntStats) {
  return [
    info.dev,
    info.ino,
    info.birthtimeNs,
    info.ctimeNs,
    info.mtimeNs,
    info.size,
    info.mode,
    info.nlink,
  ].join(':');
}

// Check access on each alias even when its bytes need not be read again.
// The parent is pinned by captureTree until the consumer resumes the walk.
export async function verifyAlias(path: string, info: BigIntStats) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const expected = version(info);
    if (
      version(await file.stat({ bigint: true })) !== expected ||
      version(await lstat(path, { bigint: true })) !== expected
    )
      throw new BackupFileChangedError();
  } finally {
    await file.close();
  }
}
