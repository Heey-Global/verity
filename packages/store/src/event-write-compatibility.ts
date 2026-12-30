import { SessionTurnCompatibility } from './session-turn-compatibility.js';
import type { AgentEvent } from '@verity/events';
import type {
  EventWriteStore,
  RunnerFrameIngest,
  RunnerFrameIngestResult,
} from './event-writes.js';
import type { RunningTurnRecord } from './turn-records.js';
import type {
  MessageProjectionStore,
  MessageSearchInput,
  MessageSearchResult,
} from './message-projection.js';

/** Legacy event write and message projection entry points remain overridable. */
export abstract class EventWriteCompatibility extends SessionTurnCompatibility {
  protected abstract readonly eventWrites: Pick<
    EventWriteStore,
    | 'reserveBackgroundDispatch'
    | 'admitBackgroundDispatch'
    | 'appendEvent'
    | 'appendEventForRunningTurn'
    | 'ingestRunnerFrame'
    | 'hasAbandonedRunnerTurns'
    | 'fenceAbandonedTurn'
    | 'fenceRunningTurnIfSilent'
    | 'releaseRunningTurnFence'
    | 'drainQueuedTurn'
  >;
  protected abstract readonly messageProjection: Pick<
    MessageProjectionStore,
    'scheduleMessageProjection' | 'waitForMessageProjectionIdle' | 'searchMessages'
  >;

  scheduleMessageProjection(): void {
    return this.messageProjection.scheduleMessageProjection();
  }

  /** Wait until both ordered live projection and any recovery/search backfill are
   * idle. This is a lifecycle barrier, not an error-reporting seam: live failures
   * are intentionally contained so canonical event persistence stays successful.
   * The barrier waits for all resulting recovery attempts, but does not assert that
   * a deliberately unavailable projection became healthy. */
  async waitForMessageProjectionIdle(): Promise<void> {
    return this.messageProjection.waitForMessageProjectionIdle();
  }

  async searchMessages(input: MessageSearchInput): Promise<MessageSearchResult[]> {
    return this.messageProjection.searchMessages(input);
  }

  /** Accept a background dispatch, its prompt and recovery marker in one commit.
   * Cancellation races on the same receipt row; only the winner can run the backend. */
  /** Reserve a server-authored dispatch for atomic prompt admission and replay. */
  async reserveBackgroundDispatch(id: string, sessionId: string): Promise<'reserved' | 'settled'> {
    return this.eventWrites.reserveBackgroundDispatch(id, sessionId);
  }

  async admitBackgroundDispatch(
    id: string,
    sessionId: string,
    event: AgentEvent,
  ): Promise<{ seq: number; ts: number; existing: boolean; markerId?: string } | undefined> {
    return this.eventWrites.admitBackgroundDispatch(id, sessionId, event);
  }

  /**
   * Append one canonical event to the session's log. Validates against the
   * canonical schema first and refuses to persist anything invalid — the store
   * is the last line of defense behind the adapter's own guarantee. Returns the
   * assigned `seq` (bigserial id) and the row's `created_at` as epoch
   * milliseconds (`ts`), so the live fan-out can broadcast the real persist time
   * alongside `seq` (#32) — matching what the read paths surface.
   */
  async appendEvent(
    sessionId: string,
    event: AgentEvent,
  ): Promise<{ seq: number; ts: number; existing?: true }> {
    return this.eventWrites.appendEvent(sessionId, event);
  }

  /**
   * {@link appendEvent}, but the row lands ONLY while `sessionId`'s in-flight marker
   * still anchors exactly the given turn (`prompt_seq` AND `turn_id`) and that turn has
   * stayed silent since `silentSinceSeq`. Returns `null` when it no longer does — the
   * turn spoke, settled, or was replaced — and then nothing was written.
   *
   * For an OUT-OF-BAND observer that reaches a verdict about one turn over seconds of
   * probing (the liveness sweep) and wants to say so in that turn's transcript. Checking
   * first would only narrow the race: the turn's own terminal event, the marker clear
   * that follows it, and the successor it drains can all land between the check and the
   * insert — putting a message about a dead turn after a successful result, or into a
   * healthy turn's transcript. `insert … select … where` is one statement, so what it
   * tests cannot be overtaken by what it writes, and {@link EventWriteStore.withSessionEventAppend}
   * keeps a concurrent append from being invisible to the test yet ordered before it.
   *
   * `turn_id` is part of the anchor, not just `prompt_seq`: a resume-retry re-anchors the
   * SAME `prompt_seq` as a fresh attempt with a new identity ({@link markTurnRunning}),
   * so `prompt_seq` alone would let a verdict about the previous attempt through.
   * `silentSinceSeq` is the newest event the observer saw before forming its verdict;
   * requiring the log not to have moved keeps this free of any notion of which events
   * end a turn — ANY new event means the observation is out of date.
   */
  async appendEventForRunningTurn(
    sessionId: string,
    anchor: { promptSeq: number; turnId: string | null; silentSinceSeq: number },
    event: AgentEvent,
  ): Promise<{ seq: number; ts: number } | null> {
    return this.eventWrites.appendEventForRunningTurn(sessionId, anchor, event);
  }

