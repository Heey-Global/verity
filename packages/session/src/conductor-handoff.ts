import type { ConductorDeps } from './conductor-deps.js';
import { buildHandoffPromptWithStoredResults } from './handoff.js';

type HandoffStore = Pick<
  ConductorDeps['store'],
  'getEvents' | 'getEventsAfter' | 'getAttachment' | 'getSessionMoveNotice'
>;

/**
 * Prepend a serialized transcript of the history the target backend HASN'T SEEN to
 * `prompt`, so it continues with context across a backend boundary (see
 * {@link buildHandoffPromptWithStoredResults}). `sinceSeq` is the active backend's recorded context
 * cursor (`session_backend_state.context_seq`): the events it already carries in
 * its native thread are excluded. `sinceSeq = 0` (a cold backend, no thread)
 * serializes the full history. The current turn's prompt was just persisted as the
 * trailing `prompt` event, so it's always dropped from the history. Returns `prompt`
 * unchanged when the gap holds no prior conversation (a genuinely fresh session, or
 * a same-backend resume whose thread is already current).
 */
async function withHandoffContext(
  store: HandoffStore,
  sessionId: string,
  prompt: string,
  sinceSeq = 0,
): Promise<string> {
  const events =
    sinceSeq > 0
      ? (await store.getEventsAfter(sessionId, sinceSeq)).map((e) => e.event)
      : await store.getEvents(sessionId);
  let lastPrompt = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]?.t === 'prompt') {
      lastPrompt = i;
      break;
    }
  }
  const priorEvents = lastPrompt >= 0 ? events.slice(0, lastPrompt) : events;
  return buildHandoffPromptWithStoredResults(
    priorEvents,
    prompt,
    (id, maxBytes) => store.getAttachment(id, maxBytes),
    {
      workspaceChanged: (await store.getSessionMoveNotice(sessionId)) !== undefined,
    },
  );
}

/** Resolve the prompt lazily and reuse the transcript across resume retries.
 * A cold backend needs the full history. A backend with a recorded cursor
 * needs only the gap. A canonical Claude resume without a cursor already has
 * its native transcript and receives the original prompt.
 */
export function createHandoffPromptResolver(
  store: HandoffStore,
  sessionId: string,
  prompt: string,
  contextSeq: number | undefined,
): (resumeId: string | undefined) => Promise<string> {
  let coldPrompt: string | undefined;
  let gapPrompt: string | undefined;
  return async (resumeId) => {
    if (resumeId === undefined) {
      coldPrompt ??= await withHandoffContext(store, sessionId, prompt);
      return coldPrompt;
    }
    if (contextSeq === undefined) return prompt;
    gapPrompt ??= await withHandoffContext(store, sessionId, prompt, contextSeq);
    return gapPrompt;
  };
}
