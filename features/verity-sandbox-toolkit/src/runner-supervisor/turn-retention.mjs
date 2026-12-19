import { lstat, opendir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { SAFE_ID, logTelemetry } from './protocol.mjs';
import {
  acquireFileLock,
  activeCacheClaims,
  cacheFinalAdmissions,
  cacheScans,
  isLockBusy,
  readTurnState,
} from './turn-state.mjs';

/**
 * Retention of settled turn directories (`<runtime>/turns/<turnId>/`).
 *
 * Every turn the Runner ever ran kept its directory — request, event frames,
 * attachments — so the runtime grew without bound. A settled turn's directory
 * only serves a replay of its frame file into the Server's `runner_frames`
 * ledger. The directory is removed here once it has not changed for seven
 * days, while the Server keeps that ledger for ten
 * (packages/store/src/runner-frame-retention.ts). A file kept longer, for
 * example while the supervisor was stopped, is still safe: the Server keeps
 * each settled turn's terminal claim and answers a replay as a duplicate.
 *
 * Only a proven settlement retires a turn. A missing or unreadable state, any
 * other status, a held worker lock, or a claim or package-cache inventory in
 * progress keeps the directory and is counted instead. Turn ids are single-use
 * Server ids; the cancellation tombstone of a turn (`cancellations/`) is left in
 * place, so a late start for a retired id that was cancelled still refuses to run.
 */
export const TURN_RETENTION_MS = 7 * 24 * 60 * 60_000;
/** Directories retired per pass; each one is a recursive removal. */
export const TURN_RETENTION_MAX_REMOVALS = 64;
/** Turn states read per pass; the cursor carries the walk across passes. */
export const TURN_RETENTION_MAX_INSPECTED = 512;
export const TURN_RETENTION_INTERVAL_MS = 60 * 60_000;
/** First pass after start: recovery and adoption settle first. */
export const TURN_RETENTION_INITIAL_DELAY_MS = 10 * 60_000;
/** Bounds the byte measurement of one directory; a larger tree is still removed. */
const MEASURE_MAX_ENTRIES = 100_000;
/** A turn directory holds a handful of files; more is not a turn we recognize. */
const TURN_MAX_TOP_LEVEL_ENTRIES = 1_024;
const RETIRED_PREFIX = '.retired-';
const COUNT_CAP = 1_000_000;

/** Last completed pass per runtime, reported in the supervisor `status` response. */
export const turnRetentionReports = new Map();
const cursors = new Map();
const inFlight = new Map();

function emptyReport() {
  return {
    completedAt: 0,
    inspected: 0,
    removed: 0,
    bytesFreed: 0,
    // True once the walk reached the end of the turn list in this pass.
    wrapped: false,
    skipped: {
      unsettled: 0,
      recent: 0,
      missingState: 0,
      invalidState: 0,
      lockHeld: 0,
      busy: 0,
      failed: 0,
    },
  };
}

function bump(report, key) {
  report.skipped[key] = Math.min(COUNT_CAP, report.skipped[key] + 1);
}

/** Allocated bytes of a tree, never following links; bounded by entry count. */
async function measureTree(path, budget) {
  let stats;
  try {
    stats = await lstat(path);
  } catch {
    return 0;
  }
  if (--budget.entries < 0) return 0;
  let bytes = typeof stats.blocks === 'number' ? stats.blocks * 512 : stats.size;
  if (!stats.isDirectory() || stats.isSymbolicLink()) return bytes;
  let names;
  try {
    names = await readdir(path);
  } catch {
    return bytes;
  }
  for (const name of names) {
    if (budget.entries <= 0) break;
    bytes += await measureTree(join(path, name), budget);
  }
  return bytes;
}

async function removeTree(path) {
  const bytes = await measureTree(path, { entries: MEASURE_MAX_ENTRIES });
  await rm(path, { recursive: true, force: true });
  return bytes;
}

/** Newest modification of the directory itself and its top-level entries. */
async function newestChange(turnDir) {
  let newest = (await lstat(turnDir)).mtimeMs;
  const directory = await opendir(turnDir);
  let entries = 0;
  try {
    for await (const entry of directory) {
      if (++entries > TURN_MAX_TOP_LEVEL_ENTRIES) return undefined;
      const stats = await lstat(join(turnDir, entry.name)).catch(() => undefined);
      if (stats !== undefined) newest = Math.max(newest, stats.mtimeMs);
    }
  } finally {
    // `for await` closes the handle on completion; an early return must not leak it.
    await directory.close().catch(() => undefined);
  }
  return newest;
}

function admissionBusy(runtimeDir) {
  return (
    activeCacheClaims.has(runtimeDir) ||
    cacheFinalAdmissions.has(runtimeDir) ||
    cacheScans.has(runtimeDir)
  );
}

/**
 * Retire one turn, or name why not. The worker lock is held from the check
 * through the rename, and turn claims are fenced (the same barrier the package
 * cache inventory uses) so no claim can find the directory half-gone.
 */
async function retireTurn(runtimeDir, turnId, now, retentionMs) {
  let state;
  try {
    state = await readTurnState(runtimeDir, turnId);
  } catch {
    return 'invalidState';
  }
  if (state === undefined) return 'missingState';
  if (state.status !== 'settled') return 'unsettled';
  const turnDir = join(runtimeDir, 'turns', turnId);
  if (now - state.updatedAt < retentionMs) return 'recent';
  let newest;
  try {
    newest = await newestChange(turnDir);
  } catch {
    return 'failed';
  }
  if (newest === undefined) return 'failed';
  if (now - newest < retentionMs) return 'recent';
  if (admissionBusy(runtimeDir)) return 'busy';
  // Only an existing lock file can be held. Opening a missing one would create it
  // and bump the directory's mtime, restarting its retention on every refusal.
  const lockPath = join(turnDir, 'worker.lock');
  let lock;
  try {
    const exists = await lstat(lockPath).then(
      () => true,
      (error) => {
        if (error?.code === 'ENOENT') return false;
        throw error;
      },
    );
    if (exists) lock = await acquireFileLock(lockPath);
  } catch (error) {
    return isLockBusy(error) ? 'lockHeld' : 'failed';
  }
  let release = () => undefined;
  try {
    // Checked and taken in one synchronous step: a claim or a package-cache
    // inventory that is in progress keeps every turn for this pass.
    if (admissionBusy(runtimeDir)) return 'busy';
    const barrier = new Promise((resolveBarrier) => {
      release = resolveBarrier;
    });
    cacheFinalAdmissions.set(runtimeDir, barrier);
    try {
      let current;
      try {
        current = await readTurnState(runtimeDir, turnId);
      } catch {
        return 'invalidState';
      }
      if (current?.status !== 'settled') return 'unsettled';
      if (current.startCommandId !== state.startCommandId || current.updatedAt !== state.updatedAt)
        return 'recent';
      // A dot-prefixed name is outside SAFE_ID, so every turn listing and scan
      // stops seeing the turn the moment the rename lands; a crash before the
      // removal below leaves a leftover that the next pass sweeps.
      const retired = join(runtimeDir, 'turns', `${RETIRED_PREFIX}${turnId}`);
      await rm(retired, { recursive: true, force: true });
      await rename(turnDir, retired);
      return { retired };
    } finally {
      if (cacheFinalAdmissions.get(runtimeDir) === barrier) cacheFinalAdmissions.delete(runtimeDir);
      release();
    }
  } catch {
    return 'failed';
  } finally {
    await lock?.close().catch(() => undefined);
  }
}

async function retentionPass(runtimeDir, options) {
  const now = options.now ?? Date.now();
  const retentionMs = options.retentionMs ?? TURN_RETENTION_MS;
  const maxRemovals = options.maxRemovals ?? TURN_RETENTION_MAX_REMOVALS;
  const maxInspected = options.maxInspected ?? TURN_RETENTION_MAX_INSPECTED;
  const report = emptyReport();
  const turnsDir = join(runtimeDir, 'turns');
  let names;
  try {
    names = await readdir(turnsDir);
  } catch (error) {
    if (error?.code !== 'ENOENT') report.skipped.failed = 1;
    names = [];
  }
  for (const name of names) {
    if (report.removed >= maxRemovals) break;
    if (!name.startsWith(RETIRED_PREFIX) || !SAFE_ID.test(name.slice(RETIRED_PREFIX.length)))
      continue;
    try {
      report.bytesFreed += await removeTree(join(turnsDir, name));
      report.removed++;
    } catch {
      bump(report, 'failed');
    }
  }
  const turnIds = names.filter((name) => SAFE_ID.test(name)).sort();
  const cursor = cursors.get(runtimeDir) ?? '';
  let start = turnIds.findIndex((turnId) => turnId > cursor);
  if (start < 0) start = 0;
  let index = start;
  for (; index < turnIds.length; index++) {
    if (report.inspected >= maxInspected || report.removed >= maxRemovals) break;
    const turnId = turnIds[index];
    report.inspected++;
    const outcome = await retireTurn(runtimeDir, turnId, now, retentionMs);
    if (typeof outcome === 'string') {
      bump(report, outcome);
      continue;
    }
    try {
      report.bytesFreed += await removeTree(outcome.retired);
    } catch {
      // Retired already; the next pass sweeps the leftover.
    }
    report.removed++;
  }
  report.wrapped = index >= turnIds.length;
  if (report.wrapped) cursors.delete(runtimeDir);
  else cursors.set(runtimeDir, turnIds[index - 1] ?? cursor);
  report.completedAt = Date.now();
  turnRetentionReports.set(runtimeDir, report);
  return report;
}

/** One bounded pass; concurrent calls for the same runtime share it. */
export function retainSettledTurns(runtimeDir, options = {}) {
  const running = inFlight.get(runtimeDir);
  if (running !== undefined) return running;
  const pass = retentionPass(runtimeDir, options).finally(() => inFlight.delete(runtimeDir));
  inFlight.set(runtimeDir, pass);
  return pass;
}

/** Runs passes on a timer for the life of the supervisor; returns its stop. */
export function scheduleTurnRetention(runtimeDir, options = {}) {
  const intervalMs = options.intervalMs ?? TURN_RETENTION_INTERVAL_MS;
  let stopped = false;
  let timer;
  const arm = (delay) => {
    if (stopped) return;
    timer = setTimeout(() => {
      void retainSettledTurns(runtimeDir)
        .then((report) => {
          // One bounded line, only for a pass that removed or failed something; the
          // counters of every pass are in the `status` response.
          if (report.removed > 0 || report.skipped.failed > 0)
            logTelemetry({ event: 'turn-retention', ...report });
        })
        .catch(() => undefined)
        .finally(() => arm(intervalMs));
    }, delay);
    timer.unref?.();
  };
  arm(options.initialDelayMs ?? TURN_RETENTION_INITIAL_DELAY_MS);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
