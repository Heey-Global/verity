import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { ABANDONED_TURN_FENCE_HASH } from './event-writes.js';
import { RUNNER_FRAME_RETENTION_MS, pruneSettledRunnerFrames } from './runner-frame-retention.js';
import { RUNNER_FRAME_PROTOCOL_VERSION } from './store.js';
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
const rows = async () =>
  (
    await ctx.db
      .selectFrom('runner_frames')
      .select(['turn_id', 'frame_seq'])
      .orderBy('turn_id')
      .orderBy('frame_seq')
      .execute()
  ).map((row) => `${row.turn_id}:${row.frame_seq}`);

it('prunes only settled turns older than the retention and keeps everything a replay needs', async () => {
  await frames('a-settled', [
    { seq: 1, at: old },
    { seq: 2, at: old, terminal: true },
  ]);
  // Settled, but a frame within the window: a restart may still replay it.
  await frames('b-recent', [
    { seq: 1, at: old },
    { seq: 2, at: recent, terminal: true },
  ]);
  // Never settled: the turn may still be open.
  await frames('c-open', [{ seq: 1, at: old }]);
  // Abandoned by recovery: the fence refuses a stale Runner's late frames.
  await frames('d-fenced', [
    { seq: 1, at: old },
    { seq: 2, at: old, hash: ABANDONED_TURN_FENCE_HASH },
  ]);
  // Settled long ago but a running marker names it again.
  await frames('e-running', [
    { seq: 1, at: old },
    { seq: 2, at: old, terminal: true },
  ]);
  await ctx.db
    .insertInto('running_turns')
    .values({ session_id: 's1', prompt_seq: 1, turn_id: 'e-running' })
    .execute();

  const result = await pruneSettledRunnerFrames(ctx.db, { now: NOW, cursor: null });
  expect(result).toMatchObject({ turns: 5, prunedTurns: 1, deletedRows: 1, cursor: null });
  // The settled turn keeps only its terminal claim.
  expect(await rows()).toEqual([
    'a-settled:2',
    'b-recent:1',
    'b-recent:2',
    'c-open:1',
    'd-fenced:1',
    'd-fenced:2',
    'e-running:1',
    'e-running:2',
  ]);
});

it('walks the table in bounded batches and resumes after its cursor', async () => {
  for (const turn of ['t1', 't2', 't3'])
    await frames(turn, [
      { seq: 1, at: old },
      { seq: 2, at: old, terminal: true },
    ]);
  const first = await pruneSettledRunnerFrames(ctx.db, { now: NOW, cursor: null, batch: 2 });
  expect(first).toMatchObject({ turns: 2, prunedTurns: 2, cursor: 't2' });
  expect(await rows()).toEqual(['t1:2', 't2:2', 't3:1', 't3:2']);
  const second = await pruneSettledRunnerFrames(ctx.db, {
    now: NOW,
    cursor: first.cursor,
    batch: 2,
  });
  expect(second).toMatchObject({ turns: 1, prunedTurns: 1, cursor: null });
  expect(await rows()).toEqual(['t1:2', 't2:2', 't3:2']);
});

const frame = (frameSeq: number, terminal = false) => ({
  protocolVersion: RUNNER_FRAME_PROTOCOL_VERSION,
  runnerInstanceId: 'runner-a',
  turnId: 'turn-a',
  frameSeq,
  payloadHash: `h${frameSeq}`,
  ...(terminal ? { terminal: true as const } : { event: { t: 'text' as const, delta: 'hello' } }),
});
const events = async () =>
  (await ctx.db.selectFrom('events').select('id').where('session_id', '=', 's1').execute()).length;

// A Runner that slept past the retention may still hold the turn's frame file.
// Replaying it must not append the turn's events a second time.
it('answers a replay of a pruned turn as a duplicate without new events', async () => {
  await ctx.store.ingestRunnerFrame('s1', frame(1));
  await ctx.store.ingestRunnerFrame('s1', frame(2, true));
  const before = await events();
  // The turn settled before the retention window.
  const settledAt = new Date(Date.now() - RUNNER_FRAME_RETENTION_MS - 60_000).toISOString();
  await sql`update runner_frames set created_at = ${settledAt} where turn_id = 'turn-a'`.execute(
    ctx.db,
  );
  const pruned = await pruneSettledRunnerFrames(ctx.db, { now: Date.now(), cursor: null });
  expect(pruned.deletedRows).toBe(1);
  expect(await ctx.store.ingestRunnerFrame('s1', frame(1))).toMatchObject({
    outcome: 'duplicate',
  });
  expect(await events()).toBe(before);
  // A frame past the terminal one is still corruption.
  await expect(ctx.store.ingestRunnerFrame('s1', frame(3))).rejects.toThrow('already terminated');
});

// Only a turn old enough to have been pruned can miss lower frames; in a recent
// turn a missing frame is a hole and must stay visible.
it('still refuses a missing lower frame of a recent turn', async () => {
  await ctx.store.ingestRunnerFrame('s1', frame(1));
  await ctx.store.ingestRunnerFrame('s1', frame(2, true));
  await ctx.db
    .deleteFrom('runner_frames')
    .where('turn_id', '=', 'turn-a')
    .where('frame_seq', '=', 1)
    .execute();
  await expect(ctx.store.ingestRunnerFrame('s1', frame(1))).rejects.toThrow('already terminated');
});
