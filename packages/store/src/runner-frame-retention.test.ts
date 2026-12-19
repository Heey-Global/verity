import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { ABANDONED_TURN_FENCE_HASH } from './event-writes.js';
import { RUNNER_FRAME_RETENTION_MS, pruneSettledRunnerFrames } from './runner-frame-retention.js';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
});

const NOW = Date.UTC(2026, 11, 19);
const old = new Date(NOW - RUNNER_FRAME_RETENTION_MS - 60_000);
const recent = new Date(NOW - 60_000);

async function frames(
  turn: string,
  rows: { seq: number; at: Date; terminal?: boolean; hash?: string }[],
): Promise<void> {
  await ctx.db
    .insertInto('runner_frames')
    .values(
      rows.map((row) => ({
        turn_id: turn,
        frame_seq: row.seq,
        runner_instance_id: 'r',
        session_id: 's1',
        payload_hash: row.hash ?? `${turn}-${row.seq}`,
        terminal: row.terminal ?? false,
        created_at: row.at.toISOString(),
      })),
    )
    .execute();
}
const left = async () =>
  (await ctx.db.selectFrom('runner_frames').select('turn_id').distinct().execute())
    .map((row) => row.turn_id)
    .sort();

it('prunes only settled turns older than the retention and keeps everything a replay needs', async () => {
  await frames('a-settled', [
    { seq: 0, at: old },
    { seq: 1, at: old, terminal: true },
  ]);
  // Settled, but a frame within the window: a restart may still replay it.
  await frames('b-recent', [
    { seq: 0, at: old },
    { seq: 1, at: recent, terminal: true },
  ]);
  // Never settled: the turn may still be open.
  await frames('c-open', [{ seq: 0, at: old }]);
  // Abandoned by recovery: the fence refuses a stale Runner's late frames.
  await frames('d-fenced', [
    { seq: 0, at: old, terminal: true },
    { seq: 1, at: old, hash: ABANDONED_TURN_FENCE_HASH },
  ]);
  // Settled long ago but a running marker names it again.
  await frames('e-running', [{ seq: 0, at: old, terminal: true }]);
  await ctx.db
    .insertInto('running_turns')
    .values({ session_id: 's1', prompt_seq: 1, turn_id: 'e-running' })
    .execute();

  const result = await pruneSettledRunnerFrames(ctx.db, { now: NOW, cursor: null });
  expect(result).toMatchObject({ turns: 5, prunedTurns: 1, deletedRows: 2, cursor: null });
  expect(await left()).toEqual(['b-recent', 'c-open', 'd-fenced', 'e-running']);
});

it('walks the table in bounded batches and resumes after its cursor', async () => {
  for (const turn of ['t1', 't2', 't3']) await frames(turn, [{ seq: 0, at: old, terminal: true }]);
  const first = await pruneSettledRunnerFrames(ctx.db, { now: NOW, cursor: null, batch: 2 });
  expect(first).toMatchObject({ turns: 2, prunedTurns: 2, cursor: 't2' });
  expect(await left()).toEqual(['t3']);
  const second = await pruneSettledRunnerFrames(ctx.db, {
    now: NOW,
    cursor: first.cursor,
    batch: 2,
  });
  expect(second).toMatchObject({ turns: 1, prunedTurns: 1, cursor: null });
  expect(await left()).toEqual([]);
});
