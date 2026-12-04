import type { AgentEvent } from '@verity/events';
import type { RunningTurnRecord } from '@verity/store';
import type { ConductorDeps } from './conductor-deps.js';
import type { RunnerRecoveryOutcome } from './runner-contract.js';
import { BACKGROUND_HOLD_MAX_MS } from './background-work.js';

interface LivenessTurn {
  controller: AbortController;
  settled: boolean;
}

interface LivenessDeps<Handle extends LivenessTurn> {
  store: Pick<
    ConductorDeps['store'],
    | 'listRunningTurns'
    | 'getSession'
    | 'latestEventSeq'
    | 'fenceRunningTurnIfSilent'
    | 'releaseRunningTurnFence'
    | 'scheduleMessageProjection'
  >;
  bus: ConductorDeps['bus'];
  currentTurn: (sessionId: string) => Handle | undefined;
  awaitingPermission: (sessionId: string) => boolean;
  uncertainRecovery: (sessionId: string) => boolean;
  retryUncertainRecovery: (marker: RunningTurnRecord) => Promise<void>;
  reportError: (sessionId: string, error: unknown) => void;
  probe: (marker: RunningTurnRecord) => Promise<RunnerRecoveryOutcome>;
  heldForBackgroundWork: (marker: RunningTurnRecord) => Promise<boolean>;
  forceCancel: (sessionId: string, handle: Handle) => Promise<'confirmed' | 'unconfirmed' | 'none'>;
  reapUnconfirmed: (sessionId: string, handle: Handle) => void;
  closeSession: (sessionId: string) => void;
  forceSettle: (sessionId: string, handle: Handle) => Promise<void>;
  emitEvent: (
    marker: RunningTurnRecord & { silentSinceSeq: number },
    event: AgentEvent,
  ) => Promise<number | null>;
  cleanupAttachments: (marker: RunningTurnRecord) => Promise<void>;
  cancelTurn: (sessionId: string) => Promise<unknown>;
}

/** How often the in-flight liveness sweep runs. */
const TURN_LIVENESS_SWEEP_MS = 30_000;
/** How many consecutive sweeps an in-flight turn may append NO event before its
 * Runner is probed. Startup recovery only settles turns a restart left behind; a
 * Runner that dies while the Server keeps running produced no such crash, so
 * nothing reclassified it — the turn simply stopped emitting and the session
 * badged `running` until an operator noticed. Silence alone is never treated as
 * death (a long build or a slow tool legitimately emits nothing), it only triggers
 * the probe; the seam still has to CONFIRM the Runner is gone. 10 × 30s = 5min. */
const TURN_LIVENESS_IDLE_SWEEPS = 10;
/** How many silent windows may end in a confirmed-live probe before the turn is
 * released. The sandbox watchdog is the first line of defence; this server-side
 * bound also covers a worker that is alive but no longer scheduling its turn.
 * 6 × 5 minutes = 30 minutes. An uncertain probe never contributes. */
const TURN_LIVENESS_STALLED_WINDOWS = 6;
/** The same bound for a turn its backend holds open for background work (the
 * hold marker in `background-work.ts`). Such a turn is legitimately silent while
 * a background command or monitor runs, up to the hold limit; two more windows
 * let the backend's own limit fire first, so this only catches a backend that
 * failed to end its hold. */
const TURN_LIVENESS_BACKGROUND_STALLED_WINDOWS =
  Math.ceil(BACKGROUND_HOLD_MAX_MS / (TURN_LIVENESS_SWEEP_MS * TURN_LIVENESS_IDLE_SWEEPS)) + 2;
/** Transcript wording when the probe confirms an in-flight turn's Runner is gone. */
const DEAD_RUNNER_NOTICE =
  'The Runner executing this turn is gone — Verity stopped waiting and released the ' +
  'session. Any work it had already reported is above; send the message again to continue.';
/** Added when the lost turn still had background tasks open: the commands or
 * monitors the agent was waiting for ended with its Runner, so their results and
 * the follow-up the agent announced will not arrive. */
export const BACKGROUND_WORK_LOST_NOTICE =
  'Background work this turn was still running (commands or monitors the agent was ' +
  'waiting for) ended with it; its results and any follow-up the agent announced will ' +
  'not arrive.';
/** The stall release for a turn its backend held for background work: it already
 * outlived the hold limit, so "half an hour" would misstate what happened. */
const STALLED_HELD_RUNNER_NOTICE =
  'The Runner executing this turn kept it open for background work beyond the hold ' +
  'limit and then stopped responding — Verity stopped waiting and released the session. ' +
  BACKGROUND_WORK_LOST_NOTICE;
