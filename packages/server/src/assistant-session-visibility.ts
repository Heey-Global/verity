import type { EventStore } from '@verity/store';

/** The active assistant has its own conversation and approval endpoints. */
export async function isActiveAssistantSession(store: Pick<EventStore, 'assistant'>, id: string) {
  const assistant = await store.assistant.settings();
  return assistant.enabled && assistant.session_id === id;
}
