import type { AgentEvent } from '@verity/events';
import type { OpenChoices } from './session-inbox-facts.js';
import { deriveSessionStatusFromProjection, type SessionStatus } from './status.js';

/** What a session last asked its operator, while nobody has answered. */
export interface OpenQuestion {
  /** The event that asked. Names the question: a later one has another number. */
  seq: number;
  /** The offered answers; absent for a question asked in prose. */
  choices?: OpenChoices;
}

interface LoggedEvent {
  seq: number;
  event: AgentEvent;
}

const NOT_WAITING: ReadonlySet<SessionStatus> = new Set(['running', 'crashed']);

/**
 * The one rule for "this session asks its operator something", read by the push
 * fire points, the session list and the session detail. Anything that decides it
 * separately will sooner or later announce a question no view shows.
 *
 * Runs over the log or its projection (`SESSION_PROJECTION_EVENT_TYPES`) and
 * never reads past the turn's opening prompt, so a tail that
 * `projectionTailIsSelfContained` accepts answers as the whole log would.
 *
 * - An opening prompt answers what came before it; a steered one does not.
 * - Prose asks through the `asksUser` verdict of the turn's LAST `result`: an
 *   earlier one belongs to a cycle the agent has since continued from.
 * - A turn that was interrupted or crashed is not waiting for an answer.
 *
 * The log alone cannot say whether a turn runs right now. {@link sessionRests}
 * is the other half, and every caller applies both.
 */
export function openQuestionFromLog(
  events: readonly LoggedEvent[],
  status: SessionStatus = deriveSessionStatusFromProjection(
    events.map(({ event }) => event),
    events.length,
  ),
): OpenQuestion | undefined {
  if (NOT_WAITING.has(status)) return undefined;
  let result: LoggedEvent | undefined;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const logged = events[i]!;
    const { event } = logged;
    if (event.t === 'interrupted') return undefined;
    if (event.t === 'prompt' && event.steered !== true) break;
    if (event.t === 'result') result ??= logged;
    if (event.t === 'choices') {
      return {
        seq: logged.seq,
        choices: {
          options: event.options,
          ...(event.question !== undefined ? { question: event.question } : {}),
          ...(event.multiSelect !== undefined ? { multiSelect: event.multiSelect } : {}),
        },
      };
    }
  }
  return status === 'completed' && result?.event.t === 'result' && result.event.asksUser === true
    ? { seq: result.seq }
    : undefined;
}

/** What {@link sessionRests} needs from the conductor. */
export interface TurnActivity {
  isBusy(sessionId: string, options?: { turnOnly?: boolean }): boolean;
  queuedCount?(sessionId: string): number;
}

/** No turn runs or is about to: an open question really waits for its operator.
 * A queued message counts, because it starts the next turn by itself. Maintenance
 * holds the same lock but answers nothing, so it does not hide a question. */
export function sessionRests(conductor: TurnActivity, sessionId: string): boolean {
  return (
    !conductor.isBusy(sessionId, { turnOnly: true }) &&
    (conductor.queuedCount?.(sessionId) ?? 0) === 0
  );
}
