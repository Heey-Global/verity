import { BackupDestination } from './destination.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateBackupKeys, recoverHostKeys, sealMetadata } from './crypto.js';
import { parseManifest } from './format.js';
import { BackupRepository, readSnapshot, restoreFile, type CaptureFile } from './repository.js';
import { withRepositoryLock } from './repository-lock.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'verity-backup-test-'));
  roots.push(root);
  const keys = await generateBackupKeys();
  const name = `${randomUUID()}-r1`;
  const repository = new BackupRepository(
    join(root, 'backup'),
    join(root, 'host'),
    name,
    keys.host,
  );
  await repository.initialize();
  return { root, name, repository, ...keys };
}
async function* files(data: Buffer): AsyncGenerator<CaptureFile> {
  yield {
    path: 'workspace/file',
    mode: 0o644,
    source: (async function* () {
      yield data;
    })(),
  };
}
const info = { release: 'v1.0.0', schema: 1, capturedAt: '2026-10-25T01:00:00Z' };

describe('backup repository', () => {
  it('resumes only the exact path-specific ciphertext of a confirmed replacement', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-replacement-artifacts-'));
    roots.push(root);
    const keys = await generateBackupKeys();
    const name = `${randomUUID()}-r2`;
    const repository = new BackupRepository(
      join(root, 'backup'),
      join(root, 'host'),
      name,
      keys.host,
    );
    await repository.initialize(true);
    const header = await readFile(join(repository.root, 'header'));
    const bundle = await readFile(join(repository.root, 'keys'));
    await repository.initialize(true);
    await writeFile(join(repository.root, 'header'), bundle);
    await writeFile(join(repository.root, 'keys'), header);
    await expect(repository.initialize(true)).rejects.toThrow(
      'Replacement repository is not empty',
    );
    await writeFile(join(repository.root, 'header'), header);
    await writeFile(join(repository.root, 'keys'), bundle);
    await repository.initialize(true);
    expect(
      await recoverHostKeys(keys.recoveryKey, await readFile(join(repository.root, 'keys'))),
    ).toEqual(keys.host);
    await repository.capture(files(Buffer.from('replacement')), info);
    const snapshot = await readSnapshot(join(root, 'backup'), name, 1, keys.recoveryKey);
    expect(snapshot.files[0]!.path).toBe('workspace/file');
  });

  it('restores a complete snapshot with only destination and recovery key, and reuses ciphertext', async () => {
    const f = await fixture();
    const data = randomBytes(512 * 1024);
    const first = await f.repository.capture(files(data), info);
    const second = await f.repository.capture(files(data), info);
    expect(second.files[0]!.objects).toEqual(first.files[0]!.objects);
    expect((await readdir(join(f.repository.root, 'objects'))).length).toBe(
      first.files[0]!.objects.length,
    );
    await rm(join(f.root, 'host'), { recursive: true });
    const host = await recoverHostKeys(
      f.recoveryKey,
      await readFile(join(f.repository.root, 'keys')),
    );
    expect(host).toEqual(f.host);
    const snapshot = await readSnapshot(join(f.root, 'backup'), f.name, 2, f.recoveryKey);
    const chunks: Buffer[] = [];
    for await (const chunk of restoreFile(
      join(f.root, 'backup'),
      snapshot,
      snapshot.files[0]!,
      f.recoveryKey,
    ))
      chunks.push(chunk);
    expect(Buffer.concat(chunks).equals(data)).toBe(true);
  });
  it('does not publish a failed run, never reuses a reserved sequence, and repairs corrupt cached objects', async () => {
    const f = await fixture();
    const data = Buffer.from('recoverable data');
    const first = await f.repository.capture(files(data), info);
    async function* interrupted(): AsyncGenerator<CaptureFile> {
      yield* files(Buffer.from('new data'));
      throw new Error('power loss');
    }
    await expect(f.repository.capture(interrupted(), info)).rejects.toThrow('power loss');
    expect(await readdir(join(f.repository.root, 'snapshots'))).toEqual(['1-manual']);
    await writeFile(join(f.repository.root, 'objects', first.files[0]!.objects[0]!.id), 'corrupt');
    const next = await f.repository.capture(files(data), info);
    expect(next.sequence).toBe(3);
    expect(next.files[0]!.objects[0]!.id).not.toBe(first.files[0]!.objects[0]!.id);
  });
  it('rejects authenticated path traversal, cross-repository replay and conflicting paths', async () => {
    const f = await fixture();
    const snapshot = await f.repository.capture(files(Buffer.from('safe')), info);
    snapshot.files[0]!.path = '../escape';
    await writeFile(
      join(f.repository.root, 'snapshots', '1-manual'),
      await sealMetadata(f.host, Buffer.from(JSON.stringify(snapshot))),
    );
    await expect(readSnapshot(join(f.root, 'backup'), f.name, 1, f.recoveryKey)).rejects.toThrow(
      'Unsafe',
    );
    expect(() =>
      parseManifest(Buffer.from(JSON.stringify(snapshot)), `${randomUUID()}-r1`, 1),
    ).toThrow();
    snapshot.files[0]!.path = 'parent';
    snapshot.files.push({ path: 'parent/child', mode: 0o644, objects: [] });
    expect(() => parseManifest(Buffer.from(JSON.stringify(snapshot)), f.name, 1)).toThrow(
      'Conflicting',
    );
  });
  it('rejects tampered or truncated objects before yielding plaintext', async () => {
    const f = await fixture();
    const snapshot = await f.repository.capture(files(Buffer.from('safe')), info);
    const file = snapshot.files[0]!;
    await writeFile(join(f.repository.root, 'objects', file.objects[0]!.id), 'tampered');
    let yielded = false;
    await expect(
      (async () => {
        for await (const chunk of restoreFile(
          join(f.root, 'backup'),
          snapshot,
          file,
          f.recoveryKey,
        ))
          yielded = chunk.length > 0;
      })(),
    ).rejects.toThrow();
    expect(yielded).toBe(false);
  });
  it('serializes writers with a kernel lock and releases it on failure', async () => {
    const f = await fixture();
    const path = join(f.repository.root, 'lock');
    await withRepositoryLock(path, async () => {
      await expect(withRepositoryLock(path, async () => undefined)).rejects.toThrow('locked');
    });
    await expect(
      withRepositoryLock(path, async () => {
        throw new Error('interrupted');
      }),
    ).rejects.toThrow('interrupted');
    await withRepositoryLock(path, async () => undefined);
  });
});
it('packs COPY within restore limits and can reuse the complete published index', async () => {
  const f = await fixture();
  const data = randomBytes(4 * 1024 * 1024);
  async function* tables(): AsyncGenerator<CaptureFile> {
    for await (const file of files(data)) yield { ...file, path: 'database/tables/000000.copy' };
  }
  const first = await f.repository.capture(tables(), info);
  const objects = first.files[0]!.objects;
  expect(objects.length).toBeLessThanOrEqual(6);
  for (const object of objects.slice(0, -1)) {
    expect(object.plaintextBytes).toBeGreaterThanOrEqual(768 * 1024);
    expect(object.plaintextBytes).toBeLessThanOrEqual(1024 * 1024);
  }
  const second = await f.repository.capture(tables(), info);
  expect(second.files[0]!.objects).toEqual(objects);
  const chunks: Buffer[] = [];
  for await (const chunk of restoreFile(
    join(f.root, 'backup'),
    second,
    second.files[0]!,
    f.recoveryKey,
  ))
    chunks.push(chunk);
  expect(Buffer.concat(chunks).equals(data)).toBe(true);
});
it('enforces combined manifest path and byte limits before restore', () => {
  const name = randomUUID() + '-r1';
  const manifest = {
    ...info,
    repository: name,
    format: 1,
    sequence: 1,
    files: [{ path: 'keep', mode: 420, objects: [] }],
    directories: Array.from({ length: 50000 }, (_, i) => ({ path: 'd' + String(i), mode: 493 })),
  };
  expect(() => parseManifest(Buffer.from(JSON.stringify(manifest)), name, 1)).toThrow(
    'path count exceeds limit',
  );
  expect(() => parseManifest(Buffer.alloc(8 * 1024 * 1024 + 1), name, 1)).toThrow(
    'manifest exceeds limit',
  );
});

