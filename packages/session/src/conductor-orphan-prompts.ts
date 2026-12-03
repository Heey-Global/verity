import type { AgentEvent } from '@verity/events';
import type { ConductorDeps } from './conductor-deps.js';
import { toRuntimeOpts, type QueuedConductorTurn } from './conductor-queue-options.js';

interface OrphanPromptDependencies {
  store: Pick<ConductorDeps['store'], 'listSessions' | 'getEvents' | 'getAttachment'>;
  queues: Pick<Map<string, QueuedConductorTurn[]>, 'get' | 'set'>;
  reportError: (sessionId: string, error: unknown) => void;
}

function isSealedStoreRecoveryError(event: AgentEvent | undefined): boolean {
  return (
    event?.t === 'error' &&
    /secret store is sealed|unlock it with the master password/i.test(event.message)
  );
}

export async function recoverOrphanTailPrompts(
  sessions: Set<string>,
  handled: ReadonlySet<string>,
  { store, queues, reportError }: OrphanPromptDependencies,
): Promise<void> {
  for (const session of await store.listSessions()) {
    // A session whose in-flight turn was just settled by marker-driven recovery
    // must NOT also have its trailing prompt re-run — that IS the SR-1 double-run.
    if (handled.has(session.sessionId)) continue;
    try {
      const events = await store.getEvents(session.sessionId);
      const prompts: Extract<AgentEvent, { t: 'prompt' }>[] = [];
      let i = events.length - 1;
      while (i >= 0 && isSealedStoreRecoveryError(events[i])) i -= 1;
      for (; i >= 0; i--) {
        const event = events[i];
        if (event?.t !== 'prompt') break;
        prompts.unshift(event);
      }
      if (prompts.length === 0) continue;
      const queue = queues.get(session.sessionId) ?? [];
      for (const prompt of prompts) {
        queue.push({
          prompt: prompt.text,
          opts: await toRuntimeOpts(
            store,
            prompt.attachments !== undefined ? { attachments: prompt.attachments } : {},
          ),
          displayPrompt: prompt.text,
          promptAlreadyPersisted: true,
          ...(prompt.initiatedBy && { initiatedBy: prompt.initiatedBy }),
          ...(prompt.origin && { origin: prompt.origin }),
        });
      }
      queues.set(session.sessionId, queue);
      sessions.add(session.sessionId);
    } catch (error) {
      reportError(session.sessionId, error);
    }
  }
}
