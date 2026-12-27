import { isUtf8 } from 'node:buffer';
import { promisify } from 'node:util';
import { constants, zstdCompress, zstdDecompress } from 'node:zlib';
import { pageBytes } from './compact-format.js';

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);

/** How a zstd frame starts. An uncompressed page starts with the brace of its first record. */
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const DATA = '{"type":"data","bytes":"';
const DATA_END = '"}';
const REFERENCE = /^\{"type":"data","size":([1-9][0-9]{0,6})\}$/;

/**
 * A page as it is stored: its text, then the content of its files, compressed together.
 *
 * Records carry content as base64, which takes a third more space and hides most
 * repetition from the compressor. Here each such record keeps only its size, and the bytes
 * follow behind the text in the same order. Reading restores the page byte for byte, so
 * signatures, checks and limits above this layer do not change.
 */
export async function encodePage(page: Buffer): Promise<Buffer> {
  const text: string[] = [];
  const content: Buffer[] = [];
  for (const line of page.toString('utf8').split('\n')) {
    if (!line.startsWith(DATA) || !line.endsWith(DATA_END)) {
      text.push(line);
      continue;
    }
    const bytes = Buffer.from(line.slice(DATA.length, -DATA_END.length), 'base64');
    content.push(bytes);
    text.push(`{"type":"data","size":${String(bytes.length)}}`);
  }
  const head = Buffer.from(text.join('\n'));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(head.length);
  return compress(Buffer.concat([length, head, ...content]), {
    params: { [constants.ZSTD_c_compressionLevel]: 3 },
  });
}

/** Pages written before compression are returned as they are. */
export async function decodePage(stored: Buffer): Promise<Buffer> {
  if (!stored.subarray(0, MAGIC.length).equals(MAGIC)) return stored;
  // Never larger than its page and the length, so this bound stops a decompression bomb.
  const packed = await decompress(stored, { maxOutputLength: pageBytes + 4 }).catch(
    () => undefined,
  );
  if (!packed || packed.length < 4) throw new Error('Invalid V2 page');
  let at = 4 + packed.readUInt32BE();
  if (at > packed.length) throw new Error('Invalid V2 page');
  const text = packed.subarray(4, at);
  if (!isUtf8(text)) throw new Error('Invalid V2 page');
  const lines = text
    .toString()
    .split('\n')
    .map((line) => {
      const size = REFERENCE.exec(line)?.[1];
      if (size === undefined) return line;
      const end = at + Number(size);
      if (end > packed.length) throw new Error('Invalid V2 page');
      const record = DATA + packed.toString('base64', at, end) + DATA_END;
      at = end;
      return record;
    });
  if (at !== packed.length) throw new Error('Invalid V2 page');
  return Buffer.from(lines.join('\n'));
}