const STALLED_RUNNER_NOTICE =
  'The Runner executing this turn is still alive but has produced nothing for half ' +
  'an hour — Verity stopped waiting and released the session. Send the message ' +
  'again to continue.';

export class ConductorLiveness<Handle extends LivenessTurn> {
  constructor(private readonly deps: LivenessDeps<Handle>) {}

  /** Per-session liveness bookkeeping for the in-flight sweep: the newest event seq
   * observed for the turn, and how many consecutive sweeps it has stood still. */
  private readonly livenessSeen = new Map<
    string,
    { seq: number; idleSweeps: number; liveProbes: number }
  >();
  private livenessSweepTimer: ReturnType<typeof setInterval> | undefined;
  /** Guards against a sweep still running when the next tick fires. */
  private livenessSweepRunning = false;
  private livenessSweepInFlight: Promise<void> | undefined;
  /**
   * Arm the in-flight liveness sweep (idempotent). Started once `Conductor.recover` has
   * finished so it covers the whole life of a running Server, and stopped by
   * `Conductor.drainOnShutdown`. `unref`'d: a pending sweep must never hold the process
   * open.
   */
  startTurnLivenessSweep(): void {
    if (this.livenessSweepTimer !== undefined) return;
    const timer = setInterval(() => {
      if (this.livenessSweepInFlight !== undefined) return;
      const sweep = this.runTurnLivenessSweep();
      this.livenessSweepInFlight = sweep;
      void sweep.finally(() => {
        if (this.livenessSweepInFlight === sweep) this.livenessSweepInFlight = undefined;
      });
    }, TURN_LIVENESS_SWEEP_MS);
    timer.unref?.();
    this.livenessSweepTimer = timer;
  }

