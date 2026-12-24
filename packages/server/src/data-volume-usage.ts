import { evidenceId } from './storage-evidence.js';
import { VolumeAttribution, type Attribution } from './data-volume-attribution.js';
import {
  CheckpointCapacityError,
  CheckpointNotFileError,
  restoreVolume,
  saveVolume,
  checkpoints,
} from './data-volume-checkpoint.js';
import { z } from 'zod';
import { LOAD_REASONS, type LoadReason, type MaintenanceLoad } from './maintenance-load.js';
import { constants } from 'node:fs';
import { open, type FileHandle, lstat, opendir } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Where the Server's data volume goes, by what holding it means.
 *
 * Build admission and low-disk warnings used to report only free space, so an
 * operator could not tell whether automatic reclamation could ever cover a
 * shortfall or whether source, history and knowledge filled the volume. This
 * module measures the volume read-only, in bounded runs that resume where the
 * previous one stopped, and publishes a breakdown only once a whole round has
 * finished. It never deletes anything.
 */

/** Data that the Server or the sandbox toolkit regenerates on demand. */
const REGENERABLE = [
  'dependencies',
  'preservedDependencies',
  'dependencyStore',
  'packageCache',
  'toolCaches',
] as const;
/** Data whose loss loses work, history or state; no automatic step removes it. */
const PROTECTED = [
  'sources',
  'git',
  'sessionHomes',
  'turns',
  'runnerState',
  'knowledge',
  'documentArchives',
  'backups',
  'buildStorage',
] as const;
/** How the last run ended. */
export const RUN_STOPS = ['budget', 'interrupted', 'complete', 'failed', 'shutdown'] as const;
type RunStop = (typeof RUN_STOPS)[number];
/** Why the next run follows the regular spacing rather than the quiet one. */
export const REGULAR_REASONS = [
  'no-signal',
  'failed',
  'checkpoint',
  'interrupted',
  'no-progress',
  ...LOAD_REASONS.map((reason) => `load-${reason}` as const),
] as const;
type RegularReason = (typeof REGULAR_REASONS)[number];
export type DataVolumeSchedule = {
  eventLoop?: ReturnType<MaintenanceLoad['diagnostics']>;
  mode: 'quiet' | 'regular';
  reason?: RegularReason;
  nextAt: string | null;
  lastRun: {
    startedAt: string;
    durationMs: number;
    entries: number;
    stop: RunStop;
    /** What paused an interrupted run. */
    cause?: LoadReason;
  } | null;
};
/** Why the last checkpoint was not restored, not used or not written. */
export type CheckpointProblem = {
  at: string;
  kind: 'restore' | 'root-changed' | 'write';
  reason: string;
};
/** An errno code such as `EACCES`, never a message that could carry a path. */
function errorReason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' && /^E[A-Z0-9]{1,15}$/.test(code) ? code : 'failed';
}
type Category = (typeof REGENERABLE)[number] | (typeof PROTECTED)[number] | 'unknown';

/** Most entries one run visits, independent of its time budget. */
const ENTRY_BUDGET = 250_000;
const TIME_BUDGET_MS = 20_000;
/** Spacing of the follow-up runs while a round is unfinished. */
const CONTINUE_AFTER_MS = 15 * 60_000;
/** Spacing instead while the Server is demonstrably quiet. */
const QUIET_CONTINUE_AFTER_MS = 5 * 60_000;
const UNKNOWN_SHOWN = 10;
/** Multi-link files remembered per round; further unknown inodes are omitted. */
const LINKED_LIMIT = 500_000;

/** Category of a path given as segments relative to the volume root. */
export function classifyDataVolumePath(segments: readonly string[]): Category {
  const [top, owner, area, ...rest] = segments;
  switch (top) {
    case 'workspaces':
      // <project>/.git/... — central store and preserved copies first: both
      // hold dependency trees but not under a `node_modules` segment.
      if (area === '.git') {
        if (rest[0] === 'verity-dependencies') return 'dependencyStore';
        if (rest[0] === 'worktrees' && rest[2] === 'verity-dependencies-preserved')
          return 'preservedDependencies';
        return 'git';
      }
      return segments.includes('node_modules') ? 'dependencies' : 'sources';
    case 'runners':
      if (owner === undefined) return 'runnerState';
      if (area === 'package-cache') return 'packageCache';
      if (area === 'session-homes') return rest[1] === 'cache' ? 'toolCaches' : 'sessionHomes';
      if (area === 'turns') return 'turns';
      return 'runnerState';
    case 'knowledge':
      return 'knowledge';
    case 'document-archives':
      return 'documentArchives';
    case 'backup-state':
      return 'backups';
    case 'build-storage':
      return 'buildStorage';
    default:
      return 'unknown';
  }
}

