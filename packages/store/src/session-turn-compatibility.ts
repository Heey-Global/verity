import { EventDataCompatibility } from './event-data-compatibility.js';
import type { SessionProjectionStore, SessionProjectionFacts } from './session-projection.js';
import type { SequencedEvent } from './event-history.js';
import type {
  TurnRecordStore,
  QueuedTurnInput,
  QueuedTurnRecord,
  RunningTurnRecord,
  RunnerTurnOwnershipRequest,
  RunnerTurnOwnership,
} from './turn-records.js';

/** Legacy session projection and turn entry points remain overridable. */
export abstract class SessionTurnCompatibility extends EventDataCompatibility {
  abstract readonly sessionProjections: Pick<
    SessionProjectionStore,
    | 'listSessionProjectionFacts'
    | 'listSessionProjectionEvents'
    | 'visitSessionProjectionEvents'
    | 'listRecentSessionProjectionEvents'
    | 'latestSessionTurnControlEvent'
    | 'sessionHasTaskLifecycleEvent'
  >;
  protected abstract readonly turnRecords: Pick<
    TurnRecordStore,
    | 'runningTurnInitiator'
    | 'enqueueTurn'
    | 'deleteQueuedTurn'
    | 'deleteQueuedTurns'
    | 'listQueuedTurns'
    | 'markTurnRunning'
    | 'confirmTurnSettled'
    | 'bindTurnIdentity'
    | 'clearRunningTurn'
    | 'resolveRunnerTurnOwnership'
    | 'listRunningTurns'
  >;

  /** The user a turn runs for while it is the session's running turn, or
   *  `undefined` when `turnId` is not running there or names no initiator. Tools
   *  resolve personal credentials through this, never through the session alone. */
  async runningTurnInitiator(
    sessionId: string,
    turnId: string,
  ): Promise<{ userId: string } | undefined> {
    return this.turnRecords.runningTurnInitiator(sessionId, turnId);
  }

  async listSessionProjectionFacts(
    sessionIds: readonly string[],
    tailLimit: number,
  ): Promise<Map<string, SessionProjectionFacts>> {
    return this.sessionProjections.listSessionProjectionFacts(sessionIds, tailLimit);
  }

  async listSessionProjectionEvents(
    sessionIds: readonly string[],
    throughSeq?: number,
  ): Promise<Map<string, SequencedEvent[]>> {
    return this.sessionProjections.listSessionProjectionEvents(sessionIds, throughSeq);
  }

  async visitSessionProjectionEvents(
    boundaries: ReadonlyMap<string, number>,
    visit: (sessionId: string, events: SequencedEvent[]) => Promise<void>,
  ): Promise<void> {
    return this.sessionProjections.visitSessionProjectionEvents(boundaries, visit);
  }

  async listRecentSessionProjectionEvents(
    sessionId: string,
    limit: number,
  ): Promise<SequencedEvent[]> {
    return this.sessionProjections.listRecentSessionProjectionEvents(sessionId, limit);
  }

  async latestSessionTurnControlEvent(
    sessionId: string,
    afterSeq: number,
  ): Promise<SequencedEvent | undefined> {
    return this.sessionProjections.latestSessionTurnControlEvent(sessionId, afterSeq);
  }

  async sessionHasTaskLifecycleEvent(sessionId: string): Promise<boolean> {
    return this.sessionProjections.sessionHasTaskLifecycleEvent(sessionId);
  }

  /**
   * Persist one queued turn to the durable backlog (issue #80). The conductor
   * mirrors its in-memory FIFO queue here so a turn sent while the session was busy
   * survives a server restart. The bigserial `seq` is assigned by the database and
   * fixes the FIFO order; `id` is the conductor-minted retract handle.
   */
  async enqueueTurn(input: QueuedTurnInput): Promise<void> {
    return this.turnRecords.enqueueTurn(input);
  }

  /**
   * Remove one queued turn from the durable backlog by its `id` — called when the
   * turn dispatches (drained as the session goes idle) or the operator retracts it
   * (issue #80). Returns `true` if a row matched, `false` if it was already gone (a
   * harmless no-op: e.g. a retract racing the drain that just dispatched it).
   */
  async deleteQueuedTurn(id: string): Promise<boolean> {
    return this.turnRecords.deleteQueuedTurn(id);
  }

