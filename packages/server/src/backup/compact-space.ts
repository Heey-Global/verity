import { preservedCopies } from './preserved.js';
import { stat, statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  BACKUP_RESERVE,
  BackupSpaceError,
  BackupDestinationError,
  type BackupDestination,
  type SpaceShortage,
} from './destination.js';
import type { CaptureEntry } from './repository.js';
import { captureTree } from './filesystem.js';
import { openBackupPath } from './git.js';
import type { CheckoutIssues } from './compact-issues.js';

const MiB = 1024n * 1024n;
const interval = 8n * MiB;
/** A backup that fills the server's own disk would take the server down with it. */
const SERVER_RESERVE = 10n * 1024n * MiB;
export class StagingSpaceError extends BackupSpaceError {}
type Volume = {
  dev: bigint;
  available: bigint;
  freeNodes: bigint | null;
  /** Left free beyond the reserve, because the server itself lives here. */
  keep?: bigint;
};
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

type Role = 'target' | 'stage' | 'cache';

// Group by device just as checkVolumes does. Never expose device IDs or paths.
export function volumeBudgets(volumes: Record<Role, Volume>, needs: Record<Role, Demand>) {
  const groups = new Map<bigint, { roles: Role[]; bytes: bigint; keep: bigint }>();
  for (const role of ['target', 'stage', 'cache'] as const) {
    const { dev, keep = 0n } = volumes[role];
    const group = groups.get(dev) ?? { roles: [], bytes: 0n, keep };
    group.roles.push(role);
    group.bytes += needs[role].bytes;
    if (keep > group.keep) group.keep = keep;
    groups.set(dev, group);
  }
  return Array.from(groups.values(), ({ roles, bytes, keep }) => ({
    roles,
    plannedBytes: String(bytes),
    reserveBytes: String(BACKUP_RESERVE + keep),
    serverReserveBytes: String(keep),
    requiredFreeBytes: String(bytes + BACKUP_RESERVE + keep),
  }));
}

/** Other files below a Git directory, such as kept dependencies, compress like any content. */
function compressedByGit(path: string) {
  return /^(?:(?:worktrees\/[^/]+\/)?modules\/.+\/)?(?:lfs\/|annex\/)?objects\//.test(path);
}

