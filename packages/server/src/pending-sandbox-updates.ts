import { randomUUID } from 'node:crypto';
import type { PendingSandboxUpdateRecord } from '@verity/store';

/** Quick checks first: most uncertainty is one late probe. */
const QUICK_RETRIES_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;
const LATER_RETRY_MS = 30_000;
/** After this the person decides again; the sandbox was not touched. */
export const ACTIVITY_CHECK_DEADLINE_MS = 10 * 60_000;

/**
 * - `finished`: the update ran, joined a running one, or no longer applies;
 * - `unconfirmed`: activity still cannot be verified, check again later;
 * - `failed`: the update was tried and failed, with a message for the person.
 */
export type PendingUpdateOutcome =
  { state: 'finished' } | { state: 'unconfirmed' } | { state: 'failed'; error: string };

interface PendingStore {
  list(): Promise<Map<string, PendingSandboxUpdateRecord>>;
  set(projectId: string, value: PendingSandboxUpdateRecord): Promise<void>;
  clear(projectId: string): Promise<void>;
}

/**
 * Updates people asked for while project activity could not be verified. They
 * are checked again outside the project's mutation barrier and start by
 * themselves once the check answers. Nothing here ever treats an unverified
 * project as idle: when the deadline passes, the request ends instead.
 */
export class PendingSandboxUpdates {
  private readonly entries = new Map<string, PendingSandboxUpdateRecord>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly running = new Set<string>();
  private readonly writes = new Map<string, Promise<void>>();
  private closed = false;

  constructor(
    private readonly options: {
      store: PendingStore | undefined;
      run: (
        projectId: string,
        request: PendingSandboxUpdateRecord,
        /** Call right before the sandbox may change; false when the request ended. */
        begin: () => Promise<boolean>,
      ) => Promise<PendingUpdateOutcome>;
      now?: () => number;
      onError?: (projectId: string | undefined, error: unknown) => void;
    },
  ) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** What to show; nothing while the update itself runs and reports progress. */
  get(projectId: string): Readonly<PendingSandboxUpdateRecord> | undefined {
    return this.running.has(projectId) ? undefined : this.entries.get(projectId);
  }

  async add(
    projectId: string,
    request: Pick<
      PendingSandboxUpdateRecord,
      'userId' | 'forceRebuild' | 'confirmWarnings' | 'interruptServices' | 'consent'
    >,
  ): Promise<void> {
    if (this.closed) return;
    const entry: PendingSandboxUpdateRecord = {
      ...request,
      state: 'checking',
      attemptId: randomUUID(),
      since: this.now(),
      attempts: 0,
    };
    this.entries.set(projectId, entry);
    await this.save(projectId, entry);
    this.schedule(projectId, entry);
  }

  /** The person or another operation decided otherwise. */
  async cancel(projectId: string): Promise<void> {
    clearTimeout(this.timers.get(projectId));
    this.timers.delete(projectId);
    if (!this.entries.delete(projectId)) return;
    await this.write(projectId, (store) => store.clear(projectId)).catch((error: unknown) =>
      this.options.onError?.(projectId, error),
    );
  }

  /** Continue after a Server restart, on the clock the request started with. */
  async restore(): Promise<void> {
    try {
      for (const [projectId, entry] of (await this.options.store?.list()) ?? []) {
        if (this.closed || this.entries.has(projectId)) continue;
        this.entries.set(projectId, entry);
        if (entry.state === 'checking') this.schedule(projectId, entry);
      }
    } catch (error) {
      this.options.onError?.(undefined, error);
    }
  }