export interface DataVolumeBreakdown {
  attribution?: Attribution;
  volumeId?: string;
  /** When the round that produced this breakdown started and finished. */
  startedAt: string;
  observedAt: string;
  /** Run time spent on the round, excluding the pauses between runs. */
  durationMs: number;
  entries: number;
  /** Directories and entries that could not be read; their contents are not counted. */
  unreadable: number;
  /** True when more multi-link files existed than were remembered: totals omit untracked links. */
  approximate: boolean;
  untrackedLinkedEntries?: number;
  categories: Record<Category, number>;
  /** Further names of multi-link files, mostly what sessions sharing their
   *  dependency files with the central inventory would otherwise hold as copies. */
  sharedBytes: number;
  regenerableBytes: number;
  protectedBytes: number;
  unknownBytes: number;
  /** Largest unattributed top-level entries, by name under the volume root. */
  unknown: Array<{ name: string; bytes: number }>;
}

interface Pending {
  path: string;
  segments: string[];
  names?: string[];
  next: number;
  inode?: number;
  born?: number;
  slow?: boolean;
  listingRetry?: boolean;
}

export interface Round {
  skippedCheckpoints?: number;
  attribution: VolumeAttribution;
  startedAt: number;
  durationMs: number;
  entries: number;
  unreadable: number;
  approximate: boolean;
  categories: Record<Category, number>;
  shared: number;
  untrackedLinkedEntries: number;
  unknown: Map<string, number>;
  /** `dev:ino` of files with several links, so each is counted once. */
  linked: Set<string>;
  stack: Pending[];
  device: number;
  /** The root's identity: a replaced or vanished root restarts the round.
   *  Inode numbers are reused, so its creation time is part of it. */
  inode: number;
  born: number;
}

function emptyCategories(): Record<Category, number> {
  return Object.fromEntries(
    [...REGENERABLE, ...PROTECTED, 'unknown'].map((name) => [name, 0]),
  ) as Record<Category, number>;
}

