import type { Database } from '@verity/store';
import type { Kysely } from 'kysely';
import { z } from 'zod';

export const reason = z.enum([
  'unknown',
  'closing',
  'capacity',
  'publications',
  'termination_unconfirmed',
  'legacy_unavailable',
  'legacy_purge',
  'cleanup_error',
  'cleanup_pending',
  'worktree_busy',
  'worktree_owned',
  'runtime_cleanup',
  'runtime_waiting',
  'runtime_sleeping',
  'runtime_unavailable',
  'home_retry',
  'artifact_retry',
  'artifact_parked',
  'repository_cleanup',
  'worktree_remove',
  'worktree_invalid',
  'worktree_root_mismatch',
  'worktree_metadata_invalid',
  'worktree_permission',
  'worktree_locked',
  'worktree_clone_missing',
  'worktree_unregistered',
  'worktree_remaining',
  'worktree_registered',
  'logical_delete',
  'ownership',
]);
export type CleanupReason = z.infer<typeof reason>;
const terminationBlocker = z.enum([
  'clean_without_identity',
  'runtime_not_applicable',
  'runtime_missing',
  'legacy_purge',
  'unknown',
]);
export type TerminationBlocker = z.infer<typeof terminationBlocker>;
const count = z.number().int().nonnegative();
export const deletionDiagnosticsSchema = z.object({
  pending: count,
  overdue: count.optional(),
  terminationBlockers: z
    .array(z.object({ blocker: terminationBlocker, count }))
    .max(terminationBlocker.options.length)
    .optional(),
  oldestAgeMs: count.nullable(),
  unknownAge: count,
  attempts: count,
  maxAttempts: count,
  bytes: z.null(),
  reasons: z.array(z.object({ reason, count })).max(reason.options.length),
});

export async function* pendingDeletionRows(db: Kysely<Database>) {
  const query = db
    .selectFrom('session_deletions')
    .select(['session_id', 'payload'])
    .where('cleanup_pending', '=', true)
    .orderBy('session_id')
    .limit(100);
  let after: string | undefined;
  for (;;) {
    const rows: { session_id: string; payload: string }[] = await (
      after === undefined ? query : query.where('session_id', '>', after)
    ).execute();
    yield* rows;
    if (rows.length < 100) return;
    after = rows.at(-1)!.session_id;
  }
}

export async function deletionDiagnostics(
  rows: AsyncIterable<{ payload: string }> | { payload: string }[],
  now = Date.now(),
) {
  const counts = new Map<CleanupReason, number>();
  let oldestAgeMs: number | null = null;
  let unknownAge = 0,
    attempts = 0,
    maxAttempts = 0;
  let pending = 0,
    overdue = 0;
  const blockers = new Map<TerminationBlocker, number>();
  for await (const row of rows) {
    pending++;
    let state: {
      reason?: unknown;
      terminationBlocker?: unknown;
      failures?: unknown;
      queuedAt?: unknown;
    } | null;
    try {
      state = JSON.parse(row.payload) as typeof state;
    } catch {
      state = null;
    }
    const key = reason.safeParse(state?.reason).data ?? 'unknown';
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (key === 'termination_unconfirmed') {
      const blocker = terminationBlocker.safeParse(state?.terminationBlocker).data ?? 'unknown';
      blockers.set(blocker, (blockers.get(blocker) ?? 0) + 1);
    }
    const start = state?.queuedAt;
    if (typeof start === 'number' && Number.isSafeInteger(start) && start >= 0 && start <= now) {
      if (now - start > 3600000) overdue++;
      oldestAgeMs = Math.max(oldestAgeMs ?? 0, now - start);
    } else unknownAge++;
    const n = state?.failures;
    if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) {
      attempts = Math.min(Number.MAX_SAFE_INTEGER, attempts + n);
      maxAttempts = Math.max(maxAttempts, n);
    }
  }
  return {
    pending,
    overdue,
    terminationBlockers: Array.from(blockers, ([blocker, count]) => ({ blocker, count })),
    oldestAgeMs: unknownAge ? null : oldestAgeMs,
    unknownAge,
    attempts,
    maxAttempts,
    bytes: null,
    reasons: Array.from(counts, ([reason, count]) => ({ reason, count })),
  };
}
