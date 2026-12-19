import { pruneSettledRunnerFrames, type Database } from '@verity/store';
import type { Kysely } from 'kysely';
import type { FastifyInstance } from 'fastify';

/** What the last pass did, for the runtime diagnostics. */
export interface RunnerFrameRetentionStatus {
  lastRunAt: string | null;
  lastDeletedRows: number;
  lastPrunedTurns: number;
  totalDeletedRows: number;
  /** True once a pass reached the end of the table. */
  walkedToEnd: boolean;
  lastError: string | null;
}

const INTERVAL_MS = 60 * 60_000;
/** Batches per pass: the walk spreads over several passes on a large table. */
const BATCHES = 40;

/**
 * Prunes the Runner frame ledger hourly in small batches. The cursor lives in
 * memory: after a restart the walk starts over, which only re-reads rows that
 * are kept anyway, since pruning is idempotent.
 */
export function installEmbeddedRunnerFrameRetention(
  app: FastifyInstance,
  prune: (
    options: Parameters<typeof pruneSettledRunnerFrames>[1],
  ) => ReturnType<typeof pruneSettledRunnerFrames>,
  now: () => number = Date.now,
): RunnerFrameRetentionStatus {
  const status: RunnerFrameRetentionStatus = {
    lastRunAt: null,
    lastDeletedRows: 0,
    lastPrunedTurns: 0,
    totalDeletedRows: 0,
    walkedToEnd: false,
    lastError: null,
  };
  let cursor: string | null = null;
  let running = false;
  const pass = async () => {
    if (running) return;
    running = true;
    let deletedRows = 0;
    let prunedTurns = 0;
    // A new walk starts from the beginning; it has not reached the end yet.
    if (cursor === null) status.walkedToEnd = false;
    try {
      for (let index = 0; index < BATCHES; index++) {
        const result = await prune({ now: now(), cursor });
        deletedRows += result.deletedRows;
        prunedTurns += result.prunedTurns;
        cursor = result.cursor;
        if (cursor === null) {
          status.walkedToEnd = true;
          break;
        }
      }
      status.lastError = null;
    } catch (error) {
      status.lastError = error instanceof Error ? error.message.slice(0, 200) : String(error);
    } finally {
      status.lastRunAt = new Date(now()).toISOString();
      status.lastDeletedRows = deletedRows;
      status.lastPrunedTurns = prunedTurns;
      status.totalDeletedRows += deletedRows;
      running = false;
    }
  };
  const first = setTimeout(() => void pass(), 5 * 60_000);
  const timer = setInterval(() => void pass(), INTERVAL_MS);
  first.unref();
  timer.unref();
  app.addHook('onClose', () => {
    clearTimeout(first);
    clearInterval(timer);
  });
  return status;
}

/** Binds the ledger pruning to the Server's database. */
export const pruneWith =
  (db: Kysely<Database>) => (options: Parameters<typeof pruneSettledRunnerFrames>[1]) =>
    pruneSettledRunnerFrames(db, options);