it('reuses an unfinished batch on retry without publishing the failed run', async () => {
  const f = await fixture();
  async function* batch() {
    for (const name of ['first', 'second']) {
      for await (const file of files(Buffer.from(name)))
        yield { ...file, path: 'workspace/' + name };
    }
  }
  async function* failed() {
    yield* batch();
    throw new Error('recoverable failure');
  }
  await expect(f.repository.capture(failed(), info)).rejects.toThrow('recoverable failure');
  const objects = join(f.repository.root, 'objects');
  const before = (await readdir(objects)).sort();
  expect(before).toHaveLength(2);
  expect(await readdir(join(f.repository.root, 'snapshots'))).toEqual([]);
  await f.repository.capture(batch(), info);
  expect((await readdir(objects)).sort()).toEqual(before);
});

it('removes the unpublished reference on cancellation during the final space check', async () => {
  const root = await mkdtemp(join(tmpdir(), 'verity-cancel-'));
  roots.push(root);
  const path = join(root, 'mounted');
  await mkdir(path);
  const id = randomUUID();
  await writeFile(join(path, '.verity-backup-target'), id);
  const destination = await BackupDestination.open(path, id);
  try {
    const { host } = await generateBackupKeys();
    const repo = new BackupRepository(path, join(root, 'state'), id + '-r1', host, destination);
    await repo.initialize();
    const references = join(repo.stateRoot, 'references');
    const stop = new AbortController();
    const check = destination.assertWritable.bind(destination);
    vi.spyOn(destination, 'assertWritable').mockImplementation(async (...args) => {
      const result = await check(...args);
      if ((await readdir(references)).length) stop.abort(new Error('final check'));
      return result;
    });
    await expect(
      repo.capture(files(Buffer.from('data')), info, undefined, stop.signal),
    ).rejects.toThrow('final check');
    expect(await readdir(references)).toEqual([]);
    expect(await readdir(join(repo.root, 'snapshots'))).toEqual([]);
  } finally {
    await destination.close();
  }
});
