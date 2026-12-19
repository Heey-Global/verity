import { sql, type Kysely } from 'kysely';
import { ABANDONED_TURN_FENCE_HASH, RUNNER_FRAME_RETENTION_MS } from './event-writes.js';
import type { Database } from './schema.js';

/**
 * A settled turn's frames are kept this long before their rows are pruned. The
 * Runner supervisor removes a settled turn's frame file after seven days; the
 * ledger outlives it by a margin. Defined beside ingestion, which relies on it.
 */
export { RUNNER_FRAME_RETENTION_MS };

export interface RunnerFramePrune {
  /** Turns examined in this batch, in primary-key order. */
  turns: number;
  /** Turns whose rows were deleted. */
  prunedTurns: number;
  deletedRows: number;
  /** Resume after this turn id; null once the table was walked to its end. */
  cursor: string | null;
}

/**
 * `runner_frames` is the idempotency ledger of the Runner event transport, not
 * part of the durable event log (migration 0034). It was append-only and grew
 * without bound. A turn's rows only serve a replay of its frame file, which a
 * Runner performs while the turn is open or right after a restart. They are
 * deleted once the turn has a terminal frame, holds no running marker and no
 * recovery fence, and its newest frame is older than the retention.
 *
 * Each pruned turn keeps its terminal row, a few dozen bytes.
 * The walk follows the primary key `(turn_id, frame_seq)` in bounded batches,
 * so no additional index or full scan is needed on a large table. Fenced turns
 * keep their rows: the fence is what refuses a stale Runner's late frames.
 */
export async function pruneSettledRunnerFrames(
  db: Kysely<Database>,
  options: { now: number; cursor: string | null; batch?: number; retentionMs?: number },
): Promise<RunnerFramePrune> {
  const batch = Math.max(1, Math.min(options.batch ?? 500, 5000));
  // Never shorter than ingestion assumes: it answers a replay of a pruned turn
  // as a duplicate only past this window.
  const retention = Math.max(options.retentionMs ?? 0, RUNNER_FRAME_RETENTION_MS);
  const cutoff = new Date(options.now - retention);
  const after = options.cursor ?? '';
  const rows = await db
    .selectFrom('runner_frames')
    .select([
      'turn_id',
      sql<boolean>`bool_or(terminal)`.as('terminal'),
      sql<boolean>`bool_or(payload_hash = ${ABANDONED_TURN_FENCE_HASH})`.as('fenced'),
      sql<Date>`max(created_at)`.as('newest'),
    ])
    .where('turn_id', '>', after)
    .groupBy('turn_id')
    .orderBy('turn_id')
    .limit(batch)
    .execute();
  const candidates = rows
    .filter((row) => row.terminal && !row.fenced && new Date(row.newest) < cutoff)
    .map((row) => row.turn_id);
  let deletedRows = 0;
  let prunedTurns = 0;
  if (candidates.length > 0) {
    const result = await db.transaction().execute(async (tx) => {
      // Re-check inside the delete. A marker committed concurrently may be
      // missed; the kept terminal claim still refuses any later frame.
      const deleted = await tx
        .deleteFrom('runner_frames')
        .where('turn_id', 'in', candidates)
        // The terminal claim stays: it binds the turn to its Runner and session
        // and makes ingestion answer any replay of the turn as a duplicate, even
        // from a frame file that outlived this retention.
        .where('terminal', '=', false)
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('running_turns')
                .select('turn_id')
                .whereRef('running_turns.turn_id', '=', 'runner_frames.turn_id'),
            ),
          ),
        )
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('runner_frames as newer')
                .select('newer.turn_id')
                .whereRef('newer.turn_id', '=', 'runner_frames.turn_id')
                .where((eb) =>
                  eb.or([
                    eb('newer.created_at', '>=', cutoff),
                    eb('newer.payload_hash', '=', ABANDONED_TURN_FENCE_HASH),
                  ]),
                ),
            ),
          ),
        )
        .returning('turn_id')
        .execute();
      return deleted;
    });
    deletedRows = result.length;
    prunedTurns = new Set(result.map((row) => row.turn_id)).size;
  }
  return {
    turns: rows.length,
    prunedTurns,
    deletedRows,
    cursor: rows.length < batch ? null : rows.at(-1)!.turn_id,
  };
}