export class DataVolumeUsage {
  private readonly listingWeights = new WeakMap<string[], number>();
  onPass?: () => void;
  private checkpointBytes: number | undefined;
  private lookup: ReturnType<NonNullable<typeof this.deps.listProjects>> | undefined;
  private async owners() {
    if (this.lookup || !this.deps.listProjects) throw new Error('Project lookup unavailable');
    const lookup = this.deps.listProjects().finally(() => {
      this.lookup = undefined;
    });
    this.lookup = lookup;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        lookup,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Project lookup timed out')),
            Math.min(1000, Math.max(1, (this.deps.timeBudgetMs ?? TIME_BUDGET_MS) / 10)),
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  private restored = false;
  lastPassFailed = false;
  private checkpointIssue: 'invalid' | 'write' | undefined;
  /** The latest checkpoint fault with its cause; outlives the pass that saw it. */
  private checkpointProblem: CheckpointProblem | undefined;
  private checkpointWrittenAt: number | undefined;
  private noteProblem(kind: CheckpointProblem['kind'], reason: string): void {
    this.checkpointProblem = { at: new Date().toISOString(), kind, reason };
  }
  private round: Round | undefined;
  /** Set while a run started early because the Server was quiet. */
  private quietRun = false;
  private lastRun:
    | { startedAt: number; durationMs: number; entries: number; stop: RunStop; cause?: LoadReason }
    | undefined;
  private plan:
    { mode: 'quiet' | 'regular'; reason?: RegularReason; delay: number; at: number } | undefined;
  private flight: Promise<void> | undefined;
  private continuation: ReturnType<typeof setTimeout> | undefined;
  private readonly shutdown = new AbortController();
  /** The latest finished round; never a partial one. */
  lastComplete: DataVolumeBreakdown | undefined;

  constructor(
    private readonly deps: {
      root: string;
      persist?: boolean;
      listProjects?: Parameters<VolumeAttribution['prepare']>[0];
      now?: () => number;
      timeBudgetMs?: number;
      entryBudget?: number;
      /** 0 disables continuation runs. */
      continueAfterMs?: number;
      /** Load signals; without them every continuation keeps the regular spacing. */
      load?: Pick<MaintenanceLoad, 'busy' | 'check' | 'settle'> &
        Partial<Pick<MaintenanceLoad, 'watch' | 'cancelPause' | 'diagnostics'>>;
      quietContinueAfterMs?: number;
      /** Test seams for filesystems and permissions a test cannot create. */
      lstat?: typeof lstat;
      readdir?: (path: string) => Promise<string[]>;
      linkedLimit?: number;
    },
  ) {}

  stop(): Promise<void> {
    this.shutdown.abort();
    this.deps.load?.cancelPause?.();
    clearTimeout(this.continuation);
    this.continuation = undefined;
    this.plan = undefined;
    return this.flight ?? Promise.resolve();
  }

  passStarted = 0;
  /** One bounded run; joins a run in flight. Never rejects. */
  runOnce(): Promise<void> {
    if (this.shutdown.signal.aborted) return Promise.resolve();
    if (this.flight) return this.flight;
    this.deps.load?.cancelPause?.();
    clearTimeout(this.continuation);
    this.continuation = undefined;
    this.plan = undefined;
    this.passStarted = Date.now();
    this.lastPassFailed = false;
    this.checkpointIssue = undefined;
    this.flight = this.run()
      .then(async () => {
        if (this.deps.persist && this.restored) {
          try {
            await saveVolume(this.deps.root, this.round);
            let bytes = 0;
            for (const name of checkpoints) {
              try {
                const entry = await lstat(join(this.deps.root, name));
                if (entry.isFile() && entry.nlink === 1) bytes += entry.blocks * 512;
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
              }
            }
            this.checkpointBytes = bytes;
            this.checkpointWrittenAt = Date.now();
          } catch (error) {
            this.checkpointBytes = undefined;
            this.checkpointIssue = 'write';
            this.noteProblem(
              'write',
              error instanceof CheckpointCapacityError ? 'oversized' : errorReason(error),
            );
          }
        }
      })
      .catch(() => {
        this.lastPassFailed = true;
        if (this.lastRun) this.lastRun = { ...this.lastRun, stop: 'failed' };
        // An unreadable root or a vanished volume restarts the round; the last
        // complete breakdown stays published with its own timestamp.
        this.round = undefined;
      })
      .finally(() => {
        this.flight = undefined;
        this.quietRun = false;
        // Planned before the history sample, so diagnostics read during it are current.
        this.plan =
          this.round !== undefined && !this.shutdown.signal.aborted
            ? this.planContinuation()
            : undefined;
        try {
          this.onPass?.();
        } catch {
          /* History failures must not stop scheduled measurements. */
        }
        if (this.plan) this.schedule(this.plan.delay);
      });
    return this.flight;
  }

  /** See {@link describeDataVolumeCapacity}. */
  describe(shortfallBytes?: number): string {
    return describeDataVolumeCapacity(this.lastComplete, shortfallBytes);
  }

  /** The latest complete breakdown and the unfinished round, for runtime diagnostics. */
  diagnostics(): {
    checkpointBytes?: number;
    checkpointIssue?: 'invalid' | 'write';
    checkpointProblem?: CheckpointProblem;
    checkpointWrittenAt?: string;
    complete: DataVolumeBreakdown | null;
    round: { startedAt: string; entries: number } | null;
    schedule: DataVolumeSchedule;
  } {
    return {
      ...(this.checkpointBytes !== undefined ? { checkpointBytes: this.checkpointBytes } : {}),
      ...(this.checkpointIssue ? { checkpointIssue: this.checkpointIssue } : {}),
      ...(this.checkpointProblem ? { checkpointProblem: this.checkpointProblem } : {}),
      ...(this.checkpointWrittenAt !== undefined
        ? { checkpointWrittenAt: new Date(this.checkpointWrittenAt).toISOString() }
        : {}),
      complete: this.lastComplete ?? null,
      round: this.progress(),
      schedule: {
        ...(this.deps.load?.diagnostics ? { eventLoop: this.deps.load.diagnostics() } : {}),
        mode: this.plan?.mode ?? 'regular',
        ...(this.plan?.reason ? { reason: this.plan.reason } : {}),
        nextAt: this.plan ? new Date(this.plan.at).toISOString() : null,
        lastRun: this.lastRun
          ? { ...this.lastRun, startedAt: new Date(this.lastRun.startedAt).toISOString() }
          : null,
      },
    };
  }

  /** What the storage history records for this collector at `at`. */
  historySample(at: number) {
    const r = this.round;
    return {
      scan: r ? this.publish(r, at) : this.lastComplete,
      cursor: r
        ? evidenceId(JSON.stringify(r.stack.map((f) => [f.segments, f.next, f.listingRetry])))
        : null,
      delay:
        r && !this.shutdown.signal.aborted
          ? // The latest a continuation runs: a quiet one may fall back to it.
            (this.deps.continueAfterMs ?? CONTINUE_AFTER_MS)
          : null,
    };
  }
  /** Progress of the unfinished round, for diagnostics. */
  progress(): { startedAt: string; entries: number } | null {
    return this.round
      ? { startedAt: new Date(this.round.startedAt).toISOString(), entries: this.round.entries }
      : null;
  }

  /**
   * The quiet spacing only after a run that stopped at its budget, made progress,
   * failed nothing and left the Server quiet; anything else keeps the regular one.
   */
  private planContinuation(): DataVolumeUsage['plan'] {
    const regular = this.deps.continueAfterMs ?? CONTINUE_AFTER_MS;
    if (regular <= 0) return undefined;
    const now = (this.deps.now ?? Date.now)();
    const last = this.lastRun;
    let reason: RegularReason | undefined;
    if (!this.deps.load) reason = 'no-signal';
    else if (this.lastPassFailed || !last || last.stop === 'failed') reason = 'failed';
    else if (this.checkpointIssue) reason = 'checkpoint';
    else if (last.stop === 'interrupted') reason = 'interrupted';
    else if (last.entries === 0) reason = 'no-progress';
    else {
      // CPU and event loop are judged when the pause ends: now they would
      // mostly measure this run's own work.
      const busy = this.deps.load.busy();
      if (busy) reason = `load-${busy}`;
      else this.deps.load.settle();
    }
    const quiet = Math.min(this.deps.quietContinueAfterMs ?? QUIET_CONTINUE_AFTER_MS, regular);
    return reason === undefined
      ? { mode: 'quiet', delay: quiet, at: now + quiet }
      : { mode: 'regular', reason, delay: regular, at: now + regular };
  }

  private schedule(delay: number): void {
    this.continuation = setTimeout(() => {
      this.continuation = undefined;
      const plan = this.plan;
      if (plan?.mode === 'quiet') {
        // Load may have returned during the pause: then wait out the regular spacing.
        const check = this.deps.load?.check() ?? { quiet: false, reason: 'unknown' };
        if (!check.quiet) {
          const regular = this.deps.continueAfterMs ?? CONTINUE_AFTER_MS;
          const rest = Math.max(0, regular - plan.delay);
          const now = (this.deps.now ?? Date.now)();
          this.plan = {
            mode: 'regular',
            reason: `load-${check.reason}`,
            delay: regular,
            at: now + rest,
          };
          this.schedule(rest);
          return;
        }
      }
      if (this.flight) return;
      this.quietRun = plan?.mode === 'quiet';
      void this.runOnce();
    }, delay);
    this.continuation.unref?.();
  }

  private async run(): Promise<void> {
    const now = this.deps.now ?? Date.now;
    const started = now();
    // Replaced when the run ends; a run that throws first stays failed.
    this.lastRun = { startedAt: started, durationMs: 0, entries: 0, stop: 'failed' };
    const deadline = started + (this.deps.timeBudgetMs ?? TIME_BUDGET_MS);
    const budget = this.deps.entryBudget ?? ENTRY_BUDGET;
    const root = await (this.deps.lstat ?? lstat)(this.deps.root);
    if (!root.isDirectory()) throw new Error('Data volume root is not a directory');
    if (this.deps.persist && !this.restored) {
      this.restored = true;
      try {
        this.round = await restoreVolume(
          this.deps.root,
          emptyCategories(),
          this.deps.linkedLimit ?? LINKED_LIMIT,
        );
      } catch (error) {
        this.checkpointIssue = 'invalid';
        this.noteProblem(
          'restore',
          error instanceof CheckpointCapacityError
            ? 'oversized'
            : error instanceof CheckpointNotFileError
              ? 'not-file'
              : error instanceof z.ZodError
                ? 'schema'
                : error instanceof SyntaxError
                  ? 'syntax'
                  : error instanceof Error && !('code' in error)
                    ? 'inconsistent'
                    : errorReason(error),
        );
      }
    }
    if (this.round && !this.sameRoot(root)) {
      const changed = [
        ...(root.dev !== this.round.device ? ['device'] : []),
        ...(root.ino !== this.round.inode ? ['inode'] : []),
        ...(root.birthtimeMs !== this.round.born ? ['birth'] : []),
      ];
      this.round = undefined;
      if (this.deps.persist) {
        this.checkpointIssue = 'invalid';
        this.noteProblem('root-changed', changed.join(','));
      }
    }
    if (this.round === undefined) {
      this.round = {
        attribution: new VolumeAttribution(),
        startedAt: started,
        durationMs: 0,
        entries: 0,
        unreadable: 0,
        approximate: false,
        categories: emptyCategories(),
        shared: 0,
        untrackedLinkedEntries: 0,
        unknown: new Map(),
        linked: new Set(),
        stack: [{ path: this.deps.root, segments: [], next: 0 }],
        device: root.dev,
        inode: root.ino,
        born: root.birthtimeMs,
      };
    }
    const round = this.round;
    await round.attribution.prepare(this.deps.listProjects ? () => this.owners() : undefined);
    const restoredDepth = round.stack.length;
    let visited = 0;
    let stop: RunStop = 'budget';
    let cause: LoadReason | undefined;
    const entriesBefore = round.entries;
    const endRun = () => {
      round.durationMs += now() - started;
      this.lastRun = {
        startedAt: started,
        durationMs: now() - started,
        entries: round.entries - entriesBefore,
        stop,
        ...(cause ? { cause } : {}),
      };
    };
    // Only a quiet run watches pressure; a regular run keeps its old behaviour.
    const watch = this.quietRun ? this.deps.load?.watch?.() : undefined;
    // A quiet run yields at its next entry once a build or start begins, or
    // once CPU load or event loop delay turns exceptional.
    const interrupted = () => {
      if (!this.quietRun || visited % 256 !== 0) return false;
      cause = this.deps.load?.busy() ?? watch?.pressure();
      if (cause === undefined) return false;
      stop = 'interrupted';
      return true;
    };
    // Hold each directory open during traversal. Every child is opened relative
    // to its verified parent, including ancestors of a restored frame.
    const handles: FileHandle[] = [];
    const fdPath = (handle: FileHandle) =>
      (process.platform === 'linux' ? '/proc/self/fd/' : '/dev/fd/') + handle.fd;
    try {
      while (round.stack.length > 0) {
        while (handles.length > round.stack.length) await handles.pop()!.close();
        let rejected = false;
        while (handles.length < round.stack.length) {
          const i = handles.length;
          // Bound descriptor use even with a hostile directory hierarchy.
          if (i >= 64) {
            round.unreadable++;
            for (let d = round.stack.length - 1; d >= i; d--) round.attribution.close(d);
            round.stack.length = i;
            rejected = true;
            break;
          }
          const frame = round.stack[i]!;
          const location = i
            ? join(fdPath(handles[i - 1]!), frame.segments[i - 1]!)
            : this.deps.root;
          try {
            const handle = await open(
              location,
              constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
            );
            handles.push(handle);
            const stat = await handle.stat();
            if (i && i < restoredDepth && frame.names) {
              if (this.shutdown.signal.aborted) {
                stop = 'shutdown';
                endRun();
                return;
              }
              if (this.deps.lstat) await this.deps.lstat(frame.path);
              if (now() >= deadline) {
                if (frame.slow) throw new Error('Directory validation timed out');
                frame.slow = true;
                endRun();
                return;
              }
              frame.slow = false;
            }
            if (
              stat.dev !== round.device ||
              stat.ino !== (i ? frame.inode : round.inode) ||
              stat.birthtimeMs !== (i ? frame.born : round.born)
            )
              throw new Error('Volume directory replaced');
          } catch (error) {
            if (i === 0) throw error;
            round.unreadable++;
            for (let d = round.stack.length - 1; d >= i; d--) round.attribution.close(d);
            round.stack.length = i;
            rejected = true;
            break;
          }
        }
        if (rejected) continue;
        const pinned = fdPath(handles.at(-1)!);
        const top = round.stack[round.stack.length - 1]!;
        if (top.names === undefined) {
          try {
            if (this.deps.readdir) top.names = (await this.deps.readdir(top.path)).sort();
            else {
              const names: string[] = [];
              let weight = 0;
              let allowance = 16 * 1024 * 1024;
              for (const { names: parent } of round.stack) {
                if (!parent) continue;
                const used =
                  this.listingWeights.get(parent) ??
                  parent.reduce((sum, n) => sum + 64 + n.length * 2, 0);
                this.listingWeights.set(parent, used);
                allowance -= used;
              }
              let listed = 0;
              for await (const entry of await opendir(pinned, {
                encoding: 'buffer' as BufferEncoding,
              })) {
                // Node returns Buffer names for this encoding despite the Dirent<string> declaration.
                const raw: unknown = entry.name;
                if (!Buffer.isBuffer(raw)) throw new Error('Expected raw directory entry');
                const text = raw.toString('utf8');
                const cost = 64 + text.length * 2;
                if (
                  this.shutdown.signal.aborted ||
                  (++listed % 256 === 0 && now() >= deadline && !top.listingRetry)
                ) {
                  if (this.shutdown.signal.aborted) stop = 'shutdown';
                  top.listingRetry = true;
                  endRun();
                  return;
                }
                if (
                  weight + cost > allowance ||
                  names.length >= 250000 ||
                  (listed % 256 === 0 && now() >= deadline)
                ) {
                  round.unreadable++;
                  break;
                }
                // Replacement characters may hide an invalid byte sequence.
                if (text.includes('\ufffd') && !Buffer.from(text).equals(raw)) {
                  round.unreadable++;
                  continue;
                }
                weight += cost;
                names.push(text);
              }
              this.listingWeights.set(names, weight);
              top.names = names.sort();
            }
          } catch (error) {
            // Removed or replaced since it was listed: nothing left to count. A
            // vanished root is not an empty volume; the round starts over.
            if (top.segments.length === 0) throw error;
            // An unreadable directory, such as a sandbox-private home, or one an
            // odd mount refuses, is reported as unmeasured; one entry must not
            // discard the whole round. A directory removed meanwhile is just gone.
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== 'ENOENT' && code !== 'ENOTDIR') round.unreadable++;
            round.attribution.close(top.segments.length);
            round.stack.pop();
            continue;
          }
        }
        if (top.next >= top.names.length) {
          round.attribution.close(top.segments.length);
          round.stack.pop();
          continue;
        }
        if (this.shutdown.signal.aborted) stop = 'shutdown';
        if (
          visited >= budget ||
          now() >= deadline ||
          this.shutdown.signal.aborted ||
          interrupted()
        ) {
          endRun();
          return;
        }
        const name = top.names[top.next++]!;

        const path = join(top.path, name);
        const segments = [...top.segments, name];

        let stat;
        try {
          stat = this.deps.lstat ? await this.deps.lstat(path) : await lstat(join(pinned, name));
        } catch (error) {
          visited++;
          round.entries++;
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') round.unreadable++;
          continue;
        }
        if (
          this.deps.persist &&
          !top.segments.length &&
          checkpoints.includes(name) &&
          stat.isFile() &&
          stat.nlink === 1
        ) {
          round.skippedCheckpoints = (round.skippedCheckpoints ?? 0) + 1;
          continue;
        }
        visited++;
        round.entries++;
        // Another filesystem mounted inside the volume is not the volume.
        if (stat.dev !== round.device) continue;
        if (!stat.isDirectory() && stat.nlink > 1) {
          const key = `${stat.dev}:${stat.ino}`;
          if (round.linked.has(key)) {
            round.shared += stat.blocks * 512;
            continue;
          }
          if (round.linked.size < (this.deps.linkedLimit ?? LINKED_LIMIT)) round.linked.add(key);
          else {
            round.approximate = true;
            round.untrackedLinkedEntries++;
            continue;
          }
        }
        const bytes = stat.blocks * 512;
        const category = classifyDataVolumePath(segments);
        round.categories[category] += bytes;
        round.attribution.add(
          segments,
          category,
          bytes,
          !stat.isDirectory() && stat.nlink > 1,
          stat.isDirectory(),
        );
        if (category === 'unknown')
          round.unknown.set(segments[0]!, (round.unknown.get(segments[0]!) ?? 0) + bytes);
        // Links are counted as themselves and never followed.
        if (stat.isDirectory())
          round.stack.push({ path, segments, next: 0, inode: stat.ino, born: stat.birthtimeMs });
      }
    } finally {
      watch?.stop();
      while (handles.length) await handles.pop()!.close();
    }
    stop = 'complete';
    endRun();
    // A root that vanished or was replaced mid-round left a partial count.
    if (!this.sameRoot(await (this.deps.lstat ?? lstat)(this.deps.root)))
      throw new Error('Data volume root changed during the round');
    this.lastComplete = this.publish(round, now());
    this.round = undefined;
  }

