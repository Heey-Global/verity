import type { BuildStorage, BuildStorageLease } from './build-storage.js';
import { buildSourceCheck, type DevcontainerBuildEvidence } from './devcontainer-build-evidence.js';

/** How long a finished build may keep its storage lease for the source checks of
 *  the replacement that uses it. A replacement reaches its last check within a
 *  container start; anything longer is a stalled caller, not a slow one. */
export const HELD_SOURCE_CHECK_LIMIT_MS = 10 * 60_000;

export interface HeldBuildSourceCheck {
  /** Compare the build snapshot with the current workspace. */
  assertSourceUnchanged(this: void): Promise<void>;
  /** Give the build slot back. Idempotent; safe on every exit path. */
  release(this: void): void;
}

/**
 * The source checks of a fresh build, run on the build's own storage lease.
 *
 * A replacement compares the build snapshot with the workspace twice: before it
 * retires the running sandbox and before it activates the new one. Each check
 * used to take a new turn in the Server's build queue, behind every other
 * project's full image build. After a Server update that queue is long, so a
 * project whose image was already built waited behind hours of other builds,
 * twice — the second time with its old sandbox already removed — while its
 * mutation barrier refused every other lifecycle action. Finished projects
 * re-entering the queue for these checks also kept it from draining.
 *
 * Keeping the lease from the build until the last check removes both waits. The
 * hold is bounded: the caller releases on every exit path, and an unreleased
 * lease is returned after {@link HELD_SOURCE_CHECK_LIMIT_MS} with a warning, so a
 * stalled replacement can never wedge every other project's build. A check that
 * runs after the release falls back to a normal queued admission, so the
 * comparison itself is never skipped.
 */
export function holdBuildSourceCheck(args: {
  evidence: DevcontainerBuildEvidence;
  source: string;
  lease: BuildStorageLease | undefined;
  storage: Pick<BuildStorage, 'admitInTurn'> | undefined;
  owner: { label: string; projectId?: string };
  limitMs?: number;
  warn?: (message: string) => void;
}): HeldBuildSourceCheck {
  let lease = args.lease;
  let checking = 0;
  let releaseRequested = false;
  const dispose = () => {
    clearTimeout(timer);
    const held = lease;
    lease = undefined;
    held?.dispose();
  };
  const release = () => {
    releaseRequested = true;
    // Never pull the directory out from under a running comparison.
    if (checking === 0) dispose();
  };
  const timer = setTimeout(() => {
    if (lease === undefined) return;
    (args.warn ?? console.warn)(
      `Build slot held for the source check of ${args.owner.label} for more than ${String(
        Math.round((args.limitMs ?? HELD_SOURCE_CHECK_LIMIT_MS) / 1000),
      )}s without being released; releasing it so other builds can proceed.`,
    );
    release();
  }, args.limitMs ?? HELD_SOURCE_CHECK_LIMIT_MS);
  timer.unref?.();
  if (lease === undefined) clearTimeout(timer);
  const queued = buildSourceCheck(args.evidence, args.source, args.storage, args.owner);
  return {
    async assertSourceUnchanged() {
      const held = lease;
      if (held === undefined) return queued();
      checking += 1;
      try {
        await args.evidence.assertSourceUnchanged(args.source, held.directory);
      } finally {
        checking -= 1;
        if (releaseRequested && checking === 0) dispose();
      }
    },
    release,
  };
}
