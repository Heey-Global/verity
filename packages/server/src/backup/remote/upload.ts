import { createHash, randomBytes } from 'node:crypto';
import { sealMetadata, type BackupHostKeys } from '../crypto.js';
import { digest } from '../compact-format.js';
import { sealCatalog, type RemoteCatalog } from './catalog.js';
import { UPLOAD_CONCURRENCY, type RemoteBackupClient } from './client.js';
import {
  MISSING_BATCH,
  REFERENCES_PER_PART,
  RemoteBackupError,
  type CommitAnswer,
} from './contract.js';
import { assertPostQuantumEnvelope } from './envelope.js';
import type { LocalSnapshot, RemoteSource } from './source.js';

export interface UploadProgress {
  uploadedBytes: number;
  /** Unknown until the service said what it lacks. */
  totalBytes: number | null;
}
export interface UploadResult extends CommitAnswer {
  entry: string;
  /** Covers the uploaded revocation files; the next update is due when it changes. */
  filesDigest: string;
}
interface UploadOptions {
  client: RemoteBackupClient;
  source: RemoteSource;
  host: BackupHostKeys;
  signal: AbortSignal;
  onProgress?: (progress: UploadProgress) => void;
}

/** Sorted raw IDs without duplicates: what the service needs for its garbage collection. */
class ReferenceSet {
  private readonly chunks: Buffer[] = [];
  add(ids: Buffer): void {
    this.chunks.push(ids);
  }
  /** Sorting hides the order of the pages, and with it the shape of the snapshot. */
  sorted(): Buffer {
    const all = Buffer.concat(this.chunks);
    const count = all.length / 32;
    const order = new Uint32Array(count).map((_, index) => index);
    const at = (index: number) => all.subarray(index * 32, index * 32 + 32);
    order.sort((a, b) => at(a).compare(at(b)));
    const result = Buffer.alloc(all.length);
    let length = 0;
    for (const index of order) {
      const id = at(index);
      if (length > 0 && id.equals(result.subarray(length - 32, length))) continue;
      id.copy(result, length);
      length += 32;
    }
    return result.subarray(0, length);
  }
}

export function filesDigest(files: { path: string; bytes: Buffer }[]): string {
  const hash = createHash('sha256');
  for (const { path, bytes } of files) hash.update(`${path}\0${digest(bytes)}\n`);
  return hash.digest('hex');
}

/**
 * Uploads one complete snapshot: missing objects first, the commit that makes it visible
 * last. An interrupted upload leaves objects behind that no entry shows; the next run
 * finds them present and continues there.
 */
export async function uploadSnapshot(
  snapshot: LocalSnapshot,
  options: UploadOptions,
): Promise<UploadResult> {
  const { source, host, signal } = options;
  if (!snapshot.root.complete) throw new Error('Only complete snapshots are uploaded');
  const references = new ReferenceSet();
  const uploader = new Uploader(options);
  return uploader.drained(async () => {
    const pages = new ReferenceSet();
    // Sealed again for each upload: the local blocks are plain lists of object IDs.
    const blocks: string[] = [];
    for await (const block of source.blocks(snapshot.root)) {
      signal.throwIfAborted();
      pages.add(block);
      const sealed = await sealMetadata(host, block);
      blocks.push(await uploader.put(sealed));
      references.add(Buffer.from(blocks.at(-1)!, 'hex'));
    }
    const unique = pages.sorted();
    references.add(unique);
    await uploader.stored(unique, (id) => source.object(id));
    const files = await source.files();
    return finish('snapshot', files, uploader, references, options, {
      sequence: snapshot.root.sequence,
      root: snapshot.envelope.toString('base64'),
      blocks,
    });
  });
}

/** Device revocations reach the remote copy without waiting for the next snapshot. */
export async function uploadFiles(options: UploadOptions): Promise<UploadResult> {
  const files = await options.source.files();
  const uploader = new Uploader(options);
  return uploader.drained(() => finish('update', files, uploader, new ReferenceSet(), options));
}

