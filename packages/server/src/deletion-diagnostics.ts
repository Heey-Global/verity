import { z } from 'zod';

const reason = z.enum([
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
  'home_retry',
  'artifact_retry',
  'artifact_parked',
  'repository_cleanup',
  'worktree_remove',
  'logical_delete',
  'ownership',
]);
export type CleanupReason = z.infer<typeof reason>;
const count = z.number().int().nonnegative();
export const deletionDiagnosticsSchema = z.object({
  pending: count,
  oldestAgeMs: count.nullable(),
  unknownAge: count,
  attempts: count,
  maxAttempts: count,
  bytes: z.null(),
  reasons: z.array(z.object({ reason, count })).max(reason.options.length),
});

export function deletionDiagnostics(rows: { payload: string }[], now = Date.now()) {
  const counts = new Map<CleanupReason, number>();
  let oldestAgeMs: number | null = null;
  let unknownAge = 0,
    attempts = 0,
    maxAttempts = 0;
  for (const row of rows) {
    let state: { reason?: unknown; failures?: unknown; queuedAt?: unknown } | null;
    try {
      state = JSON.parse(row.payload) as typeof state;
    } catch {
      state = null;
    }
    const key = reason.safeParse(state?.reason).data ?? 'unknown';
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const start = state?.queuedAt;
    if (typeof start === 'number' && Number.isSafeInteger(start) && start >= 0)
      oldestAgeMs = Math.max(oldestAgeMs ?? 0, now - start);
    else unknownAge++;
    const n = state?.failures;
    if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) {
      attempts = Math.min(Number.MAX_SAFE_INTEGER, attempts + n);
      maxAttempts = Math.max(maxAttempts, n);
    }
  }
  return {
    pending: rows.length,
    oldestAgeMs: unknownAge ? null : oldestAgeMs,
    unknownAge,
    attempts,
    maxAttempts,
    bytes: null,
    reasons: Array.from(counts, ([reason, count]) => ({ reason, count })),
  };
}
