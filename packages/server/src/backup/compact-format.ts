import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { MAX_CHUNK } from './chunking.js';
import { z } from 'zod';
import { validateBackupPath, validateRepositoryName } from './format.js';
import type { BackupHostKeys } from './crypto.js';

// 4096 references per block, 16384 blocks per root. Independent bounds for
// metadata, decrypted data, and the number of records processed by a reader.
export const blockSize = 4096;
export const pageBytes = 2 * 1024 * 1024;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().min(1).max(4096);
const path = text.refine((value) => {
  validateBackupPath(value);
  return value.split('/').length <= 256 && Buffer.from(value).toString() === value;
});
const size = z
  .number()
  .int()
  .min(0)
  .max(2 ** 44);
const mode = z.number().int().min(0).max(0o777);
const id = z.string().min(1).max(256);
const record = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('capture'),
      release: id,
      schema: z.union([id, z.number().int().safe()]),
      startedAt: z.string().datetime({ offset: true }),
      finishedAt: z.string().datetime({ offset: true }),
      databaseAt: z.string().datetime({ offset: true }),
      barrierMs: z.number().nonnegative().finite(),
      sourceRoot: text.startsWith('/'),
      architecture: z.enum(['amd64', 'arm64']),
      image: text,
      installationId: z.string().uuid(),
      keyGeneration: z.number().int().positive().max(999999999),
      caKeyPath: path,
    })
    .strict(),
  z
    .object({ type: z.literal('finished'), finishedAt: z.string().datetime({ offset: true }) })
    .strict(),
  z.object({ type: z.literal('directory'), path, mode }).strict(),
  z
    .object({ type: z.literal('link'), path, target: text.refine((t) => !t.includes('\0')) })
    .strict(),
  z.object({ type: z.literal('file'), path, mode, size, digest: hash }).strict(),
  z
    .object({
      type: z.literal('data'),
      bytes: z
        .string()
        .min(4)
        .max(1398104)
        .regex(/^[A-Za-z0-9+/]+={0,2}$/),
    })
    .strict(),
  z
    .object({
      type: z.literal('blob'),
      path,
      mode,
      size,
      digest: hash,
      git: path,
      oid: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    })
    .strict(),
  z.object({ type: z.literal('deleted'), path }).strict(),
  z.object({ type: z.literal('excluded'), path, size, lowerBound: z.boolean() }).strict(),
  z.object({ type: z.literal('project'), id, state: id, archived: z.boolean(), size }).strict(),
  z.object({ type: z.literal('ownership'), id, path }).strict(),
  z.object({ type: z.literal('turn'), id }).strict(),
  z
    .object({
      type: z.literal('git'),
      id,
      path,
      repoKey: z.string().uuid(),
      status: z.enum(['validated', 'not-validated', 'alternates-dropped', 'unstable']),
    })
    .strict(),
  z.object({ type: z.literal('pointer'), git: path, path, target: text }).strict(),
  z.object({ type: z.literal('warning'), id: id.optional(), message: text }).strict(),
  z
    .object({
      type: z.literal('incomplete'),
      path: path.optional(),
      id,
      reason: z.enum(['unstable', 'unreadable', 'invalid-git']),
    })
    .strict(),
]);
export type CompactRecord = z.infer<typeof record>;
const domain = Buffer.from('verity-backup-v2-root\0');
const rootSchema = z
  .object({
    format: z.literal(2),
    repository: id,
    sequence: z.number().int().positive().safe(),
    capturedAt: z.string().datetime({ offset: true }),
    kind: z.enum(['manual', 'scheduled', 'pre-update']),
    complete: z.boolean(),
    pages: z
      .number()
      .int()
      .positive()
      .max(blockSize * 16384),
    blocks: z.array(hash).min(1).max(16384),
  })
  .strict()
  .refine((r) => r.blocks.length === Math.ceil(r.pages / blockSize));
export type CompactRoot = z.infer<typeof rootSchema>;
export const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

