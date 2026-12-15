import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { BuildStorageCapacityError } from './build-storage-capacity-error.js';

const GiB = 1024 ** 3;
/** Observations kept per project and build inputs; the estimate is their maximum. */
const KEPT = 5;
const MAX_KEYS = 256;
const MAX_AGE_MS = 90 * 24 * 60 * 60_000;
const MAX_FILE_BYTES = 262_144;
/** A smaller draw is taken for a measurement that missed the build's writes. */
const MIN_RECORDED_PEAK = GiB;

const historySchema = z.object({
  version: z.literal(1),
  builds: z.record(
    z.string().max(512),
    z.array(z.object({ at: z.number().int().positive(), bytes: z.number().int().nonnegative() })),
  ),
});

/** What identifies comparable builds: the same project building the same inputs. */
export function buildPeakKey(projectId: string | undefined, inputs: string | undefined) {
  return projectId && inputs ? `${projectId}\n${inputs}` : undefined;
}

/**
 * Turns measured peaks into an admission estimate: the largest recent peak plus
 * a quarter and 2 GiB, and at least 4 GiB. The margin covers what a sample
 * every two seconds can miss and space other work released during the build,
 * both of which make a peak read low. There is no upper bound: a ceiling would
 * admit a build for less than it is known to have needed. Not a guarantee — the
 * live reserve check during the build stays in force.
 */
export function estimateFromPeaks(peaks: readonly number[]): number | undefined {
  if (peaks.length === 0 || !peaks.every((peak) => Number.isSafeInteger(peak) && peak >= 0))
    return undefined;
  return Math.max(4 * GiB, Math.ceil(Math.max(...peaks) * 1.25) + 2 * GiB);
}

/**
 * How much free space successful builds actually took at their peak, per
 * project and build inputs. A bounded file next to the build attempts: it is
 * evidence for an estimate, so a missing, oversized or malformed file means "no
 * evidence" and the caller's conservative heuristic applies.
 */
export class BuildPeakHistory {
  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {}

  private read(): z.infer<typeof historySchema>['builds'] {
    try {
      const input = readFileSync(this.file, 'utf8');
      if (input.length > MAX_FILE_BYTES) return {};
      return historySchema.parse(JSON.parse(input)).builds;
    } catch {
      return {};
    }
  }

  /** Peaks of comparable builds that are recent enough to describe the next one. */
  peaks(key: string): number[] {
    const oldest = this.now() - MAX_AGE_MS;
    return (this.read()[key] ?? [])
      .filter((entry) => entry.at >= oldest && entry.at <= this.now() + 60_000)
      .slice(-KEPT)
      .map((entry) => entry.bytes);
  }

  estimate(key: string | undefined): number | undefined {
    return key === undefined ? undefined : estimateFromPeaks(this.peaks(key));
  }

  /** Best effort: a history that cannot be written only costs a wider estimate. */
  record(key: string, bytes: number): void {
    if (!Number.isSafeInteger(bytes) || bytes < 0) return;
    try {
      const builds = this.read();
      const at = this.now();
      builds[key] = [...(builds[key] ?? []), { at, bytes }].slice(-KEPT);
      const newest = (entries: (typeof builds)[string]) => entries.at(-1)?.at ?? 0;
      const kept = Object.entries(builds)
        .filter(([, entries]) => newest(entries) >= at - MAX_AGE_MS)
        .sort(([, a], [, b]) => newest(b) - newest(a))
        .slice(0, MAX_KEYS);
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const temporary = `${this.file}.${String(process.pid)}.tmp`;
      try {
        writeFileSync(temporary, JSON.stringify({ version: 1, builds: Object.fromEntries(kept) }), {
          mode: 0o600,
        });
        renameSync(temporary, this.file);
      } finally {
        rmSync(temporary, { force: true });
      }
    } catch {
      /* The next build falls back to the heuristic. */
    }
  }
}

/**
 * One build's draw on free space: the level it was admitted at and the lowest
 * sample since. Their difference is recorded as the build's peak when the build
 * named its inputs and every one of its commands succeeded. A failed or
 * interrupted build stopped short of its peak, so it can never lower an
 * estimate — but it can raise one: a draw beyond every recorded peak shows that
 * the history reads low. Without that, a build stopped by the reserve check for
 * an estimate that was too small would be admitted for the same estimate, and
 * stopped again, until the history expired.
 */
export class BuildPeakTrace {
  private readonly history: BuildPeakHistory;
  private key: string | undefined;
  private from: number | undefined;
  private low = Infinity;
  private clean = true;

  constructor(file: string, now?: () => number) {
    this.history = new BuildPeakHistory(file, now);
  }

  /** The measured estimate for these inputs, when comparable builds were recorded. */
  estimate(projectId: string | undefined, inputs: string | undefined): number | undefined {
    this.key = buildPeakKey(projectId, inputs);
    return this.history.estimate(this.key);
  }

  begin(availableBytes: number): void {
    this.from = availableBytes;
    this.low = availableBytes;
  }

  sample(availableBytes: number): void {
    this.low = Math.min(this.low, availableBytes);
  }

  /**
   * Samples through a capacity check. The check that refuses measured the
   * deepest draw of all — the one that stopped the build — so its figure is
   * kept before the refusal goes on to the caller.
   */
  observe(check: () => number): void {
    try {
      this.sample(check());
    } catch (refusal) {
      if (refusal instanceof BuildStorageCapacityError && refusal.availableBytes !== undefined)
        this.sample(refusal.availableBytes);
      throw refusal;
    }
  }

  fail(): void {
    this.clean = false;
  }

  /** `last` takes one more sample; when it cannot, the earlier ones stand. */
  finish(last: () => void): void {
    if (this.key === undefined || this.from === undefined) return;
    try {
      last();
    } catch {
      /* A refused final sample does not undo a finished build. */
    }
    const drawn = Math.max(0, this.from - this.low);
    // A build without cache writes its layers again. One that drew next to
    // nothing wrote where these samples do not reach, and is not evidence.
    if (drawn < MIN_RECORDED_PEAK) return;
    const recorded = this.history.peaks(this.key);
    // A failed build is a lower bound, and only on a history it contradicts: on
    // its own it would start a history with a peak the build never reached.
    if (this.clean || (recorded.length > 0 && drawn > Math.max(...recorded)))
      this.history.record(this.key, drawn);
  }
}
