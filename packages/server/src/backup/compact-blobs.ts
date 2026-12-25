import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { CompactRecord } from './compact-format.js';
import { backupCommand } from './priority.js';

type BlobRecord = Extract<CompactRecord, { type: 'blob' }>;

// One batch process per sanitized object database. Only full object IDs
// cross stdin. No pathspecs, revisions, checkout, filters or network.
export async function restoreBlobs(
  root: string,
  git: string,
  records: Iterable<BlobRecord>,
  signal?: AbortSignal,
) {
  const [exe, args] = backupCommand('/usr/bin/git', [
    '-c',
    'protocol.allow=never',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'core.fsmonitor=false',
    'cat-file',
    '--batch',
  ]);
  const child = spawn(exe, args, {
    cwd: root,
    env: {
      PATH: '/usr/bin:/bin',
      GIT_DIR: join(root, git),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_NO_LAZY_FETCH: '1',
      GIT_TERMINAL_PROMPT: '0',
    },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const closed = once(child, 'close').catch(() => [1]);
  child.stdin.on('error', () => child.kill('SIGKILL'));
  const stop = () => child.kill('SIGKILL');
  signal?.addEventListener('abort', stop, { once: true });
  const stream = child.stdout[Symbol.asyncIterator]();
  let pending: Buffer = Buffer.alloc(0);
  async function take(max: number) {
    if (!pending.length) {
      const next = await stream.next();
      if (next.done) throw new Error('Truncated Git blob');
      pending = next.value as Buffer;
    }
    const result = pending.subarray(0, max);
    pending = pending.subarray(result.length);
    return result;
  }
  async function match(expected: string) {
    let offset = 0;
    while (offset < expected.length) {
      const bytes = await take(expected.length - offset);
      if (bytes.toString('latin1') !== expected.slice(offset, offset + bytes.length))
        throw new Error('Unexpected Git blob');
      offset += bytes.length;
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    for (const item of records) {
      signal?.throwIfAborted();
      timer = setTimeout(stop, 120000);
      child.stdin.write(item.oid + '\n');
      await match(item.oid + ' blob ' + item.size + '\n');
      const file = await open(join(root, item.path), 'wx', 0o600);
      try {
        const hash = createHash('sha256');
        let remaining = item.size;
        while (remaining) {
          const chunk = await take(remaining);
          hash.update(chunk);
          await file.writeFile(chunk);
          remaining -= chunk.length;
        }
        await match('\n');
        if (hash.digest('hex') !== item.digest) throw new Error('Restored Git checksum mismatch');
        await file.chmod(item.mode);
      } finally {
        await file.close();
      }
      clearTimeout(timer);
    }
    child.stdin.end();
    if ((await closed)[0] !== 0) throw new Error('Git batch failed');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    stop();
    await closed;
    signal?.throwIfAborted();
  }
}
