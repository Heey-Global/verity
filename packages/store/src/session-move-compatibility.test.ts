import { expect, it, vi } from 'vitest';
import { EventStore } from './store.js';
import { SessionMoveCompatibility } from './session-move-compatibility.js';
import { createTestDb } from './testing.js';

it('retains backend identities returned through an overridden prototype method', async () => {
  const ctx = await createTestDb();
  try {
    class CustomStore extends EventStore {
      override async getSessionBackendStates(sessionId: string) {
        const states = await super.getSessionBackendStates(sessionId);
        return states.map((state) => ({ ...state, backendSessionId: 'overridden-id' }));
      }
    }
    const store = new CustomStore(ctx.db);
    for (const id of ['source', 'target']) {
      await store.upsertProject({
        id,
        owner: 'local',
        repo: id,
        kind: 'local',
        containerName: id,
        state: 'active',
      });
    }
    await store.createSession({
      sessionId: 'move-callback',
      worktree: '/source/session',
      projectId: 'source',
      model: 'claude-test',
    });
    await store.upsertSessionBackendState({
      sessionId: 'move-callback',
      backend: 'claude',
      backendSessionId: 'original-id',
      contextSeq: 0,
    });
    const readStates = vi.spyOn(store, 'getSessionBackendStates');
    await store.prepareSessionMove({
      sessionId: 'move-callback',
      operationId: 'move',
      sourceProjectId: 'source',
      sourceWorktree: '/source/session',
      targetProjectId: 'target',
      targetWorktree: '/target/session',
      branch: 'move',
      onCommits: 'block',
    });
    expect(readStates).toHaveBeenCalledWith('move-callback');
    const move = await store.getSessionMove('move-callback', 'move');
    expect(JSON.parse(move!.backend_ids_json)).toEqual(['move-callback', 'overridden-id']);
    expect(Object.hasOwn(EventStore.prototype, 'prepareSessionMove')).toBe(false);
    expect(Object.hasOwn(SessionMoveCompatibility.prototype, 'prepareSessionMove')).toBe(true);
  } finally {
    await ctx.close();
  }
});