export function signRoot(host: BackupHostKeys, root: CompactRoot) {
  validateRepositoryName(root.repository);
  const bytes = Buffer.from(JSON.stringify(rootSchema.parse(root)));
  const key = createPrivateKey({
    key: Buffer.from(host.signingKey, 'base64url'),
    format: 'der',
    type: 'pkcs8',
  });
  return Buffer.concat([sign(null, Buffer.concat([domain, bytes]), key), bytes]);
}
export function readRoot(key: string, envelope: Buffer, repository: string, sequence: number) {
  const bytes = envelope.subarray(64);
  if (
    envelope.length > pageBytes ||
    !verify(
      null,
      Buffer.concat([domain, bytes]),
      createPublicKey({ key: Buffer.from(key, 'base64url'), format: 'der', type: 'spki' }),
      envelope.subarray(0, 64),
    )
  )
    throw new Error('Invalid V2 root signature');
  const root = rootSchema.parse(JSON.parse(bytes.toString()));
  validateRepositoryName(repository);
  if (root.repository !== repository || root.sequence !== sequence)
    throw new Error('Wrong V2 snapshot');
  return root;
}

// Consume one page at a time. Never expose a partial stream as a verified snapshot.
export class RecordCheck {
  private remaining = 0;
  private checksum = createHash('sha256');
  private expected = '';
  private total = 0;
  private count = 0;
  private topologyBytes = 0;
  private incomplete = false;
  private finished = false;
  private previous = '';
  private directory = false;
  accept(input: unknown) {
    if (this.finished) throw new Error('Unexpected data after V2 capture');
    const item = record.parse(input);
    if (['project', 'ownership', 'git', 'pointer'].includes(item.type)) {
      this.topologyBytes += Buffer.byteLength(JSON.stringify(item));
      if (this.topologyBytes > 32 * 1024 * 1024) throw new Error('Oversized compact topology');
    }
    this.finished = item.type === 'finished';
    if (++this.count > 100_000_000) throw new Error('V2 record budget exceeded');
    if (
      item.type === 'capture' &&
      (this.count !== 1 || Date.parse(item.finishedAt) < Date.parse(item.startedAt))
    )
      throw new Error('Invalid V2 capture header');
    if (item.type === 'data') {
      const bytes = Buffer.from(item.bytes, 'base64');
      if (
        !this.remaining ||
        bytes.toString('base64') !== item.bytes ||
        bytes.length > MAX_CHUNK ||
        bytes.length > this.remaining
      )
        throw new Error('Invalid V2 chunk');
      this.checksum.update(bytes);
      this.remaining -= bytes.length;
      if (!this.remaining && this.checksum.digest('hex') !== this.expected)
        throw new Error('V2 file checksum mismatch');
      return item;
    }
    if (this.remaining) throw new Error('Missing V2 chunk');
    if (item.type === 'incomplete') this.incomplete = true;
    if (
      item.type === 'file' ||
      item.type === 'blob' ||
      item.type === 'directory' ||
      item.type === 'link'
    ) {
      // Component ordering keeps all descendants contiguous, even across pages.
      const key = item.path.replaceAll('/', '\0');
      if (key <= this.previous || (!this.directory && key.startsWith(this.previous + '\0')))
        throw new Error('Conflicting V2 paths');
      this.previous = key;
      this.directory = item.type === 'directory';
      if (item.type === 'file' || item.type === 'blob') {
        this.total += item.size;
        if (this.total > 2 ** 44) throw new Error('V2 restore size exceeded');
        if (item.type === 'file') {
          this.remaining = item.size;
          this.checksum = createHash('sha256');
          this.expected = item.digest;
          if (!item.size && this.expected !== digest(Buffer.alloc(0)))
            throw new Error('Invalid empty file');
        }
      }
    }
    return item;
  }
  finish(complete: boolean) {
    if (!this.count || this.remaining || complete === this.incomplete)
      throw new Error('Inconsistent V2 snapshot');
  }
}

export async function* pack(records: AsyncIterable<CompactRecord>, complete: () => boolean) {
  const check = new RecordCheck();
  let parts: Buffer[] = [];
  let length = 0;
  for await (const input of records) {
    const part = Buffer.from(JSON.stringify(check.accept(input)) + '\n');
    if (part.length > pageBytes) throw new Error('Oversized V2 record');
    if (
      parts.length === 2048 ||
      length + part.length > pageBytes ||
      (input.type === 'data' && part.length > 65536 && length)
    ) {
      yield Buffer.concat(parts);
      parts = [];
      length = 0;
    }
    if (input.type === 'data' && part.length > 65536) {
      yield part;
      continue;
    }
    parts.push(part);
    length += part.length;
  }
  check.finish(complete());
  if (parts.length) yield Buffer.concat(parts);
}