export class CompactEstimate {
  private worktrees = 0n;
  private knowledge = 0n;
  private archives = 0n;
  private partial = false;
  incomplete() {
    this.partial = true;
  }
  private raw = 0n;
  private largest = 0n;
  /** With a block for each file, as the private copy takes them. */
  private git = 0n;
  private staged = 0n;
  /** What each repository still to be copied is expected to take. */
  private pending = new Map<string, bigint>();
  // A changed source or unsupported link operation can require a second copy.
  // Never lower the original budget after a failed or partial freeze.
  recordFreeze(bytes: bigint, replaced = 0n) {
    // The overlap is already covered by largestRepo in demand().
    this.staged += bytes - replaced;
    if (this.staged > this.git) this.git = this.staged;
    if (bytes > this.largestRepo) this.largestRepo = bytes;
  }
  /** All bytes below Git directories, and those of them Git has not compressed. */
  private packs = 0n;
  private gitContent = 0n;
  private largestRepo = 0n;
  private gitNodes = 0n;
  private metadata = 0n;
  private referenced = 0n;
  /** Copied, unreadable or smaller than expected: what it took is off the free space by now. */
  attempted(path: string) {
    this.pending.delete(path);
  }
  account(path: string) {
    this.metadata += 512n + BigInt(Buffer.byteLength(path)) * 4n;
  }
  add(entry: CaptureEntry & { stagedFrom?: string }, git = false, compressed = git) {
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
      // Every alias still has a directory entry and its own snapshot records.
      this.git += (entry.stagedFrom ? 0n : bytes) + 4096n;
      this.packs += bytes;
      if (!compressed) this.gitContent += bytes;
      this.gitNodes++;
    } else if (entry.path.startsWith('workspaces/') || entry.path.startsWith('sessions/'))
      this.worktrees += bytes;
    else if (entry.path.startsWith('knowledge/')) this.knowledge += bytes;
    else if (entry.path.startsWith('archives/')) this.archives += bytes;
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
            gitHardlinks: 'estimate',
            ...(path.endsWith('/.git')
              ? {
                  preserved: preservedCopies(handle, signal, (relative) =>
                    this.account(path + '/' + relative),
                  ),
                }
              : {}),
            compactRestore: true,
            signal,
            excludeRegenerable: false,
            onExcluded: () => {},
            onSourceFailure: (name, error) => {
              this.incomplete();
              issues.source(name, error);
            },
          }))
            this.add(entry, true, compressedByGit(entry.path.slice(path.length + 1)));
        } finally {
          await handle.close();
        }
      } catch (error) {
        this.incomplete();
        issues.source(path, error);
      }
      this.pending.set(path, this.git - start);
      if (this.git - start > this.largestRepo) this.largestRepo = this.git - start;
    }
  }
  /**
   * Bytes of files that Git tracks. The frozen repository holds them already, so a snapshot
   * only refers to them. Some have changed since and are stored after all, hence the tenth.
   */
  reference(tracked: bigint) {
    this.referenced = (tracked * 9n) / 10n;
  }
  /**
   * What a backup is likely to need, not the most it could. It compresses pages and stores
   * nothing twice, but neither shows before everything has been read. Half is what mixed
   * workspaces and database text came to at worst; Git objects are compressed already. A wrong
   * guess is safe: free space is checked while writing, and a run that stops for lack of it
   * removes what it wrote.
   */
  demand(database: bigint) {
    return this.budget(database, this.referenced);
  }
  /**
   * `demand` before the repositories are compared: as if Git held every other file already, so
   * an unknown comparison never counts as a shortage. Copies still ahead keep their cautious
   * budget, a block for each entry, which can refuse a capture that would only just have fit.
   */
  floor(database: bigint) {
    const { target, cache, spool } = this.budget(database, this.raw - this.packs);
    let left = 0n;
    for (const bytes of this.pending.values()) left += bytes;
    return { target, cache, stage: { bytes: left + spool.bytes, nodes: spool.nodes } };
  }
  private budget(database: bigint, referenced: bigint) {
    if (database < 0n) throw new Error('Invalid database size');
    // COPY text may exceed physical database size. Budget expansion and a
    // single rewindable stream, which is not compressed.
    const copy = (database * 3n) / 2n;
    const spool = copy > this.largest ? copy : this.largest;
    const files = this.raw - this.packs;
    const content = (files > referenced ? files - referenced : 0n) + copy + this.gitContent;
    const objects = this.packs - this.gitContent;
    const payload = content + objects;
    // pack isolates base64 data records above 64 KiB, flushing any
    // preceding metadata page. Allow both pages per 47 KiB of input
    // (including JSON framing), plus small records and reference blocks.
    const pages = 2n * (payload / (47n * 1024n)) + this.metadata / (MiB / 4n) + 512n;
    const target = {
      // An encrypted object holds at least 64 KiB of content and rounds up to a block.
      bytes: (content + this.metadata) / 2n + objects + payload / 16n + 16n * MiB,
      nodes: pages + pages / 4096n + 260n,
    };
    // A retry can hold the old and new freeze together, but it precedes COPY.
    const temporary = spool + this.metadata * 2n;
    const stage = {
      bytes: this.git + (temporary > this.largestRepo ? temporary : this.largestRepo) + 16n * MiB,
      nodes: this.gitNodes * 2n + 128n,
    };
    const cache = { bytes: pages * 1024n + 8n * MiB, nodes: 16n };
    // What is left of it once the repositories are copied.
    const rest = { bytes: temporary + 16n * MiB, nodes: 128n };
    const breakdown = {
      partial: this.partial,
      databaseBytes: String(database),
      exportBytes: String(copy),
      gitBytes: String(this.packs),
      gitContentBytes: String(this.gitContent),
      worktreeBytes: String(this.worktrees),
      knowledgeBytes: String(this.knowledge),
      archiveBytes: String(this.archives),
      unknownBytes: String(files - this.worktrees - this.knowledge - this.archives),
      referenceDiscountBytes: String(files < referenced ? files : referenced),
      metadataBytes: String(this.metadata),
      stagingGitBytes: String(this.git),
      retryBytes: String(this.largestRepo),
      spoolBytes: String(spool),
      destinationBytes: String(target.bytes),
      stagingBytes: String(stage.bytes),
      cacheBytes: String(cache.bytes),
    };
    return { target, stage, cache, spool: rest, breakdown };
  }
}

export function checkVolumes(
  volumes: Record<'target' | 'stage' | 'cache', Volume>,
  needs: Record<'target' | 'stage' | 'cache', Demand>,
  reserve = BACKUP_RESERVE,
  check: SpaceShortage['check'] = 'write',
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
    const { dev, available, freeNodes, keep = 0n } = volumes[key];
    const total = totals.get(dev)!;
    const ErrorType = dev === volumes.target.dev ? BackupSpaceError : StagingSpaceError;
    const fail = (resource: 'bytes' | 'inodes', planned: bigint, kept: bigint, free: bigint) => {
      const error = new ErrorType(
        'Insufficient compact backup ' + (resource === 'bytes' ? 'space' : 'inodes'),
      );
      error.shortage = {
        check,
        roles: (['target', 'stage', 'cache'] as const).filter((role) => volumes[role].dev === dev),
        resource,
        planned: String(planned),
        reserve: String(kept),
        available: String(free),
        missing: String(planned + kept - free),
      };
      return error;
    };
    if (available < total.bytes + reserve + keep)
      throw fail('bytes', total.bytes, reserve + keep, available);
    if (freeNodes !== null && freeNodes < total.nodes + 64n)
      throw fail('inodes', total.nodes, 64n, freeNodes);
  }
  return totals.get(volumes.target.dev)!.bytes;
}

