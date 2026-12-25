import type { CleanupReason, TerminationBlocker } from './deletion-diagnostics.js';
import type { EventStore, SessionRecord } from '@verity/store';

export interface SessionDeletionPayload {
  session: Pick<SessionRecord, 'sessionId' | 'worktree' | 'projectId' | 'model'>;
  previewIds: string[];
  cleanupRunners?: string[];
  runnerIdentity?: { turnId: string; startCommandId: string };
  terminationConfirmed?: boolean;
  terminationBlocker?: TerminationBlocker;
  artifactBindings?: { backend: string; backendSessionId: string }[];
  legacyArtifactsRequired?: boolean;
  legacyArtifactsPurged?: boolean;
  purgedArtifactBindings?: { backend: string; backendSessionId: string }[];
  reason?: CleanupReason;
  queuedAt?: number;
  lastSlotAt?: number;
  retryAt?: number;
  failures?: number;
  managed?: { sessionId: string; projectId: string | null; instanceIds: string[] };
}

export class SessionDeletionDeadlineError extends Error {
  constructor() {
    super('Verity is busy and could not confirm the deletion yet; try again in a moment');
  }
}

/**
 * The answer once the durable tombstone exists but the logical delete has not
 * finished: the deletion is owned by the server and completes (or is resumed)
 * without the client, so reporting it as a failure would be false.
 */
export function acceptedSessionDeletion(sessionId: string) {
  return { sessionId, cleanup: 'pending' as const, deletion: 'pending' as const };
}

