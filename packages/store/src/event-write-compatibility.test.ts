import { expect, it, vi } from 'vitest';
import { EventStore, RUNNER_FRAME_PROTOCOL_VERSION } from './store.js';
import { EventWriteCompatibility } from './event-write-compatibility.js';
import { createTestDb } from './testing.js';

it('schedules projection through an overridden prototype method after event persistence', async () => {
  const ctx = await createTestDb();
  try {
    const readEventWrites = vi.fn();
    class CustomStore extends EventStore {
      protected override get eventWrites() {
        readEventWrites();
        return super.eventWrites;
      }

      override scheduleMessageProjection(): void {}
    }
    const store = new CustomStore(ctx.db);
    await store.createSession({
      sessionId: 'write-callback',
      worktree: '/wt/write',
      model: 'claude-opus-4-8',
    });
    readEventWrites.mockClear();
    const schedule = vi.spyOn(store, 'scheduleMessageProjection');
    await store.ingestRunnerFrame('write-callback', {
      protocolVersion: RUNNER_FRAME_PROTOCOL_VERSION,
      runnerInstanceId: 'instance',
      turnId: 'turn',
      frameSeq: 1,
      payloadHash: 'frame-hash',
      event: { t: 'text', delta: 'persisted' },
    });
    expect(readEventWrites).toHaveBeenCalled();
    expect(schedule).toHaveBeenCalled();
    expect(await store.getEvents('write-callback')).toContainEqual({
      t: 'text',
      delta: 'persisted',
    });
    expect(Object.hasOwn(EventStore.prototype, 'appendEvent')).toBe(false);
    expect(Object.hasOwn(EventWriteCompatibility.prototype, 'appendEvent')).toBe(true);
  } finally {
    await ctx.close();
  }
});
