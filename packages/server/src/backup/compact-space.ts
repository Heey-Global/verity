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
type Needs = Record<'target' | 'stage' | 'cache', Demand>;
type Frozen = { stagedBytes?: bigint; contentBytes?: bigint };
type Copy = { bytes: bigint; content: bigint };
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

function deviceBytes(volumes: Record<Role, Volume>, needs: Needs, dev: bigint) {
  let bytes = 0n;
  for (const role of ['target', 'stage', 'cache'] as const)
    if (volumes[role].dev === dev) bytes += needs[role].bytes;
  return bytes;
}

// Group by device just as checkVolumes does. Never expose device IDs or paths.
export function volumeBudgets(volumes: Record<Role, Volume>, phases: Needs[]) {
  const groups = new Map<bigint, { roles: Role[]; bytes: bigint; keep: bigint }>();
  for (const role of ['target', 'stage', 'cache'] as const) {
    const { dev, keep = 0n } = volumes[role];
    const group = groups.get(dev) ?? { roles: [], bytes: 0n, keep };
    group.roles.push(role);
    for (const needs of phases) {
      const bytes = deviceBytes(volumes, needs, dev);
      if (bytes > group.bytes) group.bytes = bytes;
    }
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
  private pending = new Map<string, Copy>();
  /** File contents of the finished copies, freed again as each reaches the backup. */
  private content = 0n;
  private gitFiles = 0n;
  // A changed source or unsupported link operation can require a second copy.
  // Never lower the original budget after a failed or partial freeze.
  recordFreeze(copy: Frozen, old?: Frozen) {
    const bytes = copy.stagedBytes ?? 0n,
      replaced = old?.stagedBytes ?? 0n;
    this.content += (copy.contentBytes ?? 0n) - (old?.contentBytes ?? 0n);
    // The overlap is already covered by largestRepo in demand().
    this.staged += bytes - replaced;
    if (this.staged > this.git) this.git = this.staged;
    if (bytes > this.largestRepo) this.largestRepo = bytes;
  }
  /** Every copy as if none existed yet, without counting what the finished ones will free. */
  copies(): Copy {
    return { bytes: this.git, content: this.gitFiles - this.content };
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
      if (!entry.stagedFrom) this.gitFiles += bytes;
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
      const start = this.git,
        files = this.gitFiles;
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
      this.pending.set(path, { bytes: this.git - start, content: this.gitFiles - files });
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
    const left = { bytes: 0n, content: 0n };
    for (const copy of this.pending.values()) {
      left.bytes += copy.bytes;
      left.content += copy.content;
    }
    return this.budget(database, this.raw - this.packs).phases(left);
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
    const early = this.archives + copy;
    const first = (early + this.metadata) / 2n + early / 16n + 16n * MiB;
    const least = (a: bigint, b: bigint) => (a < b ? a : b);
    // Two names of one private file: written twice, and freed only with the second.
    const aliased = this.packs - this.gitFiles;
    /**
     * Needs at the three points where the most can be in use, beyond the finished copies. Each
     * private file is deleted once the backup holds it, so the whole backup and all copies
     * never exist together. `ahead` is what is still to be copied before that.
     */
    const phases = (ahead: Copy = { bytes: 0n, content: 0n }): Needs[] => {
      const freed = this.content + ahead.content;
      const work = this.metadata * 2n + 16n * MiB;
      const need = (written: bigint, staged: bigint): Needs => ({
        target: { bytes: least(written, target.bytes), nodes: target.nodes },
        stage: { bytes: staged + work, nodes: 128n },
        cache,
      });
      return [
        // Archives and the export are written while every copy still waits.
        need(first, ahead.bytes + spool),
        // Git files move over one by one, each with its overhead and once in both places.
        need(
          first + this.packs / 16n + 2n * aliased + (this.largest * 17n) / 16n,
          ahead.bytes + this.largest,
        ),
        // At the end the copies are gone, which the staging volume gains.
        need(target.bytes, ahead.bytes - freed + this.largest),
      ];
    };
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
    return { target, stage, cache, phases, breakdown };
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

/** Checks every phase and reports the one that lacks the most. */
export function checkPhases(
  volumes: Record<Role, Volume>,
  phases: Needs[],
  check: SpaceShortage['check'],
) {
  let worst: BackupSpaceError | undefined;
  for (const needs of phases)
    try {
      checkVolumes(volumes, needs, BACKUP_RESERVE, check);
    } catch (error) {
      if (!(error instanceof BackupSpaceError)) throw error;
      const missing = (e: BackupSpaceError) => BigInt(e.shortage!.missing);
      if (
        !worst ||
        (worst.shortage!.resource === 'inodes' && error.shortage!.resource === 'bytes') ||
        (worst.shortage!.resource === error.shortage!.resource && missing(error) > missing(worst))
      )
        worst = error;
    }
  if (worst) throw worst;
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
      checkPhases(this.initial, estimate.floor(database), 'start');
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
      checkPhases(volumes, estimate.floor(database), 'copy');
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
    checkPhases(await this.volumes(), estimate.demand(database).phases(), 'plan');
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
    const { target, stage, cache, phases, breakdown } = estimate.demand(database);
    const volumes = this.initial!;
    const needs = { target, stage, cache };
    // From before the first copy: freezing them all, then writing them off one by one.
    const none = { bytes: 0n, nodes: 0n };
    const all = [{ target: none, stage, cache: none }, ...phases(estimate.copies())];
    const bytes = all
      .map((phase) => deviceBytes(volumes, phase, volumes.target.dev))
      .reduce((a, b) => (a > b ? a : b));
    return { needs, bytes, details: { ...breakdown, volumes: volumeBudgets(volumes, all) } };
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