/** A deadline bounds the caller, never releases ownership of the unfinished operation. */
export async function deletionDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new SessionDeletionDeadlineError()), ms);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Durable logical deletes and physical cleanup have independent ownership. */
export function createSessionDeletionManager(options: {
  store: Pick<
    EventStore,
    | 'queueSessionDeletion'
    | 'listPendingSessionDeletions'
    | 'finishSessionDeletionCleanup'
    | 'deleteSession'
    | 'getSession'
    | 'updateSessionDeletionPayload'
    | 'getSessionDeletion'
    | 'withSessionDeletionCleanup'
  >;
  fence: (id: string) => void;
  stop: (id: string) => Promise<boolean>;
  terminationConfirmed?: (id: string) => boolean;
  confirmTermination?: (payload: SessionDeletionPayload) => Promise<boolean>;
  capture: (session: SessionRecord) => Promise<SessionDeletionPayload>;
  prepare: (id: string, payload: SessionDeletionPayload) => Promise<void>;
  beforeDelete?: (id: string, payload: SessionDeletionPayload) => Promise<void>;
  cleanup: (payload: SessionDeletionPayload, terminationConfirmed: boolean) => Promise<boolean>;
  releasePublications?: (payload: SessionDeletionPayload) => Promise<boolean>;
  report: (
    id: string,
    phase: string,
    outcome: string,
    elapsedMs: number,
    error?: unknown,
    reason?: CleanupReason,
  ) => void;
  deadlineMs?: number;
  stopDeadlineMs?: number;
}) {
  const logical = new Map<string, Promise<void>>();
  // Whether the running logical work for an id has a durable tombstone behind it.
  const admissions = new Map<string, { admitted: boolean }>();
  const cleaning = new Map<string, Promise<void>>();
  const confirmed = new Set<string>();
  const artifactPurges = new Map<string, Promise<void>>();
  const retryAt = new Map<string, number>();
  const failures = new Map<string, number>();
  let closing = false;
  const maxConcurrentCleanups = 2;
  let physicalCleanups = 0;
  const phase = async <T>(
    id: string,
    name: string,
    work: () => Promise<T>,
    blocker?: () => CleanupReason | undefined,
  ): Promise<T> => {
    const started = Date.now();
    options.report(id, name, 'started', 0);
    const watchdog = setTimeout(
      () => options.report(id, name, 'deadline', Date.now() - started),
      options.deadlineMs ?? 15_000,
    );
    watchdog.unref();
    try {
      const result = await work();
      if (result === false && blocker)
        options.report(id, name, 'deferred', Date.now() - started, undefined, blocker());
      else if (result !== false || name !== 'stop-turn')
        options.report(id, name, 'completed', Date.now() - started);
      return result;
    } catch (error) {
      options.report(id, name, 'failed', Date.now() - started, error);
      throw error;
    } finally {
      clearTimeout(watchdog);
    }
  };
  const needsLegacyPurge = (payload: SessionDeletionPayload): boolean =>
    (payload.legacyArtifactsRequired === true || options.beforeDelete !== undefined) &&
    (!payload.legacyArtifactsPurged ||
      (payload.artifactBindings ?? []).some(
        (binding) =>
          !(payload.purgedArtifactBindings ?? []).some(
            (purged) =>
              purged.backend === binding.backend &&
              purged.backendSessionId === binding.backendSessionId,
          ),
      ));
  const purgeLegacy = async (id: string, payload: SessionDeletionPayload): Promise<void> => {
    if (!options.beforeDelete)
      throw new Error('Pending artifact purge requires its configured callback');
    await phase(id, 'legacy-artifacts', () => options.beforeDelete!(id, payload));
    await options.store.updateSessionDeletionPayload(
      id,
      JSON.stringify({
        ...payload,
        legacyArtifactsPurged: true,
        purgedArtifactBindings: payload.artifactBindings ?? [],
      }),
    );
    payload.legacyArtifactsPurged = true;
    payload.purgedArtifactBindings = payload.artifactBindings ?? [];
  };
  const purgeBeforeLogicalDelete = (id: string, payload: SessionDeletionPayload): Promise<void> => {
    const existing = artifactPurges.get(id);
    if (existing) return existing;
    if (physicalCleanups >= maxConcurrentCleanups) return Promise.resolve();
    physicalCleanups += 1;
    const work = options.store
      .withSessionDeletionCleanup(id, async (retained) => {
        Object.assign(payload, JSON.parse(retained) as SessionDeletionPayload);
        if (needsLegacyPurge(payload)) await purgeLegacy(id, payload);
        // The session still exists; only this purge step is finished.
        return false;
      })
      .then(() => undefined)
      .finally(() => {
        physicalCleanups -= 1;
        if (artifactPurges.get(id) === work) artifactPurges.delete(id);
      });
    artifactPurges.set(id, work);
    return work;
  };
  const finishLogical = async (id: string, payload: SessionDeletionPayload) => {
    options.fence(id);
    // The cascade captures late publications and bindings atomically. If a
    // different server already committed it, refresh that snapshot before use.
    if (!(await options.store.getSession(id))) {
      const retained = await options.store.getSessionDeletion(id);
      if (retained?.cleanupPending)
        Object.assign(payload, JSON.parse(retained.payload) as SessionDeletionPayload);
      return;
    }
    const stopped =
      payload.terminationConfirmed === true ||
      (await phase(id, 'stop-turn', () =>
        deletionDeadline(options.stop(id), options.stopDeadlineMs ?? 10_000),
      ).catch(() => false));
    if (stopped) {
      confirmed.add(id);
      payload.terminationConfirmed = true;
      await options.store.updateSessionDeletionPayload(id, JSON.stringify(payload));
    } else options.report(id, 'stop-turn', 'deferred', 0);
    if (stopped && needsLegacyPurge(payload) && (await options.store.getSession(id)))
      await deletionDeadline(
        purgeBeforeLogicalDelete(id, payload),
        options.stopDeadlineMs ?? 10_000,
      ).catch((error: unknown) => options.report(id, 'legacy-artifacts', 'deferred', 0, error));
    await phase(id, 'db', () => options.store.deleteSession(id));
    const retained = await options.store.getSessionDeletion(id);
    if (retained?.cleanupPending)
      Object.assign(payload, JSON.parse(retained.payload) as SessionDeletionPayload);
  };
  const clean = (
    id: string,
    payload: SessionDeletionPayload,
    admitted?: () => void,
  ): Promise<void> => {
    const existing = cleaning.get(id);
    if (existing) return existing;
    const work = Promise.resolve()
      .then(async () => {
        payload.reason = 'closing';
        if (closing) return false;
        payload.reason = 'publications';
        if (
          options.releasePublications &&
          !(await phase(
            id,
            'publication-cleanup',
            () => options.releasePublications!(payload),
            () => payload.reason,
          ))
        )
          return false;
        payload.reason = 'legacy_purge';
        await artifactPurges.get(id);
        payload.reason = 'capacity';
        // Uncancellable filesystem work retains ownership and bounded capacity;
        // publication shutdown must continue even when both physical slots are held.
        if (physicalCleanups >= maxConcurrentCleanups) {
          // No physical attempt. Keep the queue position and failure budget.
          payload.retryAt = Date.now() + 30_000;
          retryAt.set(id, payload.retryAt);
          await options.store.updateSessionDeletionPayload(
            id,
            JSON.stringify({ reason: 'capacity', retryAt: payload.retryAt }),
          );
          return false;
        }
        physicalCleanups += 1;
        const slotAt = Date.now();
        admitted?.();
        try {
          payload.reason = 'ownership';
          return await phase(
            id,
            'runner-cleanup',
            async () => {
              // A captured turn may finish after the bounded stop and the DB cascade.
              // Only the conductor's exact-handle settlement can supply this evidence.
              if (!payload.terminationConfirmed && options.terminationConfirmed?.(id)) {
                payload.terminationConfirmed = true;
                confirmed.add(id);
                await options.store.updateSessionDeletionPayload(id, JSON.stringify(payload));
              }
              const complete = await options.store.withSessionDeletionCleanup(
                id,
                async (retained) => {
                  Object.assign(payload, JSON.parse(retained) as SessionDeletionPayload);
                  payload.terminationBlocker = 'unknown';
                  if (needsLegacyPurge(payload)) {
                    payload.terminationBlocker = 'legacy_purge';
                    payload.reason = 'termination_unconfirmed';
                    if (
                      !(confirmed.has(id) || payload.terminationConfirmed) &&
                      (await options.confirmTermination?.(payload))
                    ) {
                      payload.terminationConfirmed = true;
                      confirmed.add(id);
                      await options.store.updateSessionDeletionPayload(id, JSON.stringify(payload));
                    }
                    if (!(confirmed.has(id) || payload.terminationConfirmed)) return false;
                    payload.reason = options.beforeDelete ? 'legacy_purge' : 'legacy_unavailable';
                    await purgeLegacy(id, payload);
                  }
                  payload.terminationBlocker = 'unknown';
                  payload.reason = 'cleanup_error';
                  const done = await options.cleanup(
                    payload,
                    confirmed.has(id) || payload.terminationConfirmed === true,
                  );
                  if (!done && payload.reason === 'cleanup_error')
                    payload.reason =
                      confirmed.has(id) || payload.terminationConfirmed
                        ? 'cleanup_pending'
                        : 'termination_unconfirmed';
                  if (done) payload.reason = 'ownership';
                  return done;
                },
              );
              return complete;
            },
            () => payload.reason,
          );
        } finally {
          payload.lastSlotAt = slotAt;
          physicalCleanups -= 1;
        }
      })
      .then(
        (done) => {
          if (done) {
            retryAt.delete(id);
            failures.delete(id);
            confirmed.delete(id);
          } else if (payload.reason !== 'capacity') return defer(id, payload);
        },
        (error: unknown) => {
          const deferred = defer(id, payload);
          options.report(id, 'runner-cleanup', 'deferred', 0, error, payload.reason);
          return deferred;
        },
      );
    cleaning.set(id, work);
    void work
      .catch((error: unknown) => options.report(id, 'cleanup-schedule', 'failed', 0, error))
      .finally(() => cleaning.delete(id));
    return work;
  };
  const defer = async (id: string, payload: SessionDeletionPayload) => {
    const count = Math.max(failures.get(id) ?? 0, payload.failures ?? 0) + 1;
    failures.set(id, Math.min(count, Number.MAX_SAFE_INTEGER));
    payload.failures = Math.min(count, Number.MAX_SAFE_INTEGER);
    payload.retryAt = Date.now() + Math.min(1_800_000, 30_000 * 2 ** Math.min(count - 1, 6));
    retryAt.set(id, payload.retryAt);
    await options.store.updateSessionDeletionPayload(id, JSON.stringify(payload));
  };
  const deferLogical = async (id: string, payload: SessionDeletionPayload, error: unknown) => {
    payload.reason = 'logical_delete';
    options.report(id, 'db', 'deferred', 0, error, payload.reason);
    await defer(id, payload).catch((cause: unknown) =>
      options.report(id, 'cleanup-schedule', 'failed', 0, cause),
    );
  };
  const resume = async () => {
    if (closing) return;
    const pending = (await options.store.listPendingSessionDeletions()).map((record) => {
      options.fence(record.sessionId);
      return {
        sessionId: record.sessionId,
        payload: JSON.parse(record.payload) as SessionDeletionPayload,
      };
    });
    // Capacity misses retain their place across restarts. Give the least
    // recently served sessions first access to the same two physical slots.
    pending.sort((a, b) => (a.payload.lastSlotAt ?? 0) - (b.payload.lastSlotAt ?? 0));
    for (const record of pending) {
      if (closing) return;
      const { payload } = record;
      if (logical.has(record.sessionId) || cleaning.has(record.sessionId)) continue;
      if (payload.session.sessionId !== record.sessionId)
        throw new Error('Invalid session deletion payload');
      if (payload.queuedAt === undefined) {
        // For legacy tombstones age is a lower bound from first observation.
        payload.queuedAt = Date.now();
        await options.store.updateSessionDeletionPayload(
          record.sessionId,
          JSON.stringify({ queuedAt: payload.queuedAt }),
        );
      }
      if (
        (payload.reason === 'capacity' && physicalCleanups >= maxConcurrentCleanups) ||
        Math.max(retryAt.get(record.sessionId) ?? 0, payload.retryAt ?? 0) > Date.now() ||
        logical.has(record.sessionId) ||
        cleaning.has(record.sessionId)
      )
        continue;
      let advance!: () => void;
      const admissionReady = new Promise<void>((resolve) => {
        advance = resolve;
      });
      const work = finishLogical(record.sessionId, payload).then(
        () => {
          // Preserve order through asynchronous publication cleanup. Never
          // wait on physical I/O once a slot is owned.
          void clean(record.sessionId, payload, advance).then(advance, advance);
        },
        (error: unknown) => {
          advance();
          throw error;
        },
      );
      const admission = { admitted: true };
      logical.set(record.sessionId, work);
      admissions.set(record.sessionId, admission);
      void work
        .catch((error: unknown) => deferLogical(record.sessionId, payload, error))
        .finally(() => {
          logical.delete(record.sessionId);
          if (admissions.get(record.sessionId) === admission) admissions.delete(record.sessionId);
        });
      // Do not stack up synchronous DB work; a wedged operation retains its slot.
      await deletionDeadline(admissionReady, options.deadlineMs ?? 15_000).catch(() => undefined);
    }
  };
  return {
    async remove(session: SessionRecord, onAdmitted?: () => void) {
      let work = logical.get(session.sessionId);
      if (!work) {
        const admission = { admitted: false };
        work = (async () => {
          const tombstone = await options.store.getSessionDeletion(session.sessionId);
          if (tombstone && !tombstone.cleanupPending) return;
          const saved = (await options.store.listPendingSessionDeletions()).find(
            (record) => record.sessionId === session.sessionId,
          );
          const payload = saved
            ? (JSON.parse(saved.payload) as SessionDeletionPayload)
            : await phase(session.sessionId, 'capture', () => options.capture(session));
          if (!saved)
            await phase(session.sessionId, 'cleanup-schedule', () =>
              options.prepare(session.sessionId, payload),
            );
          if (!saved) payload.queuedAt = Date.now();
          await phase(session.sessionId, 'admission', () =>
            options.store.queueSessionDeletion(session.sessionId, JSON.stringify(payload)),
          );
          admission.admitted = true;
          try {
            options.fence(session.sessionId);
            onAdmitted?.();
            await finishLogical(session.sessionId, payload);
          } catch (error) {
            await deferLogical(session.sessionId, payload, error);
            throw error;
          }
          void clean(session.sessionId, payload);
        })();
        logical.set(session.sessionId, work);
        admissions.set(session.sessionId, admission);
        void work
          .catch(() => undefined)
          .finally(() => {
            logical.delete(session.sessionId);
            if (admissions.get(session.sessionId) === admission)
              admissions.delete(session.sessionId);
          });
      }
      try {
        await deletionDeadline(work, options.deadlineMs ?? 15_000);
        options.report(session.sessionId, 'request', 'completed', 0);
        return { sessionId: session.sessionId, cleanup: 'pending' as const };
      } catch (error) {
        options.report(
          session.sessionId,
          'request',
          error instanceof SessionDeletionDeadlineError ? 'deadline' : 'failed',
          0,
          error,
        );
        throw error;
      }
    },
    /** A durable tombstone exists and this process still owns the unfinished logical delete. */
    isAdmitted(id: string): boolean {
      return admissions.get(id)?.admitted === true;
    },
    waitForLogical(id: string) {
      return logical.get(id) ?? Promise.resolve();
    },
    resume,
    close() {
      closing = true;
    },
  };
}
