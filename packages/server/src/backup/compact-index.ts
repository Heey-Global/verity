import { InvalidCheckout } from './compact-issues.js';
import { opendir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { dirname, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BackupPathError } from './capture-errors.js';
import { validateBackupPath } from './format.js';
import { backupCommand } from './priority.js';
import type { FrozenGit } from './git.js';
import type { CompactRecord } from './compact-format.js';

export type Freeze = { path: string; projectId: string; repoKey: string; copy: FrozenGit };

// Never invoke Git in the source checkout. Both commands operate on the
// sanitized freeze and read only index entries or full object IDs.
function command(git: string, args: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const [exe, argv] = backupCommand('/usr/bin/git', [
    '-c',
    'protocol.allow=never',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'core.fsmonitor=false',
    ...args,
  ]);
  const child = spawn(exe, argv, {
    cwd: git,
    env: {
      PATH: '/usr/bin:/bin',
      GIT_DIR: git,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_NO_LAZY_FETCH: '1',
      GIT_TERMINAL_PROMPT: '0',
    },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const closed = once(child, 'close').then(
    ([code]) => code as number | null,
    () => null,
  );
  const stop = () => child.kill('SIGKILL');
  child.stdin.on('error', stop);
  signal.addEventListener('abort', stop, { once: true });
  return {
    child,
    async finish() {
      signal.removeEventListener('abort', stop);
      stop();
      await closed;
    },
    async check() {
      const code = await closed;
      if (code === null || code === 126 || code === 127)
        throw new Error('Git comparison process failed');
      if (code !== 0) throw new InvalidCheckout('Frozen Git index read failed');
    },
  };
}

async function* entries(git: string, signal: AbortSignal, unsupported?: () => void) {
  const proc = command(git, ['ls-files', '--stage', '-z'], signal);
  try {
    proc.child.stdin.end();
    let tail = Buffer.alloc(0);
    for await (const part of proc.child.stdout as AsyncIterable<Buffer>) {
      const block = Buffer.concat([tail, part]);
      let start = 0,
        end;
      while ((end = block.indexOf(0, start)) >= 0) {
        const raw = block.subarray(start, end);
        const line = raw.toString();
        if (!raw.equals(Buffer.from(line)) || raw.length > 4300)
          throw new InvalidCheckout('Invalid frozen Git path');
        const match = /^100(?:644|755) ([0-9a-f]{40}|[0-9a-f]{64}) 0\t([\s\S]+)$/.exec(line);
        if (match) yield { oid: match[1]!, path: match[2]! };
        else unsupported?.();
        start = end + 1;
      }
      tail = Buffer.from(block.subarray(start));
      if (tail.length > 4300) throw new InvalidCheckout('Oversized frozen Git path');
    }
    await proc.check();
    if (tail.length) throw new InvalidCheckout('Truncated frozen index');
  } finally {
    await proc.finish();
    signal.throwIfAborted();
  }
}

/**
 * A tracked name the format cannot hold. The frozen index keeps it, and where the file still
 * exists, the walk marks the checkout; only the comparison has to do without it.
 */
function representable(path: string) {
  try {
    validateBackupPath(path);
    return true;
  } catch (error) {
    if (error instanceof BackupPathError) return false;
    throw error;
  }
}

async function indexCheckout(
  db: DatabaseSync,
  git: string,
  prefix: string,
  target: string,
  signal: AbortSignal,
  charge?: (bytes: number) => Promise<void> | undefined,
) {
  const proc = command(git, ['cat-file', '--batch'], signal);
  const stream = proc.child.stdout[Symbol.asyncIterator]();
  let pending: Buffer = Buffer.alloc(0);
  async function take(n: number) {
    if (!pending.length) {
      const next = await stream.next();
      if (next.done) {
        await proc.check();
        throw new InvalidCheckout('Truncated frozen object');
      }
      pending = next.value as Buffer;
    }
    const result = pending.subarray(0, n);
    pending = pending.subarray(result.length);
    return result;
  }
  const cached = db.prepare('SELECT digest,size FROM blobs WHERE git=? AND oid=?');
  const save = db.prepare('INSERT INTO blobs VALUES(?,?,?,?)');
  const add = db.prepare('INSERT INTO files VALUES(?,?,?)');
  try {
    let regularOnly = true;
    for await (const entry of entries(git, signal, () => {
      regularOnly = false;
    })) {
      signal.throwIfAborted();
      const { oid, path } = entry;
      if (!representable(prefix + '/' + path)) continue;
      if (charge) await charge(1024 + Buffer.byteLength(path) * 2);
      if (!cached.get(target, oid)) {
        proc.child.stdin.write(oid + '\n');
        let header = '';
        while (!header.endsWith('\n') && header.length < 100)
          header += (await take(1)).toString('latin1');
        const match = /^([a-f0-9]+) blob (\d+)\n$/.exec(header);
        if (!match || match[1] !== oid) throw new InvalidCheckout('Invalid frozen Git object');
        const size = Number(match[2]);
        if (!Number.isSafeInteger(size) || size > 2 ** 44)
          throw new Error('Oversized frozen Git object');
        const hash = createHash('sha256');
        for (let left = size; left;) {
          const bytes = await take(left);
          hash.update(bytes);
          left -= bytes.length;
        }
        if ((await take(1))[0] !== 10) throw new InvalidCheckout('Malformed frozen object');
        save.run(target, oid, hash.digest('hex'), size);
      }
      add.run(prefix + '/' + path, target, oid);
    }
    proc.child.stdin.end();
    await proc.check();
    return regularOnly;
  } finally {
    await proc.finish();
    signal.throwIfAborted();
  }
}

async function checkoutBytes(git: string, signal: AbortSignal) {
  const proc = command(git, ['cat-file', '--batch-check=%(objectsize)'], signal);
  let size = 0n;
  try {
    const lines = createInterface({ input: proc.child.stdout });
    lines.on('line', (line) => {
      if (/^[0-9]{1,15}$/.test(line)) size += BigInt(line);
    });
    const read = once(lines, 'close');
    for await (const { oid } of entries(git, signal))
      // A process that has ended never drains; its exit ends the wait instead.
      if (!proc.child.stdin.write(oid + '\n'))
        await Promise.race([once(proc.child.stdin, 'drain', { signal }), proc.check()]);
    proc.child.stdin.end();
    await proc.check();
    await read;
    return size;
  } finally {
    await proc.finish();
  }
}

/**
 * Size of the tracked files in every checkout that exists. Only an estimate rests on it, so
 * a repository Git cannot read simply counts nothing.
 */
export async function trackedBytes(
  root: string,
  frozen: Freeze[],
  exists: (path: string) => boolean,
  signal: AbortSignal,
) {
  let total = 0n;
  for (const { path, copy } of frozen) {
    if (copy.status !== 'validated') continue;
    const checkouts = [copy.git];
    for (const pointer of copy.pointers) {
      if (!/^worktrees\/[^/]+\/gitdir$/.test(pointer.path)) continue;
      const local = relative(root, resolve(root, path, dirname(pointer.path), pointer.target));
      if (exists(local)) checkouts.push(join(copy.git, dirname(pointer.path)));
    }
    for (const git of checkouts)
      try {
        total += await checkoutBytes(git, signal);
      } catch {
        signal.throwIfAborted();
      }
  }
  return total;
}

export class CompactIndex {
  private db: DatabaseSync;
  constructor(
    run: string,
    private charge?: (bytes: number) => Promise<void> | undefined,
  ) {
    this.db = new DatabaseSync(join(run, 'comparison.sqlite'));
    this.db.exec(
      'PRAGMA cache_size=-4096; CREATE TABLE omissions(path TEXT PRIMARY KEY,size INTEGER) WITHOUT ROWID; CREATE TABLE names(depth INTEGER,key BLOB,name TEXT,PRIMARY KEY(depth,key)) WITHOUT ROWID; CREATE TABLE blobs(git TEXT,oid TEXT,digest TEXT,size INTEGER,PRIMARY KEY(git,oid)) WITHOUT ROWID; CREATE TABLE files(path TEXT PRIMARY KEY,git TEXT,oid TEXT) WITHOUT ROWID; BEGIN',
    );
  }
  async *names(directory: string, depth: number, signal?: AbortSignal) {
    // An unreadable directory can leave a partially enumerated level.
    this.db.prepare('DELETE FROM names WHERE depth=?').run(depth);
    // Names that are not UTF-8 may decode to the same text; the walk reports the first one.
    const insert = this.db.prepare('INSERT OR IGNORE INTO names VALUES(?,?,?)');
    for await (const entry of await opendir(directory)) {
      signal?.throwIfAborted();
      if (this.charge) await this.charge(2048);
      const name = entry.name;
      insert.run(depth, Buffer.from(name, 'utf16le').swap16(), name);
    }
    const next = this.db.prepare(
      'SELECT key,name FROM names WHERE depth=? AND key>? ORDER BY key LIMIT 1',
    );
    let key: Uint8Array = Buffer.alloc(0);
    for (;;) {
      const row = next.get(depth, key);
      if (!row) break;
      key = row.key as Uint8Array;
      yield { name: String(row.name) };
    }
    this.db.prepare('DELETE FROM names WHERE depth=?').run(depth);
  }
  async load(
    root: string,
    frozen: Freeze[],
    signal: AbortSignal,
    failed: (path: string, error: unknown) => void,
    register?: (root: string, repoKey: string) => void,
  ) {
    for (const { path, copy, repoKey } of frozen) {
      if (copy.status !== 'validated') continue;
      this.db.exec('SAVEPOINT checkout');
      try {
        const regularOnly = await indexCheckout(
          this.db,
          copy.git,
          dirname(path),
          path,
          signal,
          this.charge,
        );
        for (const pointer of copy.pointers) {
          if (!/^worktrees\/[^/]+\/gitdir$/.test(pointer.path)) continue;
          const local = relative(root, resolve(root, path, dirname(pointer.path), pointer.target));
          if (local.endsWith('/.git'))
            await indexCheckout(
              this.db,
              join(copy.git, dirname(pointer.path)),
              dirname(local),
              path,
              signal,
              this.charge,
            );
        }
        this.db.exec('RELEASE checkout');
        if (regularOnly) register?.(dirname(path), repoKey);
      } catch (error) {
        this.db.exec('ROLLBACK TO checkout; RELEASE checkout');
        if (!(error instanceof InvalidCheckout)) throw error;
        failed(path, error);
      }
    }
  }
  private lookup() {
    return this.db.prepare(
      'SELECT git,oid,digest,size FROM files JOIN blobs USING(git,oid) WHERE path=?',
    );
  }
  private find?: ReturnType<CompactIndex['lookup']>;
  private remove?: ReturnType<DatabaseSync['prepare']>;
  consume(path: string) {
    const row = (this.find ??= this.lookup()).get(path);
    if (!row) return;
    (this.remove ??= this.db.prepare('DELETE FROM files WHERE path=?')).run(path);
    return {
      git: String(row.git),
      oid: String(row.oid),
      digest: String(row.digest),
      size: Number(row.size),
    };
  }
  exclude(path: string, size: bigint) {
    this.db.prepare('INSERT INTO omissions VALUES(?,?)').run(path, size);
  }
  *excluded(): Generator<CompactRecord> {
    for (const row of this.db.prepare('SELECT path,size FROM omissions ORDER BY path').iterate())
      yield { type: 'excluded', path: String(row.path), size: Number(row.size), lowerBound: true };
  }
  *deleted(): Generator<CompactRecord> {
    for (const row of this.db.prepare('SELECT path FROM files ORDER BY path').iterate())
      yield { type: 'deleted', path: String(row.path) };
  }
  close() {
    this.db.close();
  }
}
