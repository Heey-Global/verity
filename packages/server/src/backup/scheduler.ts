import { GitDiagnostics } from './git-diagnostics.js';
import { recordFailure, type Attempt, type CaptureStage } from './diagnostics.js';
export const DEFAULT_BACKUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const BACKUP_RUN_TIMEOUT_MS = 6 * 60 * 60 * 1000;
const FIRST_RETRY_MS = 15 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
export interface BackupScheduleState {
  intervalMs: number;
  paused: boolean;
  lastSuccess: number | null;
  attempt?: Attempt | undefined;
  lastAttempt: number | null;
  failures: number;
}
export interface BackupScheduleDependencies {
  load: () => Promise<BackupScheduleState>;
  update: (
    change: (state: BackupScheduleState) => BackupScheduleState,
  ) => Promise<BackupScheduleState>;
  capture: (
    signal: AbortSignal,
    stage: (value: CaptureStage) => void,
    kind: 'manual' | 'scheduled',
    deadline: number,
    onGitCheck: GitDiagnostics['observe'],
  ) => Promise<void>;
  maintain: () => Promise<void>;
  syncRevocations: () => Promise<void>;
  now?: () => number;
  shutdown?: AbortSignal;
}
export function validateScheduleState(state: BackupScheduleState): void {
  if (
    !Number.isSafeInteger(state.intervalMs) ||
    state.intervalMs < 60 * 60 * 1000 ||
    state.intervalMs > DAY ||
    typeof state.paused !== 'boolean' ||
    !Number.isSafeInteger(state.failures) ||
    state.failures < 0 ||
    [state.lastSuccess, state.lastAttempt].some(
      (value) => value !== null && (!Number.isSafeInteger(value) || value < 0),
    )
  )
    throw new Error('Invalid backup schedule state');
}
/** Before the first success, staleness counts from when backups were configured. */
export function backupScheduleAlerts(
  state: BackupScheduleState,
  now: number,
  configuredAt: number,
  incompleteActive = false,
): string[] {
  validateScheduleState(state);
  if (state.paused) return [];
  const alerts: string[] = [];
  // The reservation replaces the diagnostic while retrying. Keep the
  // notification episode until a full success clears the failure count.
  if (state.attempt?.failure?.reason === 'incomplete' || (incompleteActive && state.failures > 0))
    alerts.push('incomplete-backup');
  if (state.failures >= 2) alerts.push('consecutive-failures');
  if (now - (state.lastSuccess ?? configuredAt) >= Math.min(2 * state.intervalMs, 2 * DAY))
    alerts.push('stale-backup');
  return alerts;
}

/** Resolves when `work` settles either way; rejects once `signal` aborts first. */
export function settledUnlessAborted(work: Promise<unknown>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      try {
        signal.throwIfAborted();
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    };
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    // The listener goes with the wait, so repeated waits do not pile up on the signal.
    void work
      .catch(() => undefined)
      .then(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      });
  });
}

export function nextAttemptAt(state: BackupScheduleState): number | null {
  if (state.paused) return null;
  const backoff = Math.min(
    FIRST_RETRY_MS * 2 ** Math.min(state.failures - 1, 10),
    state.intervalMs,
  );
  const next =
    state.failures > 0 && state.lastAttempt !== null
      ? state.lastAttempt + backoff
      : (state.lastSuccess ?? -state.intervalMs) + state.intervalMs;
  return next;
}

/** Tick from the Server timer. Persisted attempts survive restart; one overdue run catches up. */
export class BackupScheduler {
  private active: Promise<void> | undefined;
  private started: number | null = null;
  get startedAt(): number | null {
    return this.started;
  }
  private readonly now: () => number;
  constructor(private readonly dependencies: BackupScheduleDependencies) {
    this.now = dependencies.now ?? Date.now;
  }
  /** True only while an attempt is reserved or running. */
  get capturing(): boolean {
    return this.started !== null;
  }
  tick(manual?: (startedAt: number) => void): Promise<void> {
    if (this.active)
      return manual ? Promise.reject(new Error('Backup already running')) : this.active;
    const active = this.runTick(manual);
    this.active = active;
    void active
      .finally(() => {
        if (this.active === active) this.active = undefined;
      })
      .catch(() => undefined);
    return active;
  }
  private async runTick(manual?: (startedAt: number) => void): Promise<void> {
    // Pausing capture must never pause revocation durability.
    if (!manual) await this.dependencies.syncRevocations();
    const state = await this.dependencies.load();
    validateScheduleState(state);

    const now = this.now();
    const due = (state: BackupScheduleState): boolean => {
      const next = nextAttemptAt(state);
      return !!manual || (next !== null && now >= next);
    };
    if (!due(state)) return;
    // Reserve an attempt before starting work. A crash is retried after the first backoff.
    let reserved = false;
    let finished: BackupScheduleState;
    let skipMaintenance: boolean;
    this.started = now;
    try {
      await this.dependencies.update((current) => {
        validateScheduleState(current);
        if (!due(current)) return current;
        reserved = true;
        return {
          ...current,
          lastAttempt: now,
          attempt: { startedAt: now, failure: { stage: 'preparation', reason: 'interrupted' } },
          failures: Math.min(current.failures + 1, 1000000),
        };
      });
      if (!reserved) return;
      manual?.(now);

      const deadline = performance.now() + BACKUP_RUN_TIMEOUT_MS;
      const timeout = AbortSignal.timeout(BACKUP_RUN_TIMEOUT_MS);
      const signal = this.dependencies.shutdown
        ? AbortSignal.any([timeout, this.dependencies.shutdown])
        : timeout;
      let stage: CaptureStage = 'preparation';
      const git = new GitDiagnostics();
      try {
        // Include manual preparation failures in the acknowledged attempt.
        if (manual) {
          // Revocation delivery is shared with the outbox. Bound our wait without
          // cancelling publication, and propagate any delivery error before capture.
          const sync = this.dependencies.syncRevocations();
          await settledUnlessAborted(sync, signal);
          await sync;
          signal.throwIfAborted();
        }
        await this.dependencies.capture(
          signal,
          (value) => {
            stage = value;
          },
          manual ? 'manual' : 'scheduled',
          deadline,
          git.observe,
        );
        // Capture checks cancellation before publishing. Once it resolves the
        // snapshot is committed, even if the deadline elapsed during cleanup.
        skipMaintenance = signal.aborted;
      } catch (error) {
        const failure = recordFailure(
          manual ? 'manual' : 'scheduled',
          now,
          error,
          stage,
          signal,
          git,
        );
        await this.dependencies.update((current) => ({
          ...current,
          attempt: { startedAt: now, failure, ...git.details() },
        }));
        // The attempt was durably recorded already. Never prune after a failed capture.
        return;
      }
      finished = await this.dependencies.update((current) => {
        validateScheduleState(current);
        return {
          ...current,
          attempt: { startedAt: now, failure: null, ...git.details() },
          lastSuccess: this.now(),
          failures: 0,
        };
      });
    } finally {
      this.started = null;
    }
    // A pause selected during capture also prevents its subsequent retention and GC.
    if (!finished.paused && !skipMaintenance) await this.dependencies.maintain();
  }
}
