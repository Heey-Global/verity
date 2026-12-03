import { setTimeout as sleep } from 'node:timers/promises';
import type { RunResult } from './backend-contract.js';
import type { ConductorDeps } from './conductor-deps.js';
import { isExternalInterruptionExitCode } from './conductor-turn-output.js';

/** Pause before an auto-resume replay — long enough for the transient conditions
 * worth replaying (a refreshed token landing, a redeployed gateway coming back) to
 * clear, short enough that a recovering session does not look stuck. */
const AUTO_RESUME_DELAY_MS = 3_000;

type AutoResumeDependencies = Pick<
  ConductorDeps,
  'store' | 'autoResumeAttempts' | 'autoResumeDelayMs'
>;

export class ConductorAutoResume {
  private readonly attempts: number;
  private readonly delayMs: number;

  constructor(
    private readonly deps: AutoResumeDependencies,
    private readonly isDeleting: (sessionId: string) => boolean,
  ) {
    this.attempts = deps.autoResumeAttempts ?? 1;
    this.delayMs = deps.autoResumeDelayMs ?? AUTO_RESUME_DELAY_MS;
  }

  /**
   * Replay a turn whose backend positively confirms the prompt never began.
   *
   * A silent CLI failure before its protocol start marker would otherwise be
   * terminalized and leave the session idle until another message arrives. The
   * backend's explicit `failedBeforeExecution` classification distinguishes that
   * safe case from mid-turn failures, where execution or external side effects may
   * already have happened and replay is therefore forbidden.
   *
   * Re-queued exactly like startup recovery replays a tail prompt
   * after a restart: `promptAlreadyPersisted` reuses the operator's ORIGINAL prompt
   * event instead of forging a second one, so the chat shows one message and one
   * answer. Enqueued from the run body, so the `finally` that already drains the
   * queue dispatches it.
   *
   * Deliberately NOT replayed: an operator cancel (`aborted`, or a signal exit
   * code), a turn whose budget is spent, any unclassified failure, or a turn that
   * persisted an event before dying (see the defense-in-depth guard below).
   */
  async maybeReplay(
    sessionId: string,
    spent: number,
    sinceSeq: number,
    result: RunResult,
    signal: AbortSignal,
    enqueue: () => void,
  ): Promise<boolean | 'cancelled'> {
    if (this.isDeleting(sessionId)) return false;
    if (this.attempts <= 0) return false;
    if (result.aborted || result.exitCode === 0) return false;
    if (isExternalInterruptionExitCode(result.exitCode)) return false;
    if (spent >= this.attempts) return false;
    if (result.failedBeforeExecution !== true) return false;

    // Defense in depth: the backend phase signal is the authority because missing
    // transcript events alone cannot rule out an external side effect. Structured
    // rate-limit metadata is safe and must survive retry exhaustion; anything else
    // means the attempt progressed too far to replay.
    const produced = await this.deps.store.getEventsAfter(sessionId, sinceSeq);
    if (produced.some(({ event }) => event.t !== 'rate_limit')) return false;

    try {
      await sleep(this.delayMs, undefined, { signal });
    } catch (error) {
      if (signal.aborted) return 'cancelled';
      throw error;
    }
    // Close the timer-boundary race: cancellation may be delivered after the
    // abortable sleep resolves but before this continuation gets to enqueue.
    if (signal.aborted) return 'cancelled';

    enqueue();
    return true;
  }
}