  private sameRoot(stat: { dev: number; ino: number; birthtimeMs: number }): boolean {
    return (
      this.round !== undefined &&
      stat.dev === this.round.device &&
      stat.ino === this.round.inode &&
      stat.birthtimeMs === this.round.born
    );
  }

  private publish(round: Round, at: number): DataVolumeBreakdown {
    const sum = (names: readonly Category[]) =>
      names.reduce((total, name) => total + round.categories[name], 0);
    return {
      volumeId: [round.device, round.inode, round.born].join(':'),
      attribution: {
        ...round.attribution.summary(),
        ...(round.approximate || round.unreadable ? { complete: false } : {}),
      },
      startedAt: new Date(round.startedAt).toISOString(),
      observedAt: new Date(at).toISOString(),
      durationMs: round.durationMs,
      entries: round.entries,
      unreadable: round.unreadable,
      approximate: round.approximate,
      untrackedLinkedEntries: round.untrackedLinkedEntries,
      categories: { ...round.categories },
      sharedBytes: round.shared,
      regenerableBytes: sum(REGENERABLE),
      protectedBytes: sum(PROTECTED),
      unknownBytes: round.categories.unknown,
      unknown: [...round.unknown]
        .sort((a, b) => b[1] - a[1])
        .slice(0, UNKNOWN_SHOWN)
        .map(([name, bytes]) => ({ name, bytes })),
    };
  }
}

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;