  close(): void {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  /** In order per project: pooled connections could otherwise let an earlier save
   *  land after the delete, and a restart would revive an answered request. */
  private write(projectId: string, work: (store: PendingStore) => Promise<void>): Promise<void> {
    const store = this.options.store;
    if (!store) return Promise.resolve();
    const next = (this.writes.get(projectId) ?? Promise.resolve()).then(() => work(store));
    const settled = next.catch(() => undefined);
    this.writes.set(projectId, settled);
    void settled.then(() => {
      if (this.writes.get(projectId) === settled) this.writes.delete(projectId);
    });
    return next;
  }

  private async save(projectId: string, entry: PendingSandboxUpdateRecord): Promise<void> {
    // Memory keeps the request going; only a restart would lose it.
    await this.write(projectId, (store) => store.set(projectId, entry)).catch((error: unknown) =>
      this.options.onError?.(projectId, error),
    );
  }

  private schedule(projectId: string, entry: PendingSandboxUpdateRecord): void {
    if (this.closed || this.entries.get(projectId) !== entry) return;
    clearTimeout(this.timers.get(projectId));
    const timer = setTimeout(
      () => void this.check(projectId, entry),
      QUICK_RETRIES_MS[entry.attempts] ?? LATER_RETRY_MS,
    );
    timer.unref?.();
    this.timers.set(projectId, timer);
  }

  private async settle(
    projectId: string,
    entry: PendingSandboxUpdateRecord,
    next: PendingSandboxUpdateRecord,
  ): Promise<void> {
    if (this.entries.get(projectId) !== entry) return;
    this.entries.set(projectId, next);
    await this.save(projectId, next);
    if (next.state === 'checking') this.schedule(projectId, next);
  }

  private async check(projectId: string, entry: PendingSandboxUpdateRecord): Promise<void> {
    if (this.closed || this.entries.get(projectId) !== entry) return;
    // Decided before the check, so an update never starts after its deadline.
    if (this.now() - entry.since >= ACTIVITY_CHECK_DEADLINE_MS) {
      await this.settle(projectId, entry, {
        ...entry,
        state: 'timed_out',
        settledAt: this.now(),
      });
      return;
    }
    let outcome: PendingUpdateOutcome;
    let began = false;
    try {
      outcome = await this.options.run(projectId, entry, async () => {
        if (this.closed || this.entries.get(projectId) !== entry) return false;
        this.running.add(projectId);
        // From here on the provisioner owns the attempt. A restart must not run
        // it a second time from this record.
        await this.write(projectId, (store) => store.clear(projectId));
        // Someone may have paused or asked anew while the record was removed.
        if (this.entries.get(projectId) !== entry) return false;
        // Shutting down is no decision: the next process continues the request.
        if (this.closed) await this.save(projectId, entry);
        else began = true;
        return began;
      });
    } catch (error) {
      this.options.onError?.(projectId, error);
      outcome = { state: 'unconfirmed' };
    } finally {
      this.running.delete(projectId);
    }
    if (this.entries.get(projectId) !== entry || (this.closed && !began)) return;
    if (outcome.state === 'finished') await this.cancel(projectId);
    else if (outcome.state === 'failed')
      await this.settle(projectId, entry, {
        ...entry,
        state: 'failed',
        settledAt: this.now(),
        error: outcome.error,
      });
    else await this.settle(projectId, entry, { ...entry, attempts: entry.attempts + 1 });
  }
}

// The status view and the live events are built apart from the routes; the
// provisioner is what all of them share.
const registry = new WeakMap<object, PendingSandboxUpdates>();
export function registerPendingSandboxUpdates(owner: object, updates: PendingSandboxUpdates): void {
  registry.set(owner, updates);
}
/** Database and Server clocks may differ by this much. */
const CLOCK_TOLERANCE_MS = 5_000;

/**
 * The request to show for a project. An update that ended is dropped once it has
 * nothing left to say: the sandbox is up to date, or changed since. Neither
 * answers a rebuild, so its result stays until someone retries or pauses.
 */
export function pendingSandboxUpdate(
  owner: object | undefined,
  project: { id: string; stateChangedAt: Date },
  current: boolean,
): Readonly<PendingSandboxUpdateRecord> | undefined {
  const updates = owner === undefined ? undefined : registry.get(owner);
  const entry = updates?.get(project.id);
  if (
    entry?.settledAt !== undefined &&
    !entry.forceRebuild &&
    (current || project.stateChangedAt.getTime() > entry.settledAt + CLOCK_TOLERANCE_MS)
  ) {
    void updates?.cancel(project.id);
    return undefined;
  }
  return entry;
}