export function serverReserve(size: bigint) {
  const share = size / 20n;
  return share < SERVER_RESERVE ? share : SERVER_RESERVE;
}
async function volume(path: string, server?: bigint): Promise<Volume> {
  const info = await stat(path, { bigint: true });
  const fs = await statfs(path, { bigint: true });
  return {
    dev: info.dev,
    available: fs.bavail * fs.bsize,
    freeNodes: fs.files === 0n ? null : fs.ffree,
    keep: info.dev === server ? serverReserve(fs.blocks * fs.bsize) : 0n,
  };
}
async function cacheVolume(path: string, server?: bigint): Promise<Volume> {
  try {
    return await volume(path, server);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw error;
    return cacheVolume(dirname(path), server);
  }
}
export type EstimateDetails = ReturnType<CompactEstimate['demand']>['breakdown'] & {
  phase: 'inventory' | 'planned';
  volumes: ReturnType<typeof volumeBudgets>;
};
type Notify = (bytes: bigint, details: EstimateDetails) => Promise<void>;
export class CompactSpace {
  added = 0n;
  private untilCheck = 0n;
  private server?: bigint;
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
      target: await volume(pinned, this.server),
      stage: await volume(this.run, this.server),
      cache: await cacheVolume(this.cache, this.server),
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
  /**
   * Before anything is written: whether the private copies of the repositories fit, and the
   * backup beside them. Copying takes hours, so a shortage certain by now must not wait.
   */
  async start(estimate: CompactEstimate, database: bigint, notify?: Notify, source = this.run) {
    this.server = (await stat(source, { bigint: true })).dev;
    this.initial = await this.volumes();
    const { stage } = estimate.demand(database);
    const none = { bytes: 0n, nodes: 0n };
    try {
      checkVolumes(this.initial, { target: none, stage, cache: none }, BACKUP_RESERVE, 'start');
      checkVolumes(this.initial, estimate.floor(database), BACKUP_RESERVE, 'start');
    } catch (error) {
      await this.report(estimate, database, notify);
      throw error;
    }
    await this.destination.checkWritable();
    await this.check();
  }
  /** Between two repositories: others use the disk too, and a copy can exceed its estimate. */
  async recheck(estimate: CompactEstimate, database: bigint, notify?: Notify) {
    const volumes = await this.volumes();
    try {
      checkVolumes(volumes, estimate.floor(database), BACKUP_RESERVE, 'copy');
    } catch (error) {
      await this.report(estimate, database, notify);
      throw error;
    }
  }
  /** A capture that stops early still has to tell the alerts and the app what it needed. */
  private async report(estimate: CompactEstimate, database: bigint, notify?: Notify) {
    const { bytes, details } = this.required(estimate, database);
    await notify?.(bytes, { ...details, phase: 'inventory' });
  }
  /** With the repositories copied: whether the rest of the backup is likely to fit. */
  async plan(estimate: CompactEstimate, database: bigint, notify?: Notify): Promise<SpaceReport> {
    const { needs, bytes, details } = this.required(estimate, database);
    await notify?.(bytes, { ...details, phase: 'planned' });
    // The copies are on the disk by now, so its free space accounts for them.
    const stage = estimate.demand(database).spool;
    checkVolumes(await this.volumes(), { ...needs, stage }, BACKUP_RESERVE, 'plan');
    await this.check();
    return {
      destinationBytes: needs.target.bytes,
      stagingBytes: needs.stage.bytes,
      cacheBytes: needs.cache.bytes,
      targetRequiredBytes: bytes,
      sharedFilesystem: this.initial!.target.dev === this.server,
      addedBytes: 0n,
    };
  }
  private required(estimate: CompactEstimate, database: bigint) {
    const { target, stage, cache, breakdown } = estimate.demand(database);
    const volumes = this.initial!;
    const bytes =
      target.bytes +
      (volumes.target.dev === volumes.stage.dev ? stage.bytes : 0n) +
      (volumes.target.dev === volumes.cache.dev ? cache.bytes : 0n);
    const needs = { target, stage, cache };
    return { needs, bytes, details: { ...breakdown, volumes: volumeBudgets(volumes, needs) } };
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