  /**
   * Ingest one Runner frame idempotently (ADR 0006 D4) — the restart-safe seam that
   * lets a new Server re-tail a turn's append-only frame file from byte zero without
   * duplicating events. In ONE transaction this:
   *
   *   1. verifies the immutable `turn_id → runner_instance_id` binding;
   *   2. returns `duplicate` if `(turn_id, frame_seq)` is already claimed — after
   *      checking the replay carries the SAME `payload_hash` (a changed one is
   *      corruption, not a duplicate);
   *   3. otherwise enforces contiguity (`frame_seq` 1, or `frame_seq - 1` present);
   *   4. persists the `event` row when the frame carries one; and
   *   5. claims `(turn_id, frame_seq)` under the primary key; and
   *   6. for a terminal frame, closes the matching `running_turns` marker.
   *
   * Only a newly-claimed frame returns `accepted` — the caller publishes those to
   * live subscribers and suppresses `duplicate`s (which reconnecting clients receive
   * through backlog replay). A single file tail delivers serially, while overlapping
   * Server generations are serialized by the per-turn in-process queue plus the
   * PostgreSQL transaction advisory lock below.
   *
   */
  async ingestRunnerFrame(
    sessionId: string,
    frame: RunnerFrameIngest,
  ): Promise<RunnerFrameIngestResult> {
    return this.eventWrites.ingestRunnerFrame(sessionId, frame);
  }

  /**
   * Close a turn's frame stream for good, for a Runner that was never confirmed gone.
   *
   * ADR 0006 D7 step 5 gives up on a Runner the discovery seam can never answer for and
   * settles its turn so the session is usable again. That verdict is a bound, not proof:
   * the Runner may still be alive and may still stream. A confirmed-dead one is fenced
   * by its own terminal frame; this one has none, so nothing would stop its frames from
   * appending into the transcript of whatever turn holds the session next.
   *
   * The fence is a `runner_frames` row claiming the next sequence with a reserved
   * `payload_hash`, so it lives under the primary key that already orders a turn's
   * frames and needs no state of its own. Everything from that sequence on is refused;
   * a replay of a frame the turn claimed while it still held the session sits below the
   * fence and stays a valid duplicate. Idempotent — fencing an already-fenced turn is a
   * no-op, so the retry that follows a failed settle does not stack fences.
   *
   * What this cannot do is stop the Runner itself. A Runner that cannot be reached
   * cannot be killed, so its side effects on the worktree are the residual cost of
   * bounding step 5 — the fence bounds what reaches the LOG, not what reaches the disk.
   */
  /** An abandoned stream fence closes the log, but never proves worker exit. */
  async hasAbandonedRunnerTurns(sessionId: string): Promise<boolean> {
    return this.eventWrites.hasAbandonedRunnerTurns(sessionId);
  }

  async fenceAbandonedTurn(sessionId: string, turnId: string): Promise<void> {
    return this.eventWrites.fenceAbandonedTurn(sessionId, turnId);
  }

  /**
   * Fence a still-running turn only if it has remained silent through `latestSeq`.
   *
   * The turn advisory lock is the same lock used by runner-frame ingestion, making
   * the silence check and fence insertion atomic with respect to a late frame. A
   * changed marker or any newer event refuses the fence and leaves the turn alone.
   */
  async fenceRunningTurnIfSilent(
    anchor: RunningTurnRecord,
    latestSeq: number,
    event?: AgentEvent,
  ): Promise<{ seq: number; ts: number; fenceSeq: number; noticeSeq: number | null } | null> {
    return this.eventWrites.fenceRunningTurnIfSilent(anchor, latestSeq, event);
  }

  /** Undo a stalled-turn fence when shutdown won immediately after it committed. */
  async releaseRunningTurnFence(
    anchor: RunningTurnRecord,
    noticeSeq: number | null,
    fenceSeq: number,
  ): Promise<void> {
    return this.eventWrites.releaseRunningTurnFence(anchor, noticeSeq, fenceSeq);
  }

  /**
   * Atomically drain a queued turn (lifecycle Phase 1, SR-5): in ONE transaction,
   * delete its durable `queued_turns` row AND append its prompt `event`. Either the
   * turn leaves the queue and its prompt is persisted, or neither — closing the
   * `delete → persist` window where a crash dropped the row (double-run on restart)
   * or dropped the prompt (lost turn). Returns the appended event's `seq`/`ts` for
   * the live broadcast, or `undefined` if the row was already gone (a concurrent
   * drain/retract won the race — the run-once latch: nothing persisted, no turn).
   *
   * The event is the drained turn's prompt (never a `tool_result`), so it needs no
   * blob externalization — its attachments are already content-addressed refs.
   */
  async drainQueuedTurn(
    id: string,
    sessionId: string,
    event: AgentEvent,
  ): Promise<{ seq: number; ts: number } | undefined> {
    return this.eventWrites.drainQueuedTurn(id, sessionId, event);
  }
}
