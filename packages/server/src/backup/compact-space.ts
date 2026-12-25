import { stat, statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  BACKUP_RESERVE,
  BackupSpaceError,
  BackupDestinationError,
  type BackupDestination,
} from './destination.js';
import type { CaptureEntry } from './repository.js';
import { captureTree } from './filesystem.js';
import { openBackupPath } from './git.js';
import type { CheckoutIssues } from './compact-issues.js';

const MiB = 1024n * 1024n;
const interval = 8n * MiB;
export class StagingSpaceError extends BackupSpaceError {}
type Volume = { dev: bigint; available: bigint; freeNodes: bigint | null };
type Demand = { bytes: bigint; nodes: bigint };
export interface SpaceReport {
  destinationBytes: bigint;
  stagingBytes: bigint;
  cacheBytes: bigint;
  targetRequiredBytes: bigint;
  sharedFilesystem: boolean;
  // Gross new object, block and manifest bytes, excluding local cache and GC.
  addedBytes: bigint;
}

export class CompactEstimate {
  private raw = 0n;
  private largest = 0n;
  private git = 0n;
  private largestRepo = 0n;
  private gitNodes = 0n;
  private metadata = 0n;
  account(path: string) {
    this.metadata += 512n + BigInt(Buffer.byteLength(path)) * 4n;
  }
  add(entry: CaptureEntry, git = false) {
    this.account(entry.path);
    const bytes =
      entry.kind === 'directory'
        ? 0n
        : entry.kind === 'symlink'
          ? BigInt(Buffer.byteLength(entry.target))
          : (entry.sizeBytes ?? 0n);
    this.raw += bytes;
    if (bytes > this.largest) this.largest = bytes;
    if (git) {
      this.git += bytes + 4096n;
      this.gitNodes++;
    }
  }
  async measureGit(
    root: string,
    discoveries: Map<string, string>,
    issues: CheckoutIssues,
    signal: AbortSignal,
  ) {
    for (const [path, kind] of discoveries) {
      if (kind !== 'directory') continue;
      signal.throwIfAborted();
      const start = this.git;
      try {
        const handle = await openBackupPath(root, path, true);
        try {
          for await (const entry of captureTree('/proc/self/fd/' + handle.fd + '/.', {
            prefix: path,
            compactRestore: true,
            signal,
            excludeRegenerable: false,
            onExcluded: () => {},
            onSourceFailure: issues.source,
          }))
            this.add(entry, true);
        } finally {
          await handle.close();
        }
      } catch (error) {
        issues.source(path, error);
      }
      if (this.git - start > this.largestRepo) this.largestRepo = this.git - start;
    }
  }
  demand(database: bigint) {
    if (database < 0n) throw new Error('Invalid database size');
    // COPY text may exceed physical database size. Budget expansion and a
    // single rewindable stream. Do not assume compression or deduplication.
    const copy = (database * 3n) / 2n;
    const spool = copy > this.largest ? copy : this.largest;
    const payload = this.raw + copy;
    // pack isolates base64 data records above 64 KiB, flushing any
    // preceding metadata page. Allow both pages per 47 KiB of input
    // (including JSON framing), plus small records and reference blocks.
    const pages = 2n * (payload / (47n * 1024n)) + this.metadata / (MiB / 4n) + 512n;
    const target = {
      bytes: (payload * 3n) / 2n + this.metadata + pages * 4096n + 16n * MiB,
      nodes: pages + pages / 4096n + 260n,
    };
    // A retry can hold the old and new freeze together, but it precedes COPY.
    const temporary = spool + this.metadata * 2n;
    const stage = {
      bytes: this.git + (temporary > this.largestRepo ? temporary : this.largestRepo) + 16n * MiB,
      nodes: this.gitNodes * 2n + 128n,
    };
    const cache = { bytes: pages * 1024n + 8n * MiB, nodes: 16n };
    return { target, stage, cache };
  }
}

