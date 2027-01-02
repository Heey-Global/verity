import type { AgentEvent } from '@verity/events';

// Only the very end of the turn's prose decides "did it end on a question"; a
// short rolling tail is enough and bounds memory on a long, chatty turn.
const QUESTION_TAIL_MAX_CHARS = 512;

/** Prose "ends with a question" when it ends in a question mark, ignoring
 * trailing whitespace and common closing wrappers (quotes, brackets, emphasis
 * marks). Deliberately fail-safe, not fail-loud: a miss degrades to the ordinary
 * completion, a false positive only asks for a low-cost reply (ADR 0008 §Fire
 * points). */
export function endsWithQuestion(prose: string): boolean {
  return prose.replace(/[\s"'`)*_\]]+$/u, '').endsWith('?');
}

/**
 * Follows one turn's events and marks its `result` when the agent's last
 * top-level prose asks the operator something. Decided here, once, and stored
 * with the event: whoever asks later whether the session waits for an answer
 * (push, overview, a restarted server) reads the same verdict instead of
 * judging the text again.
 */
export class QuestionTail {
  private tail = '';

  /** The event to store; a `result` gains `asksUser` when the turn asks. */
  observe(event: AgentEvent): AgentEvent {
    // Text nested under a tool is a subagent's output, not addressed to the operator.
    if (event.t === 'text' && event.parentToolId === undefined) {
      this.tail = (this.tail + event.delta).slice(-QUESTION_TAIL_MAX_CHARS);
    } else if (event.t === 'result') {
      const asks = event.stopReason !== 'cancelled' && endsWithQuestion(this.tail);
      this.tail = '';
      if (asks) return { ...event, asksUser: true };
    }
    return event;
  }

  /** The operator wrote into the running turn: what was asked before is answered. */
  answered(): void {
    this.tail = '';
  }
}
