import { randomUUID } from 'node:crypto';
import type { ConductorDeps } from './conductor-deps.js';

interface TurnMarker {
  markerSeq: number | undefined;
  markerId: string | undefined;
  markerTurnId: string | undefined;
}

interface TurnMarkerDeps {
  store: Pick<
    ConductorDeps['store'],
    'confirmTurnSettled' | 'markTurnRunning' | 'bindTurnIdentity' | 'clearRunningTurn'
  >;
  settlementTimeoutMs: number;
  isDeleting: (sessionId: string) => boolean;
  currentMarker: (sessionId: string) => TurnMarker | undefined;
  reportError: (sessionId: string, error: unknown) => void;
}

export class ConductorTurnMarkers {
  constructor(private readonly deps: TurnMarkerDeps) {}

  async confirmTurnSettled(sessionId: string, handle: TurnMarker): Promise<void> {
    if (handle.markerSeq === undefined || handle.markerId === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.deps.store.confirmTurnSettled(
          sessionId,
          handle.markerSeq,
          handle.markerId,
          handle.markerTurnId ?? null,
        ),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error('turn settlement proof timed out')),
            this.deps.settlementTimeoutMs,
          );
        }),
      ]);
    } catch (error) {
      // Do not trade Stop responsiveness for database availability. With no proof,
      // background admission remains closed until the existing recovery settles it.
      this.deps.reportError(sessionId, error);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * Best-effort durable "a turn is in flight" marker (lifecycle Phase 1). Written
   * before the backend runs so a mid-turn crash is settled by Conductor recovery
   * rather than re-inferred from the event tail. A write failure only degrades to
   * the pre-Phase-1 behavior (a crash badges `running` until the next turn), so it
   * must never fail the turn — swallowed + logged.
   */
  async markTurnRunning(sessionId: string, promptSeq: number): Promise<void> {
    if (this.deps.isDeleting(sessionId)) return;
    try {
      const handle = this.deps.currentMarker(sessionId);
      const markerId = randomUUID();
      if (handle) {
        handle.markerSeq = promptSeq;
        handle.markerId = markerId;
        handle.markerTurnId = undefined;
      }
      await this.deps.store.markTurnRunning({ sessionId, promptSeq, markerId });
    } catch (error) {
      this.deps.reportError(sessionId, error);
    }
  }

  /**
   * Best-effort bind of the Server-allocated turn identity onto the in-flight
   * marker (ADR 0006 Stage 4, D2), so recovery can discover the turn on the Sandbox
   * supervisor and repeat its idempotent StartTurn. Swallowed + logged like
   * {@link markTurnRunning}: a bind failure only degrades Stage 4 recovery back to
   * settle-from-tail — it must never fail the turn. The marker row already exists
   * (the caller's `markTurnRunning` ran first); a missing row makes this a no-op.
   */
  async bindTurnIdentity(sessionId: string, turnId: string, startCommandId: string): Promise<void> {
    try {
      await this.deps.store.bindTurnIdentity(sessionId, { turnId, startCommandId });
    } catch (error) {
      this.deps.reportError(sessionId, error);
    }
  }

  /**
   * Best-effort clear of the in-flight marker once a turn settles. Swallows so a
   * failed clear can neither mask the turn result nor block the lock release; a
   * stale marker self-heals (recovery finds its tail already terminal and just
   * drops it).
   */
  async clearRunningTurn(
    sessionId: string,
    promptSeq?: number,
    markerId?: string | null,
  ): Promise<void> {
    try {
      await this.deps.store.clearRunningTurn(sessionId, promptSeq, markerId);
    } catch (error) {
      this.deps.reportError(sessionId, error);
    }
  }
}
