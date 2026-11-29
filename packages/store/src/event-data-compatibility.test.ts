import { expect, it, vi } from 'vitest';
import { EventDataCompatibility } from './event-data-compatibility.js';
import { EventStore } from './store.js';
import { createTestDb } from './testing.js';

it('reads bounded history through an overridable prototype method', async () => {
  const ctx = await createTestDb();
  try {
    class CustomStore extends EventStore {
      override async getEventsBeforeSeq() {
        return { events: [], hasMore: false };
      }
    }
    const store = new CustomStore(ctx.db);
    const read = vi.spyOn(store, 'getEventsBeforeSeq');
    expect(Object.hasOwn(EventStore.prototype, 'getBoundedHistory')).toBe(false);
    expect(Object.hasOwn(EventDataCompatibility.prototype, 'getBoundedHistory')).toBe(true);
    expect(await store.getBoundedHistory('history-session', 40)).toMatchObject({
      events: [],
      snapshotSeq: 0,
    });
    expect(read).toHaveBeenCalledExactlyOnceWith('history-session', expect.any(Number), 40);
  } finally {
    await ctx.close();
  }
});
