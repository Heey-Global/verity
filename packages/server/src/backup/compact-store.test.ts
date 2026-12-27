import { createHmac, randomUUID } from 'node:crypto';
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
  utimes,
  symlink,
} from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { afterEach, it, expect, vi } from 'vitest';
import { generateBackupKeys } from './crypto.js';
import { BackupRepository, readSnapshot } from './repository.js';
import { CompactStore, readCompact, newestCompactSnapshot } from './compact-store.js';
import { encodePage } from './compact-page.js';
import { blockSize, digest, signRoot, RecordCheck, type CompactRecord } from './compact-format.js';

vi.mock('./compact-page.js', async (original) => {
  const module = await original<typeof import('./compact-page.js')>();
  return { ...module, encodePage: vi.fn(module.encodePage) };
});
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const info = {
  sequence: 1,
  capturedAt: '2026-12-25T10:00:00Z',
  kind: 'manual' as const,
  complete: true,
};
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'compact-'));
  roots.push(root);
  const state = join(root, 'local');
  const installationId = randomUUID();
  const name = installationId + '-r1';
  const keys = await generateBackupKeys();
  const repo = join(root, 'compact-v2', name);
  return {
    root,
    state,
    installationId,
    name,
    ...keys,
    repo,
    store: new CompactStore(root, state, name, keys.host),
  };
}
async function* sample(): AsyncGenerator<CompactRecord> {
  const bytes = Buffer.from('private data');
  yield {
    type: 'file',
    path: 'projects/secret',
    size: bytes.length,
    mode: 0o600,
    digest: digest(bytes),
  };
  yield { type: 'data', bytes: bytes.toString('base64') };
}
it('reuses encrypted pages, survives V1 writes and maintenance, and restores without host state', async () => {
  const f = await fixture();
  const legacy = new BackupRepository(f.root, f.state, f.name, f.host);
  await legacy.initialize();
  const first = await f.store.write(info, sample());
  const later = await f.store.write({ ...info, sequence: 2 }, sample());
  expect(later.blocks).toEqual(first.blocks);
  expect((await readFile(join(f.repo, 'snapshot-1'))).includes('secret')).toBe(false);
  await legacy.capture(
    (async function* () {
      yield {
        path: 'legacy',
        mode: 0o600,
        source: (async function* () {
          yield Buffer.from('old');
        })(),
      };
    })(),
    { release: '1', schema: 1, capturedAt: info.capturedAt },
  );
  await legacy.maintain({
    installationId: f.installationId,
    now: Date.parse(info.capturedAt),
    paused: false,
  });
  expect((await readSnapshot(f.root, f.name, 1, f.recoveryKey)).files[0]?.path).toBe('legacy');
  await rm(f.state, { recursive: true });
  const result: CompactRecord[] = [];
  await readCompact(f.root, f.name, 1, f.recoveryKey, async (record) => {
    result.push(record);
  });
  const expected: CompactRecord[] = [];
  for await (const entry of sample()) expected.push(entry);
  expect(result).toEqual(expected);
}, 30000);
it('reads snapshots from before compression', async () => {
  const f = await fixture();
  vi.mocked(encodePage).mockImplementationOnce(async (page) => page);
  await f.store.write(info, sample());
  // Without the host cache nothing is reused, so the second one is compressed.
  await rm(f.state, { recursive: true });
  const { blocks } = await f.store.write({ ...info, sequence: 2 }, sample());
  expect(blocks).toHaveLength(1);
  const expected: CompactRecord[] = [];
  for await (const entry of sample()) expected.push(entry);
  for (const sequence of [1, 2]) {
    const result: CompactRecord[] = [];
    await readCompact(f.root, f.name, sequence, f.recoveryKey, async (record) => {
      result.push(record);
    });
    expect(result).toEqual(expected);
  }
}, 30000);
it('keeps compressed pages out of reach of a release that cannot read them', async () => {
  const f = await fixture();
  vi.mocked(encodePage).mockClear();
  await f.store.write(info, sample());
  const page = vi.mocked(encodePage).mock.calls[0]![0];
  // How releases before compression look a page up. A hit would let them publish a snapshot
  // after a rollback that they cannot restore themselves.
  const key = createHmac('sha256', Buffer.from(f.host.fingerprintKey, 'base64url'))
    .update(`compact-v2:${f.name}:${f.host.recipient}:${f.host.verificationKey}:`)
    .update(page)
    .digest('hex');
  const db = new DatabaseSync(join(f.state, 'compact-v2', f.name, 'index.sqlite'));
  try {
    expect(db.prepare('SELECT count(*) AS n FROM pages').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT id FROM pages WHERE key=?').get(key)).toBeUndefined();
  } finally {
    db.close();
  }
}, 30000);
it('marks over 200,000 references and refuses deletion on a damaged block', async () => {
  const f = await fixture();
  const manifest = await f.store.write(info, sample());
  const id = manifest.blocks[0]!;
  const ref = await readFile(join(f.repo, id.slice(0, 2), id));
  const block = Buffer.alloc(blockSize * 32, ref);
  const hash = digest(block);
  const dir = join(f.repo, hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, hash), block);
  const blocks = Array<string>(50).fill(hash);
  await writeFile(
    join(f.repo, 'snapshot-2'),
    signRoot(f.host, { ...manifest, sequence: 2, pages: blockSize * blocks.length, blocks }),
  );
  const orphan = join(dir, hash.slice(0, 2) + '0'.repeat(62));
  async function orphanFile() {
    await writeFile(orphan, 'unused');
    await utimes(orphan, 1, 1);
  }
  await orphanFile();
  expect(await f.store.collect()).toBe(1);
  await orphanFile();
  await writeFile(join(dir, hash), 'corrupt');
  await expect(f.store.collect()).rejects.toThrow('mismatch');
  expect(await readFile(orphan, 'utf8')).toBe('unused');
}, 30000);
it('checks signatures and sequence binding, rejects shard symlinks and retries after cancellation', async () => {
  const f = await fixture();
  const stop = new AbortController();
  stop.abort();
  await expect(f.store.write(info, sample(), stop.signal)).rejects.toThrow();
  const result = await f.store.write(info, sample());
  const envelope = await readFile(join(f.repo, 'snapshot-1'));
  await writeFile(join(f.repo, 'snapshot-2'), envelope);
  const read = (n: number) => readCompact(f.root, f.name, n, f.recoveryKey, async () => {});
  await expect(read(2)).rejects.toThrow('Wrong V2');
  envelope[0] = envelope[0]! ^ 1;
  await writeFile(join(f.repo, 'snapshot-2'), envelope);
  await expect(read(2)).rejects.toThrow('signature');
  const shard = join(f.repo, result.blocks[0]!.slice(0, 2));
  await rm(shard, { recursive: true });
  await symlink(f.root, shard);
  await expect(read(1)).rejects.toThrow('directory');
});
it('streams more than 50,000 inventory records and keeps incomplete snapshots distinct', async () => {
  const f = await fixture();
  async function* inventory(): AsyncGenerator<CompactRecord> {
    for (let i = 0; i < 50001; i++)
      yield { type: 'excluded', path: 'cache/' + i, size: 0, lowerBound: true };
    yield { type: 'incomplete', id: 'project', reason: 'unreadable' };
  }
  const snapshot = await f.store.write({ ...info, complete: false }, inventory());
  expect(snapshot.pages).toBeGreaterThan(1);
  let count = 0;
  const read = await readCompact(f.root, f.name, 1, f.recoveryKey, async () => {
    count++;
  });
  expect(count).toBe(50002);
  expect(read.complete).toBe(false);
}, 30000);
it('rejects unsafe paths, incomplete files, corrupt bytes and inconsistent completeness', () => {
  const check = new RecordCheck();
  expect(() => check.accept({ type: 'directory', path: '../bad', mode: 0 })).toThrow();
  check.accept({ type: 'link', path: 'a', target: 'elsewhere' });
  expect(() => check.accept({ type: 'directory', path: 'a/b', mode: 0 })).toThrow();
  check.accept({ type: 'file', path: 'b', mode: 0, size: 1, digest: '0'.repeat(64) });
  expect(() => check.finish(true)).toThrow();
  expect(() => check.accept({ type: 'data', bytes: 'YQ==' })).toThrow();
  const incomplete = new RecordCheck();
  incomplete.accept({ type: 'incomplete', id: 'p', reason: 'unstable' });
  expect(() => incomplete.finish(true)).toThrow();
});