  async stopTurnLivenessSweep(timeoutMs: number): Promise<void> {
    if (this.livenessSweepTimer === undefined) return;
    clearInterval(this.livenessSweepTimer);
    this.livenessSweepTimer = undefined;
    this.livenessSeen.clear();
    if (this.livenessSweepInFlight !== undefined) {
      await Promise.race([
        this.livenessSweepInFlight,
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    }
  }

  /**
   * Whether the sweep is still allowed to act. Clearing the interval does NOT stop a
   * sweep already in progress: it can sit in a probe for the whole discovery timeout
   * and come back long after shutdown began. Acting then would be actively wrong —
   * `Conductor.drainOnShutdown` deliberately LEAVES reattachable markers open so their
   * external Worker survives the restart for D7 recovery, and a late `cancelTurn`
   * would kill exactly that Worker (plus write to a store that is being torn down).
   * So every step of a sweep that follows an await re-checks this and bails.
   */
  private get livenessSweepArmed(): boolean {
    return this.livenessSweepTimer !== undefined;
  }

  /** Recheck one project's turns after a Sandbox lifecycle change, without replaying queues. */
  async reconcileProjectTurns(projectId: string): Promise<void> {
    // Startup recovery owns the markers until it arms this sweep. It already probes
    // them, so a container started by recovery must not recursively recover them again.
    if (!this.livenessSweepArmed) return;
    const previous = this.livenessSweepInFlight;
    const operation = (async () => {
      await previous;
      if (!this.livenessSweepArmed) return;
      this.livenessSweepRunning = true;
      try {
        for (const marker of await this.deps.store.listRunningTurns()) {
          if (!this.livenessSweepArmed) return;
          const session = await this.deps.store.getSession(marker.sessionId);
          if (session?.projectId !== projectId) continue;
          try {
            if (this.deps.uncertainRecovery(marker.sessionId)) {
              await this.deps.retryUncertainRecovery(marker);
            } else {
              await this.checkTurnLiveness(marker, true);
            }
          } catch (error) {
            this.deps.reportError(marker.sessionId, error);
          }
        }
      } finally {
        this.livenessSweepRunning = false;
      }
    })();
    this.livenessSweepInFlight = operation;
    try {
      await operation;
    } finally {
      if (this.livenessSweepInFlight === operation) this.livenessSweepInFlight = undefined;
    }
  }

  /**
   * One sweep over every durable in-flight marker. Sessions the recovery path already
   * owns (`uncertainRecovery`) are skipped — it has its own bounded retry and settling
   * both from here would double-write. Best-effort per marker: one failure can't
   * strand the rest, and a failing store just defers the sweep to the next tick.
   */
  private async runTurnLivenessSweep(): Promise<void> {
    // One sweep at a time. Each probe is bounded by the discovery timeout, so a few
    // unreachable Runners already push a sweep past the interval — exactly the broken
    // deployment this exists for. Overlapping sweeps would advance the same idle
    // window twice and could settle one marker from two ticks at once.
    if (this.livenessSweepRunning) return;
    this.livenessSweepRunning = true;
    try {
      let markers: RunningTurnRecord[];
      try {
        markers = await this.deps.store.listRunningTurns();
      } catch {
        // A store blip must not be read as "no turns are running" — that would drop
        // every session's idle history and restart all their windows. Skip this tick.
        return;
      }
      const open = new Set(markers.map((marker) => marker.sessionId));
      for (const sessionId of [...this.livenessSeen.keys()]) {
        if (!open.has(sessionId)) this.livenessSeen.delete(sessionId);
      }
      for (const marker of markers) {
        if (!this.livenessSweepArmed) return; // stopped mid-sweep (shutdown)
        if (this.deps.uncertainRecovery(marker.sessionId)) continue;
        try {
          await this.checkTurnLiveness(marker);
        } catch (error) {
          this.deps.reportError(marker.sessionId, error);
        }
      }
    } finally {
      this.livenessSweepRunning = false;
    }
  }

  /**
   * Advance one marker's idle window, and probe its Runner once the window is full.
   * The event log is the activity signal rather than an in-memory frame counter: it
   * is what a reattached turn, a supervisor-written transcript and a locally-run turn
   * all update, so one rule covers every transport.
   */
  private async checkTurnLiveness(
    marker: RunningTurnRecord,
    lifecycleChange = false,
  ): Promise<void> {
    // `MAX(seq)` rather than reading the tail: this runs for every in-flight turn on
    // every sweep, and a long turn's tail grows without bound — all that is needed
    // here is whether the number moved. Floored at the marker's anchor so the very
    // first window starts from the prompt even for a turn that has emitted nothing.
    const newest = Math.max(
      await this.deps.store.latestEventSeq(marker.sessionId),
      marker.promptSeq,
    );
    // A turn waiting on the operator is legitimately silent, so it can never count as
    // STALLED. It is still probed: a Sandbox that died under an open permission card
    // leaves the card unanswerable (its control socket is gone), and skipping the probe
    // here kept exactly that turn `running` forever. Only a confirmed-dead verdict acts.
    const awaitingOperator = this.deps.awaitingPermission(marker.sessionId);
    const seen = this.livenessSeen.get(marker.sessionId);
    if (!lifecycleChange && (seen === undefined || seen.seq !== newest)) {
      this.livenessSeen.set(marker.sessionId, { seq: newest, idleSweeps: 0, liveProbes: 0 });
      return;
    }
    const idleSweeps = (seen?.idleSweeps ?? 0) + 1;
    this.livenessSeen.set(marker.sessionId, {
      seq: newest,
      idleSweeps,
      liveProbes: seen?.liveProbes ?? 0,
    });
    if (!lifecycleChange && idleSweeps < TURN_LIVENESS_IDLE_SWEEPS) return;
    // The handle whose Runner is about to be probed — captured here so the settle below
    // can tell "still the turn I probed" from "the session moved on while I probed".
    const probed = this.deps.currentTurn(marker.sessionId);
    const outcome = await this.deps.probe(marker);
    // `uncertain` proves nothing and resets the confirmed-live count. `live` is a
    // positive observation: the Runner exists, but an unchanged transcript says
    // its turn is making no visible progress.
    const liveProbes =
      outcome.status === 'live' && !awaitingOperator && !lifecycleChange
        ? (seen?.liveProbes ?? 0) + 1
        : 0;
    // Read once, and only when the ordinary bound is reached: a held turn is
    // legitimately silent until its backend's hold limit.
    const held =
      outcome.status === 'live' &&
      liveProbes >= TURN_LIVENESS_STALLED_WINDOWS &&
      (await this.deps.heldForBackgroundWork(marker));
    const stalled =
      outcome.status === 'live' &&
      liveProbes >=
        (held ? TURN_LIVENESS_BACKGROUND_STALLED_WINDOWS : TURN_LIVENESS_STALLED_WINDOWS);
    if (outcome.status !== 'dead' && !stalled) {
      this.livenessSeen.set(marker.sessionId, { seq: newest, idleSweeps: 0, liveProbes });
      return;
    }
    this.livenessSeen.delete(marker.sessionId);
    if (!this.livenessSweepArmed) return;
    if (stalled) {
      // A live verdict without the exact in-memory handle cannot be cancelled
      // turn-safely: a session-scoped fallback could overtake this turn settling
      // and hit its queued successor. Leave it open and require another window.
      if (probed === undefined) {
        this.livenessSeen.set(marker.sessionId, {
          seq: newest,
          idleSweeps: 0,
          liveProbes: TURN_LIVENESS_STALLED_WINDOWS - 1,
        });
        return;
      }
      const stalledNotice: AgentEvent = {
        t: 'notice',
        role: 'agent',
        text: held ? STALLED_HELD_RUNNER_NOTICE : STALLED_RUNNER_NOTICE,
      };
      // Atomically claim the still-silent transcript and close its frame stream,
      // but do not publish yet: every abort path removes exactly this fence+notice.
      let claimed: { seq: number; ts: number; fenceSeq: number; noticeSeq: number | null } | null;
      try {
        claimed = await this.deps.store.fenceRunningTurnIfSilent(marker, newest, stalledNotice);
      } catch (error) {
        this.deps.reportError(marker.sessionId, error);
        return;
      }
      if (claimed === null) return;
      const rollBackClaim = async (): Promise<void> => {
        try {
          await this.deps.store.releaseRunningTurnFence(
            marker,
            claimed.noticeSeq,
            claimed.fenceSeq,
          );
        } catch (error) {
          this.deps.reportError(marker.sessionId, error);
        }
      };
      if (!this.livenessSweepArmed || this.deps.currentTurn(marker.sessionId) !== probed) {
        await rollBackClaim();
        return;
      }

      probed.controller.abort();
      const termination = await this.deps.forceCancel(marker.sessionId, probed);
      if (
        !this.livenessSweepArmed ||
        probed.settled ||
        this.deps.currentTurn(marker.sessionId) !== probed
      ) {
        await rollBackClaim();
        return;
      }
      if (termination === 'unconfirmed') {
        await rollBackClaim();
        this.deps.reapUnconfirmed(marker.sessionId, probed);
        return;
      }
      const live = this.deps.currentTurn(marker.sessionId);
      if (!this.livenessSweepArmed || live !== probed) {
        await rollBackClaim();
        return;
      }
      this.deps.bus?.publish(marker.sessionId, {
        seq: claimed.seq,
        ts: claimed.ts,
        event: stalledNotice,
      });
      this.deps.store.scheduleMessageProjection();
      this.deps.closeSession(marker.sessionId);
      await this.deps.forceSettle(marker.sessionId, live);
      return;
    }
    // The verdict is about ONE turn as it was ONE probe ago — up to the discovery
    // timeout. Since then the probed turn may have spoken, finished with a result, or
    // handed the session to a queued successor. Write the notice CONDITIONALLY on both
    // halves of what was observed: the marker still anchoring this turn, and the log not
    // having moved since `newest`. One statement, so unlike a re-read it cannot be
    // overtaken between the check and the write — a notice claiming the Runner is gone
    // can never land after that Runner's own result. Nothing written means the
    // observation is out of date, and out-of-date verdicts are dropped whole.
    const noticeSeq = await this.deps.emitEvent(
      { ...marker, silentSinceSeq: newest },
      {
        t: 'notice',
        role: 'agent',
        text: (await this.deps.heldForBackgroundWork(marker))
          ? `${DEAD_RUNNER_NOTICE} ${BACKGROUND_WORK_LOST_NOTICE}`
          : DEAD_RUNNER_NOTICE,
      },
    );
    if (noticeSeq === null) return;
    // Re-validate before the destructive half: settling acts on the SESSION, and the
    // notice write is long enough for the turn to be replaced, for the Runner to speak
    // after all, or for shutdown to begin. The notice carries the silence forward — it
    // landed only while the log was still where the probe left it, so requiring it to
    // still be the NEWEST event extends that proof up to here.
    if (!(await this.deadVerdictStillApplies(marker, noticeSeq))) return;
    void this.deps.cleanupAttachments(marker);
    // A dead Runner cannot emit again. A stalled Runner is deliberately still
    // alive, so fence its turn BEFORE releasing the session: even an acknowledged
    // cancel may race with a final frame, and that frame must never land in a
    // queued successor's transcript. A transient fencing failure leaves the turn
    // in flight and retries after another confirmed-live window.
    // What the checks above and below guard is the SESSION moving on, not the Runner
    // coming back: `dead` is only ever a supervisor-CONFIRMED absence (see
    // `Conductor.probeInFlightRunner` — no seam, no turn id, or any ambiguity answers
    // `uncertain` and returns above), so there is no Runner left to resume speaking.
    // A turn that spoke on its own account has therefore been replaced or settled by
    // the time it shows up here, which is exactly what the marker, the silence and the
    // handle identity below test.
    //
    // Aim the settle at the TURN, not the session. `this.turns` is read and used with
    // no await in between, so a successor that took the session over since the probe is
    // detected here rather than cancelled — a read that merely PRECEDES a session-keyed
    // cancel can always be overtaken. The settle below reuses the Stop path's own
    // force-settle, so it keeps the terminal event ahead of the marker clear and a
    // crash mid-settle leaves an orphan tail recovery can finish rather than a
    // dropped one.
    const live = this.deps.currentTurn(marker.sessionId);
    if (live !== undefined) {
      if (live !== probed) return; // a different turn holds the session now
      // The supervisor liveness verdict is already the termination certificate;
      // do not require the dead turn's per-turn control socket to acknowledge a
      // redundant cancel before finalizing it.
      //
      // Detach THIS side from the dead Runner. Skipping the cancel round-trip is
      // about not waiting on a control socket nobody is listening on; it is not a
      // reason to leave the turn attached. Two things stay armed otherwise: the
      // handle's abort signal, which still gates the auto-resume continuation, and
      // — for a reattached turn — the runner client's frame tail, which runs until
      // its own force-cancel aborts it. Both levers are local. The force is bounded
      // as everywhere else, so a seam that never answers costs this sweep a second
      // rather than wedging it, and its verdict is deliberately ignored: the
      // supervisor already CONFIRMED the Runner gone, which is the stronger
      // certificate — this call is cleanup, not proof.
      live.controller.abort();
      await this.deps.forceCancel(marker.sessionId, live);
      // Revalidate after that await, as every session-keyed step does: the turn may
      // have settled or handed the session to a successor while it ran, and
      // closeSession/force-settle are keyed by session id.
      if (live.settled || this.deps.currentTurn(marker.sessionId) !== live) return;
      // The Runner is confirmed gone, so any in-process backend client state for this
      // session is orphaned too. The Stop path this used to take frees it; skipping it
      // here would leak a child per dead Runner. Ordered BEFORE the settle exactly as
      // there: closeSession is keyed by session id, and the settle is what lets a
      // queued successor start, so closing after it could terminate the SUCCESSOR's
      // backend.
      this.deps.closeSession(marker.sessionId);
      await this.deps.forceSettle(marker.sessionId, live);
      return;
    }
    // No handle at all: the fence is held by a turn whose object is already gone, so
    // there is nothing turn-scoped left to aim at and only the session-keyed force
    // settle can release it. Guarded by `probed` for the same reason as above — if the
    // turn we probed still had a handle, its disappearance means it has moved on.
    if (probed !== undefined) return;
    await this.deps.cancelTurn(marker.sessionId);
  }

  /**
   * Whether a `dead` probe verdict may still be acted on destructively. The awaits it
   * follows are long enough to invalidate it:
   *
   * - The probed turn can settle on its own and a QUEUED SUCCESSOR can start — and
   *   `cancelTurn` is keyed by session id, so acting on the stale verdict would kill
   *   a healthy new turn. Re-read the marker and require it to still be the same turn.
   * - Shutdown can begin at any point. `Conductor.drainOnShutdown` deliberately leaves
   *   reattachable markers OPEN so their external Worker survives the restart for D7
   *   reattach; settling one here would kill exactly that Worker.
   * - The Runner can speak again — a probe answers `dead` for a Sandbox that was merely
   *   unreachable too. `noticeSeq` is the last event the log was proven to end at, so
   *   anything after it is the turn contradicting the verdict, and it keeps its turn.
   */
  private async deadVerdictStillApplies(
    marker: RunningTurnRecord,
    noticeSeq: number,
  ): Promise<boolean> {
    if (!this.livenessSweepArmed) return false;
    const current = (await this.deps.store.listRunningTurns()).find(
      (row) => row.sessionId === marker.sessionId,
    );
    if ((await this.deps.store.latestEventSeq(marker.sessionId)) > noticeSeq) return false;
    // Re-checked AFTER the reads as well: shutdown can begin while they are outstanding,
    // and a marker snapshot taken before that says nothing about the turn's fate after.
    if (!this.livenessSweepArmed) return false;
    return (
      current !== undefined &&
      current.turnId === marker.turnId &&
      current.markerId === marker.markerId &&
      current.promptSeq === marker.promptSeq
    );
  }
}
