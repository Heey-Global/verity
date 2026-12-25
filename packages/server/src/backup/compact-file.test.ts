import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import { compactFile } from './compact-file.js';
import { digest, RecordCheck } from './compact-format.js';
import { BackupFileChangedError } from './capture-errors.js';
import { MAX_CHUNK } from './chunking.js';
const data = Buffer.from('abc\n');
const candidate = {
  git: 'workspaces/p/.git',
  oid: 'a'.repeat(40),
  digest: digest(data),
  size: data.length,
};
const file = { path: 'workspaces/p/run', mode: 0o755 };
const signal = new AbortController().signal;
it('references only matching raw bytes after a stable retry', async () => {
  const source = async function* (attempt: number) {
    yield data;
    if (!attempt) throw new BackupFileChangedError();
  };
  expect(await collect(compactFile({ ...file, source }, '', signal, candidate))).toEqual([
    { type: 'blob', ...file, ...candidate },
  ]);
});
it('keeps ignored, transformed and same-size changed bytes verbatim', async () => {
  for (const bytes of [Buffer.from('abc\r\n'), Buffer.from('xyz\n'), Buffer.alloc(0)]) {
    const source = async function* () {
      yield bytes;
    };
    const records = await collect(
      compactFile({ ...file, path: 'workspaces/p/.env', source }, '', signal, candidate),
    );
    expect(records[0]).toMatchObject({ type: 'file', digest: digest(bytes) });
    const check = new RecordCheck();
    records.forEach((r) => check.accept(r));
    check.finish(true);
  }
});
it('never emits a header for a persistently changing file', async () => {
  const source = async function* () {
    yield data;
  };
  await expect(
    compactFile({ ...file, source, unstable: () => true }, '', signal).next(),
  ).rejects.toThrow(BackupFileChangedError);
});
it('streams one-shot COPY data and cleans up on cancellation', async () => {
  const run = await mkdtemp(join(tmpdir(), 'compact-file-'));
  try {
    const bytes = Buffer.alloc(MAX_CHUNK + 42, 13);
    const source = async function* () {
      yield bytes;
    };
    const capture = () => ({ ...file, path: 'database/table', source: source() });
    const check = new RecordCheck();
    for await (const record of compactFile(capture(), run, signal)) check.accept(record);
    check.finish(true);
    const abort = new AbortController();
    const stream = compactFile(capture(), run, abort.signal);
    expect((await stream.next()).value).toMatchObject({ digest: digest(bytes) });
    abort.abort();
    await expect(stream.next()).rejects.toThrow();
    expect(await readdir(run)).toEqual([]);
  } finally {
    await rm(run, { recursive: true, force: true });
  }
});
async function collect<T>(input: AsyncIterable<T>) {
  const result: T[] = [];
  for await (const item of input) result.push(item);
  return result;
}
it('applies the restore topology budget during capture', () => {
  const check = new RecordCheck();
  const item = {
    type: 'project',
    id: 'a'.repeat(256),
    state: 'b'.repeat(256),
    size: 0,
    archived: false,
  };
  expect(() => {
    for (let n = 0; n < 65000; n++) check.accept(item);
  }).toThrow('Oversized compact topology');
});
it('isolates only failed source reads before emitting a header', async () => {
  const failures: string[] = [];
  let attempts = 0;
  const source = async function* () {
    attempts++;
    yield data;
    throw new BackupFileChangedError();
  };
  const report = (path: string) => failures.push(path);
  expect(await collect(compactFile({ ...file, source }, '', signal, undefined, report))).toEqual(
    [],
  );
  expect(attempts).toBe(3);
  expect(failures).toEqual([file.path]);
  const large = async function* () {
    yield Buffer.alloc(MAX_CHUNK + 1);
  };
  await expect(
    collect(compactFile({ ...file, source: large }, '/missing/spool', signal, undefined, report)),
  ).rejects.toMatchObject({ code: 'ENOENT' });
  expect(failures).toHaveLength(1);
});
