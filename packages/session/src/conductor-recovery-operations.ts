import type { AgentEvent } from '@verity/events';
import type { RunningTurnRecord } from '@verity/store';
import { BACKGROUND_HOLD_TASK_ID } from './background-work.js';
import type { ConductorDeps } from './conductor-deps.js';
import { cleanupTurnImageAttachments } from './file-attachments.js';
import type { RunnerRecoveryOutcome } from './runner-contract.js';

interface RecoveryOperationDependencies {
  store: Pick<
    ConductorDeps['store'],
    | 'getSession'
    | 'getEventsAfter'
    | 'appendEventForRunningTurn'
    | 'fenceAbandonedTurn'
    | 'latestEventSeq'
  >;
  bus: ConductorDeps['bus'];
  runnerRecovery: ConductorDeps['runnerRecovery'];
  runnerRecoveryDiscoverTimeoutMs: ConductorDeps['runnerRecoveryDiscoverTimeoutMs'];
  reportError: (sessionId: string, error: unknown) => void;
}

/** Upper bound on a single abandoned-turn discovery (ADR 0006 D7). Startup recovery
 * awaits discovery per marker before draining the queue, so a hanging seam would
 * otherwise wedge the whole restart; on timeout the turn is treated as `uncertain`
 * (kept for a later pass), never wrongly interrupted. */
const RUNNER_RECOVERY_DISCOVER_TIMEOUT_MS = 15_000;

export class ConductorRecoveryOperations {
  constructor(private readonly deps: RecoveryOperationDependencies) {}

  async cleanupRecoveredImageAttachments(marker: RunningTurnRecord): Promise<void> {
    if (marker.turnId === null) return;
    try {
      const session = await this.deps.store.getSession(marker.sessionId);
      if (session !== undefined) {
        await cleanupTurnImageAttachments(session.worktree, marker.turnId);
      }
    } catch (error) {
      this.deps.reportError(marker.sessionId, error);
    }
  }

  /** Whether the turn's backend is holding it open for background work: its hold
   * marker started and not ended. Only the backend's own marker counts — agent
   * task edges are also emitted by backends that never hold, and their ends can
   * be lost. Read only when a silent or dead turn is about to be settled, so a
   * long log is read at most once per idle window. */
  async turnHeldForBackgroundWork(marker: RunningTurnRecord): Promise<boolean> {
    let held = false;
    for (const { event } of await this.deps.store.getEventsAfter(
      marker.sessionId,
      marker.promptSeq,
    )) {
      if (event.t === 'task' && event.id === BACKGROUND_HOLD_TASK_ID) {
        held = event.phase !== 'ended';
      }
    }
    return held;
  }

  /**
   * Append and publish an event only while `anchor` is still the session's
   * in-flight turn AND that turn has stayed silent since the sweep last looked. Returns
   * the seq it landed at, or `null` — the caller settles a turn on the strength of that
   * write, so a write that failed or was refused proves nothing about the turn and must
   * not license one. A store blip therefore costs the sweep a window, not a wrongly
   * killed turn: the marker stays open and the next window probes it again.
   */
  async emitEventForTurn(
    anchor: RunningTurnRecord & { silentSinceSeq: number },
    event: AgentEvent,
  ): Promise<number | null> {
    try {
      const persisted = await this.deps.store.appendEventForRunningTurn(
        anchor.sessionId,
        anchor,
        event,
      );
      if (persisted === null) return null;
      this.deps.bus?.publish(anchor.sessionId, {
        seq: persisted.seq,
        ts: persisted.ts,
        event,
      });
      return persisted.seq;
    } catch (error) {
      this.deps.reportError(anchor.sessionId, error);
      return null;
    }
  }

  /**
   * Shut an abandoned turn's Runner out of the session's log before the turn is settled
   * on a verdict that never confirmed the Runner gone. Returns whether the session is
   * safe to release: a fence that could not be written leaves a possibly-live Runner
   * able to stream into a successor's transcript, which is worse than staying fenced
   * for another retry — so the caller retries instead of settling.
   *
   * A turn with no identity was never bound to a Runner and has no frame stream to
   * close, so there is nothing to fence and nothing to wait for.
   */
  async fenceAbandonedTurn(marker: RunningTurnRecord): Promise<boolean> {
    if (marker.turnId === null) return true;
    try {
      await this.deps.store.fenceAbandonedTurn(marker.sessionId, marker.turnId);
      return true;
    } catch (error) {
      this.deps.reportError(marker.sessionId, error);
      return false;
    }
  }

  /** Whether the session's log has moved past `seq`. */
  async spokeSince(sessionId: string, seq: number): Promise<boolean> {
    return (await this.deps.store.latestEventSeq(sessionId)) > seq;
  }

  /**
   * Probe the Runner of a turn believed to be RUNNING. Deliberately not
   * {@link discoverAbandonedRunner}: that one answers `dead` when no seam is wired or
   * the marker carries no turn id, which is the right default for a turn a restart
   * already abandoned but would be fatal here — it would settle healthy turns on
   * every deployment that has no discovery seam. Absent proof, the turn stands.
   */
  async probeInFlightRunner(marker: RunningTurnRecord): Promise<RunnerRecoveryOutcome> {
    if (this.deps.runnerRecovery === undefined || marker.turnId === null) {
      return { status: 'uncertain' };
    }
    return await this.discoverAbandonedRunner(marker);
  }

  /**
   * Discover an abandoned turn's Runner (ADR 0006 D7 step 1), BOUNDED so a slow or
   * hanging seam cannot wedge the startup recovery of the OTHER sessions (recovery
   * runs before the queue drains). Nothing to discover — no seam, or a legacy marker
   * with no turn id — resolves to `dead` (the unchanged legacy settle). A discovery
   * error or a timeout resolves to `uncertain`: keep the marker for a later restart
   * rather than wrongly interrupting a turn that may still be live.
   */
  async discoverAbandonedRunner(marker: RunningTurnRecord): Promise<RunnerRecoveryOutcome> {
    if (this.deps.runnerRecovery === undefined || marker.turnId === null) {
      return { status: 'dead' };
    }
    const turnId = marker.turnId;
    const discovery = this.deps.runnerRecovery
      .discover({ sessionId: marker.sessionId, turnId, startCommandId: marker.startCommandId })
      .catch((error: unknown): RunnerRecoveryOutcome => {
        this.deps.reportError(marker.sessionId, error);
        return { status: 'uncertain' };
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<RunnerRecoveryOutcome>((resolve) => {
      timer = setTimeout(
        () => resolve({ status: 'uncertain' }),
        this.deps.runnerRecoveryDiscoverTimeoutMs ?? RUNNER_RECOVERY_DISCOVER_TIMEOUT_MS,
      );
      timer.unref?.();
    });
    try {
      return await Promise.race([discovery, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