it('isolates large chunks and detects page replacement even when the new page is signed', async () => {
  const f = await fixture();
  const payload = Buffer.alloc(1024 * 1024, 65);
  async function* files(path: string): AsyncGenerator<CompactRecord> {
    yield { type: 'file', path, mode: 0o600, size: payload.length, digest: digest(payload) };
    yield { type: 'data', bytes: payload.toString('base64') };
    yield* sample();
  }
  const first = await f.store.write(info, files('a'));
  const second = await f.store.write({ ...info, sequence: 2 }, files('b'));
  async function block(id: string) {
    return readFile(join(f.repo, id.slice(0, 2), id));
  }
  const before = await block(first.blocks[0]!);
  const after = await block(second.blocks[0]!);
  expect(before.length).toBe(96);
  expect(before.subarray(32)).toEqual(after.subarray(32));
  const id = before.toString('hex', 0, 32);
  await writeFile(join(f.repo, id.slice(0, 2), id), await block(after.toString('hex', 0, 32)));
  await expect(readCompact(f.root, f.name, 1, f.recoveryKey, async () => {})).rejects.toThrow(
    'mismatch',
  );
});

it('collects old orphans before the first publication but leaves fresh data alone', async () => {
  const f = await fixture();
  const dir = join(f.repo, 'ab');
  await mkdir(dir, { recursive: true });
  const stale = join(dir, 'ab'.repeat(32));
  const fresh = join(dir, 'ab' + '0'.repeat(62));
  await writeFile(stale, 'stale');
  await writeFile(fresh, 'fresh');
  await utimes(stale, 1, 1);
  expect(await f.store.collect()).toBe(1);
  expect(await readFile(fresh, 'utf8')).toBe('fresh');
  await expect(readFile(stale)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('keeps reachability local when two destinations share the host cache', async () => {
  const f = await fixture();
  const other = join(f.root, 'other');
  await mkdir(other);
  const second = new CompactStore(other, f.state, f.name, f.host);
  await f.store.write(info, sample());
  async function* different(): AsyncGenerator<CompactRecord> {
    yield { type: 'directory', path: 'separate', mode: 0o700 };
  }
  await second.write(info, different());
  // Make every reachable object old enough to be swept if a mark is lost.
  for (const base of [f.root, other]) {
    const path = join(base, 'compact-v2', f.name);
    for (const shard of await readdir(path))
      if (shard.length === 2)
        for (const file of await readdir(join(path, shard)))
          await utimes(join(path, shard, file), 1, 1);
  }
  const results = await Promise.all([f.store.collect(), second.collect()]);
  expect(results).toEqual([0, 0]);
  for (const base of [f.root, other])
    await readCompact(base, f.name, 1, f.recoveryKey, async () => {});
});
it('limits rescue roots independently and retains shared pages and complete snapshots', async () => {
  const f = await fixture();
  async function* partial(): AsyncGenerator<CompactRecord> {
    yield* sample();
    yield { type: 'incomplete', id: 'p', reason: 'unstable', path: 'workspaces/p' };
  }
  await f.store.write(info, sample());
  for (let sequence = 2; sequence <= 5; sequence++)
    await f.store.write({ sequence, capturedAt: info.capturedAt, kind: 'manual' }, partial());
  expect(await f.store.expected(false)).toBe(5);
  expect((await f.store.listPartial()).map((p) => p.sequence)).toEqual([5, 4, 3]);
  await expect(readFile(join(f.repo, 'snapshot-2'))).rejects.toMatchObject({ code: 'ENOENT' });
  await f.store.collect();
  expect((await readCompact(f.root, f.name, 1, f.recoveryKey, async () => {})).complete).toBe(true);
  expect((await readCompact(f.root, f.name, 3, f.recoveryKey, async () => {})).complete).toBe(
    false,
  );
});

it('selects only the newest complete signed root in the pinned generation', async () => {
  const f = await fixture();
  const select = () =>
    newestCompactSnapshot(f.root, f.name, f.recoveryKey, new AbortController().signal);
  await f.store.write(info, sample());
  await f.store.write({ ...info, sequence: 2, kind: 'scheduled' }, sample());
  async function* partial(): AsyncGenerator<CompactRecord> {
    yield { type: 'incomplete', id: 'p', path: 'sessions/s', reason: 'unstable' };
  }
  await f.store.write({ sequence: 3, capturedAt: info.capturedAt, kind: 'manual' }, partial());
  expect(await select()).toEqual({ format: 2, repository: f.name, sequence: 2, kind: 'scheduled' });
  await writeFile(join(f.repo, 'snapshot-1'), 'broken');
  const signal = new AbortController().signal;
  expect(await f.store.hasComplete(signal)).toBe(true);
  await writeFile(join(f.repo, 'snapshot-3'), 'broken');
  await expect(f.store.hasComplete(signal)).rejects.toThrow();
  await expect(select()).rejects.toThrow();
});

it('refuses stale legacy probes and maintenance when compact data disappears', async () => {
  const f = await fixture();
  const signal = new AbortController().signal;
  expect(await f.store.hasComplete(signal)).toBe(false);
  await f.store.write(info, sample());
  await rm(join(f.repo, 'snapshot-1'));
  await expect(f.store.hasComplete(signal)).rejects.toThrow('Missing latest');
  await rm(f.repo, { recursive: true });
  await expect(f.store.hasComplete(signal)).rejects.toThrow();
  await expect(f.store.catalog()).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(
    f.store.collect(undefined, { roots: new Map(), remove: new Set(), allowed: async () => true }),
  ).rejects.toMatchObject({ code: 'ENOENT' });
});
