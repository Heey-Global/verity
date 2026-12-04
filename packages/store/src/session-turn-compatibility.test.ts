import { expect, it, vi } from 'vitest';
import { EventStore } from './store.js';
import { SessionTurnCompatibility } from './session-turn-compatibility.js';
import { createTestDb } from './testing.js';

it('resolves a turn initiator through an overridden running-turn reader', async () => {
  const ctx = await createTestDb();
  try {
    class CustomStore extends EventStore {
      override async listRunningTurns() {
        return [
          {
            sessionId: 'session',
            promptSeq: 42,
            startedAt: new Date(0),
            turnId: 'turn',
            startCommandId: 'command',
          },
        ];
      }
      override async promptInitiatorAt() {
        return { userId: 'person' };
      }
    }
    const store = new CustomStore(ctx.db);
    const read = vi.spyOn(store, 'listRunningTurns');
    const prompt = vi.spyOn(store, 'promptInitiatorAt');
    expect(await store.runningTurnInitiator('session', 'turn')).toEqual({ userId: 'person' });
    expect(read).toHaveBeenCalledOnce();
    expect(prompt).toHaveBeenCalledExactlyOnceWith('session', 42);
    expect(Object.hasOwn(EventStore.prototype, 'runningTurnInitiator')).toBe(false);
    expect(Object.hasOwn(SessionTurnCompatibility.prototype, 'runningTurnInitiator')).toBe(true);
  } finally {
    await ctx.close();
  }
});