  /** Remove a backlog snapshot atomically: either every queued row is deleted or
   * none is. Stop uses this so a storage failure cannot leave a partially deleted
   * backlog split between live memory and durable recovery. */
  async deleteQueuedTurns(ids: readonly string[]): Promise<void> {
    return this.turnRecords.deleteQueuedTurns(ids);
  }

  /**
   * Read the entire durable backlog across all sessions in FIFO order, for the
   * conductor to rebuild its in-memory queues on startup (issue #80). Ordered by
   * `seq` so each session's turns recover in the order they were enqueued.
   */
  async listQueuedTurns(): Promise<QueuedTurnRecord[]> {
    return this.turnRecords.listQueuedTurns();
  }

  /** Mark a turn in flight for `sessionId` (upsert — only one turn runs at a time).
   * Recovery reads these at startup: a marker still present means the turn was
   * abandoned by a crash/restart and must be settled rather than re-inferred. */
  async markTurnRunning(input: {
    sessionId: string;
    promptSeq: number;
    markerId?: string;
  }): Promise<void> {
    return this.turnRecords.markTurnRunning(input);
  }

  /** Record backend-confirmed completion, independently of best-effort cleanup.
   * A unique marker identity prevents late completion from settling a resumed
   * attempt even when that attempt reuses the same prompt sequence. The Runner identity must match too; alternatively admission can use
   * its durable terminal/fence claim. */
  async confirmTurnSettled(
    sessionId: string,
    promptSeq: number,
    markerId: string,
    turnId?: string | null,
  ): Promise<void> {
    return this.turnRecords.confirmTurnSettled(sessionId, promptSeq, markerId, turnId);
  }

  /** ADR 0006 Stage 4: bind the Server-allocated turn identity onto the in-flight
   * marker BEFORE the Runner launches (D2), so recovery can discover the turn on the
   * Sandbox supervisor and repeat its idempotent StartTurn. Scoped to `sessionId`
   * (one turn runs at a time under the session lock); a no-op if the marker is gone.
   * Best-effort like {@link markTurnRunning} — never on the turn's critical path. */
  async bindTurnIdentity(
    sessionId: string,
    identity: { turnId: string; startCommandId: string },
  ): Promise<void> {
    return this.turnRecords.bindTurnIdentity(sessionId, identity);
  }

  /** Clear the in-flight marker for `sessionId` once its turn reaches a terminal
   * event. Idempotent — a no-op if no marker is present. When `promptSeq` is given,
   * the delete is SCOPED to that anchor (`prompt_seq = ?`), so a settling turn's
   * late clear can only remove ITS OWN marker, never a newer turn's marker that
   * already replaced the row (the settle-vs-next-turn race). `markerId` additionally
   * distinguishes attempts reusing a prompt anchor; snapshots of legacy markers
   * pass null. Omitting both scopes is reserved for deliberate unconditional cleanup. */
  async clearRunningTurn(
    sessionId: string,
    promptSeq?: number,
    markerId?: string | null,
  ): Promise<void> {
    return this.turnRecords.clearRunningTurn(sessionId, promptSeq, markerId);
  }

  /** Resolve a bounded maintenance page against Server-owned execution records.
   * The caller derives sessionIds from the runtime's authoritative routing, including
   * dedicated control-plane routing. Query all owners before applying that scope:
   * filtering first would hide a conflicting binding in another runtime. */
  async resolveRunnerTurnOwnership(input: {
    sessionIds: string[];
    turns: RunnerTurnOwnershipRequest[];
  }): Promise<RunnerTurnOwnership[]> {
    return this.turnRecords.resolveRunnerTurnOwnership(input);
  }

  /** All in-flight markers. At startup a non-empty result flags sessions whose
   * turn was abandoned by a crash/restart. */
  async listRunningTurns(): Promise<RunningTurnRecord[]> {
    return this.turnRecords.listRunningTurns();
  }
}