async function finish(
  type: 'snapshot' | 'update',
  files: { path: string; bytes: Buffer }[],
  uploader: Uploader,
  references: ReferenceSet,
  { client, source, host, signal }: UploadOptions,
  snapshot?: RemoteCatalog['snapshot'],
): Promise<UploadResult> {
  const listed: RemoteCatalog['files'] = [];
  for (const { path, bytes } of files) {
    const object = await uploader.put(bytes);
    references.add(Buffer.from(object, 'hex'));
    listed.push({ path, object });
  }
  await uploader.idle();
  const revocations = await source.revocationCounter();
  const catalog = await sealCatalog(host, {
    kind: 'remote-entry',
    format: 1,
    repository: source.name,
    ...(snapshot === undefined ? {} : { snapshot }),
    files: listed,
    ...(revocations === undefined ? {} : { revocations }),
  });
  assertPostQuantumEnvelope(host, catalog);
  const entry = randomBytes(16).toString('hex');
  const ids = references.sorted();
  let parts = 0;
  for (let offset = 0; offset < ids.length; offset += REFERENCES_PER_PART * 32)
    await client.putReferences(
      entry,
      parts++,
      ids.subarray(offset, offset + REFERENCES_PER_PART * 32),
      signal,
    );
  await client.putCatalog(entry, catalog, signal);
  const request = { type, parts, objects: ids.length / 32, catalogDigest: digest(catalog) };
  signal.throwIfAborted();
  let answer: CommitAnswer;
  try {
    answer = await client.commit(entry, request, signal);
  } catch (error) {
    // The commit may have arrived although its answer did not; repeating it is safe.
    if (!(error instanceof RemoteBackupError) || error.code !== 'unreachable') throw error;
    answer = await client.commit(entry, request, signal);
  }
  return { ...answer, entry, filesDigest: filesDigest(files) };
}

/** Bounded parallel uploads; the first failure stops the rest and is the one reported. */
class Uploader {
  private readonly running = new Set<Promise<void>>();
  private failure: { error: unknown } | undefined;
  private uploadedBytes = 0;
  constructor(private readonly options: UploadOptions) {}

  /** One small sealed object; uploaded without asking first. */
  async put(bytes: Buffer): Promise<string> {
    // Before anything is asked or sent: blocks and files go first, so data for any other
    // recipient stops the upload without a single request.
    assertPostQuantumEnvelope(this.options.host, bytes);
    const id = digest(bytes);
    await this.schedule(() => this.transfer(id, bytes));
    return id;
  }
  async stored(ids: Buffer, read: (id: string) => Promise<Buffer>): Promise<void> {
    const { client, signal } = this.options;
    const missing: string[] = [];
    for (let offset = 0; offset < ids.length; offset += MISSING_BATCH * 32) {
      const batch: string[] = [];
      for (let at = offset; at < Math.min(ids.length, offset + MISSING_BATCH * 32); at += 32)
        batch.push(ids.toString('hex', at, at + 32));
      for (const id of await client.missing(batch, signal)) missing.push(id);
    }
    const start = this.uploadedBytes;
    let completed = 0;
    for (const id of missing)
      await this.schedule(async () => {
        await this.transfer(id, await read(id));
        const sent = this.uploadedBytes - start;
        // Page sizes vary, so the total is the average so far; it is exact at the end.
        this.options.onProgress?.({
          uploadedBytes: this.uploadedBytes,
          totalBytes: start + Math.round((sent / ++completed) * missing.length),
        });
      });
    await this.idle();
  }
  /** Runs an upload and leaves nothing behind that still sends once it is over. */
  async drained<T>(upload: () => Promise<T>): Promise<T> {
    try {
      return await upload();
    } finally {
      await Promise.all(this.running);
    }
  }
  async idle(): Promise<void> {
    await Promise.all(this.running);
    if (this.failure) throw this.failure.error;
  }
  private async transfer(id: string, bytes: Buffer): Promise<void> {
    assertPostQuantumEnvelope(this.options.host, bytes);
    await this.options.client.putObject(id, bytes, this.options.signal);
    this.uploadedBytes += bytes.length;
  }
  private async schedule(work: () => Promise<void>): Promise<void> {
    while (this.running.size >= UPLOAD_CONCURRENCY) await Promise.race(this.running);
    if (this.failure) throw this.failure.error;
    this.options.signal.throwIfAborted();
    const task: Promise<void> = work()
      .catch((error: unknown) => {
        this.failure ??= { error };
      })
      .finally(() => this.running.delete(task));
    this.running.add(task);
  }
}