export function checkVolumes(
  volumes: Record<'target' | 'stage' | 'cache', Volume>,
  needs: Record<'target' | 'stage' | 'cache', Demand>,
  reserve = BACKUP_RESERVE,
) {
  const totals = new Map<bigint, Demand>();
  for (const key of ['target', 'stage', 'cache'] as const) {
    const { dev } = volumes[key];
    const total = totals.get(dev) ?? { bytes: 0n, nodes: 0n };
    total.bytes += needs[key].bytes;
    total.nodes += needs[key].nodes;
    totals.set(dev, total);
  }
  for (const key of ['target', 'stage', 'cache'] as const) {
    const { dev, available, freeNodes } = volumes[key];
    const total = totals.get(dev)!;
    const ErrorType = dev === volumes.target.dev ? BackupSpaceError : StagingSpaceError;
    if (available < total.bytes + reserve) throw new ErrorType('Insufficient compact backup space');
    if (freeNodes !== null && freeNodes < total.nodes + 64n)
      throw new ErrorType('Insufficient compact backup inodes');
  }
  return totals.get(volumes.target.dev)!.bytes;
}

async function volume(path: string): Promise<Volume> {
  const info = await stat(path, { bigint: true });
  const fs = await statfs(path, { bigint: true });
  return {
    dev: info.dev,
    available: fs.bavail * fs.bsize,
    freeNodes: fs.files === 0n ? null : fs.ffree,
  };
}
async function cacheVolume(path: string): Promise<Volume> {
  try {
    return await volume(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw error;
    return cacheVolume(dirname(path));
  }
}
export class CompactSpace {
  added = 0n;
  private untilCheck = 0n;
  private initial?: { target: Volume; stage: Volume; cache: Volume };
  constructor(
    private destination: BackupDestination,
    private run: string,
    private base: string,
    private cache: string,
  ) {}
  private async volumes() {
    await this.destination.assertPresent();
    const pinned = this.destination.pinnedPath() + '/.';
    const target = await stat(pinned, { bigint: true });
    const store = await stat(this.base, { bigint: true });
    if (target.dev !== store.dev || target.ino !== store.ino)
      throw new BackupDestinationError('Compact repository destination mismatch');
    const volumes = {
      target: await volume(pinned),
      stage: await volume(this.run),
      cache: await cacheVolume(this.cache),
    };
    if (
      this.initial &&
      (['target', 'stage', 'cache'] as const).some(
        (key) => volumes[key].dev !== this.initial![key].dev,
      )
    )
      throw new BackupDestinationError('Compact backup filesystem changed');
    return volumes;
  }
  async start(
    estimate: CompactEstimate,
    database: bigint,
    notify?: (bytes: bigint) => Promise<void>,
    source = this.run,
  ) {
    const needs = estimate.demand(database);
    const volumes = await this.volumes();
    this.initial = volumes;
    const sharedFilesystem = volumes.target.dev === (await stat(source, { bigint: true })).dev;
    const required =
      needs.target.bytes +
      (volumes.target.dev === volumes.stage.dev ? needs.stage.bytes : 0n) +
      (volumes.target.dev === volumes.cache.dev ? needs.cache.bytes : 0n);
    await notify?.(required);
    checkVolumes(await this.volumes(), needs);
    await this.destination.checkWritable();
    await this.check();
    return {
      destinationBytes: needs.target.bytes,
      stagingBytes: needs.stage.bytes,
      cacheBytes: needs.cache.bytes,
      targetRequiredBytes: required,
      sharedFilesystem,
      addedBytes: 0n,
    };
  }
  async check(repository?: string, headroom = interval) {
    if (
      repository &&
      this.initial &&
      (await stat(repository, { bigint: true })).dev !== this.initial.target.dev
    )
      throw new BackupDestinationError('Unexpected compact repository filesystem');
    const volumes = await this.volumes();
    const empty = { bytes: 0n, nodes: 32n };
    checkVolumes(volumes, { target: empty, stage: empty, cache: empty }, BACKUP_RESERVE + headroom);
    this.untilCheck = interval;
    // Every persistent file or directory charges at least one 4 KiB
    // unit. Leave headroom for shard directories, Git controls, SQLite
    // journals and temporary files even on inode-constrained volumes.
    for (const { freeNodes } of Object.values(volumes)) {
      if (freeNodes === null) continue;
      const inodeInterval = ((freeNodes - 64n) / 8n) * 4096n;
      if (inodeInterval < this.untilCheck) this.untilCheck = inodeInterval;
    }
  }
  charge = (bytes: number) => {
    this.untilCheck -= BigInt(bytes);
    if (this.untilCheck <= 0n)
      return this.check(undefined, interval + BigInt(bytes)).catch((error: unknown) => {
        // A failure querying capacity must never be treated as an unreadable checkout.
        if (error instanceof BackupSpaceError || error instanceof BackupDestinationError)
          throw error;
        throw new BackupDestinationError('Cannot verify compact backup capacity', { cause: error });
      });
  };
}