/**
 * One sentence for admission refusals and low-disk warnings: what the data
 * volume holds and, given a shortfall, whether reclaiming regenerable data
 * could cover it. Without a finished round it says so; it never reports zero.
 */
export function describeDataVolumeCapacity(
  usage: DataVolumeBreakdown | undefined,
  shortfallBytes?: number,
): string {
  if (usage === undefined) return ' Data volume breakdown is not yet complete.';
  const text =
    ` Data volume as of ${usage.observedAt}: ${gib(usage.regenerableBytes)} regenerable` +
    ` (dependencies and caches), ${gib(usage.protectedBytes)} protected` +
    ` (sources, history, homes, knowledge), ${gib(usage.unknownBytes)} unattributed` +
    (usage.approximate ? ', approximate' : '') +
    (usage.unreadable > 0 ? `; ${String(usage.unreadable)} unreadable entries not measured` : '') +
    '.';
  if (
    usage.approximate ||
    usage.unreadable > 0 ||
    shortfallBytes === undefined ||
    shortfallBytes <= 0 ||
    usage.regenerableBytes >= shortfallBytes
  )
    return text;
  const [largest] = (Object.entries(usage.categories) as Array<[Category, number]>)
    .filter(([name]) => !(REGENERABLE as readonly string[]).includes(name))
    .sort((a, b) => b[1] - a[1]);
  return (
    text +
    ` Reclaiming regenerable data-volume content cannot cover the ${gib(shortfallBytes)} shortfall;` +
    ` the largest share is ${largest![0]} (${gib(largest![1])}). Images and build cache are reported separately.`
  );
}
