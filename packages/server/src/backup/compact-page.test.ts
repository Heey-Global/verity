import { randomBytes } from 'node:crypto';
import { zstdCompressSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { pageBytes } from './compact-format.js';
import { decodePage, encodePage } from './compact-page.js';

const data = (bytes: Buffer) => JSON.stringify({ type: 'data', bytes: bytes.toString('base64') });
const page = (...lines: string[]) => Buffer.from(lines.map((line) => line + '\n').join(''));
const file = (path: string) => JSON.stringify({ type: 'file', path, mode: 420, size: 1 });

it('restores every page byte for byte', async () => {
  const code = Buffer.from('export const value = 1;\n'.repeat(4000));
  for (const original of [
    page(
      file('a'),
      data(code),
      file('b'),
      data(Buffer.from([0])),
      file('ü'),
      data(randomBytes(70)),
    ),
    page(data(randomBytes(1024 * 1024))),
    page(JSON.stringify({ type: 'turn', id: 'only text' })),
    // A name or a message may look like a stored reference or like content.
    page(JSON.stringify({ type: 'warning', message: '{"type":"data","size":4}' })),
    page('x'.repeat(pageBytes - 1)),
  ])
    expect((await decodePage(await encodePage(original))).equals(original)).toBe(true);
});

it('stores content once and small instead of as base64', async () => {
  const code = Buffer.from(
    Array.from({ length: 4000 }, (_, i) => `const v${String(i)} = ${String(i)};\n`).join(''),
  );
  expect((await encodePage(page(file('a'), data(code)))).length).toBeLessThan(code.length / 3);
  // Nothing to gain from random bytes, but nothing to lose either: the space estimate counts on it.
  const random = randomBytes(1024 * 1024);
  expect((await encodePage(page(data(random)))).length).toBeLessThan(random.length + 512);
});

it('returns pages from before compression unchanged', async () => {
  const old = page(file('a'), data(Buffer.from('content')));
  expect(await decodePage(old)).toBe(old);
});

it('refuses damaged and oversized pages', async () => {
  const packed = (text: string | Buffer, content = '', length = text.length) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(length);
    return zstdCompressSync(Buffer.concat([head, Buffer.from(text), Buffer.from(content)]));
  };
  const reference = '{"type":"data","size":4}\n';
  expect((await decodePage(packed(reference, 'four'))).toString()).toBe(
    page(data(Buffer.from('four'))).toString(),
  );
  for (const broken of [
    packed(reference, 'fou'),
    packed(reference, 'four and more'),
    packed(reference, '', 1000),
    packed(Buffer.from([0xff, 10])),
    zstdCompressSync(Buffer.alloc(2)),
    zstdCompressSync(Buffer.alloc(pageBytes + 5)),
    packed(reference, 'four').subarray(0, 20),
  ])
    await expect(decodePage(broken)).rejects.toThrow('Invalid V2 page');
});
