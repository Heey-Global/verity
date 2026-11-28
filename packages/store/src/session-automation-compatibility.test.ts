import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { EventStore } from './store.js';
import { SessionAutomationCompatibility } from './session-automation-compatibility.js';
import { createTestDb, type TestDb } from './testing.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  await ctx.store.createSession({
    sessionId: 'automation',
    worktree: '/automation',
    model: 'test',
  });
});
afterAll(async () => {
  await ctx.close();
});

it('preserves inherited prototype spies, subclass overrides and marker results', async () => {
  class CustomStore extends EventStore {
    calls = 0;
    override async markSessionAutomation(sessionId: string, marker: string) {
      this.calls++;
      return super.markSessionAutomation(sessionId, marker);
    }
  }
  const store = new CustomStore(ctx.db);
  const spy = vi.spyOn(EventStore.prototype, 'markSessionAutomation');
  try {
    expect(await store.markSessionAutomation('automation', 'once')).toBe(true);
    expect(await store.markSessionAutomation('automation', 'once')).toBe(false);
    expect(await store.hasSessionAutomationMarker('automation', 'once')).toBe(true);
    expect(await store.deleteSessionAutomationMarker('automation', 'once')).toBe(true);
    expect(await store.hasSessionAutomationMarker('automation', 'once')).toBe(false);
    expect(store.calls).toBe(2);
    expect(spy.mock.contexts).toEqual([store, store]);
    expect(Object.hasOwn(store, 'markSessionAutomation')).toBe(false);
    expect(
      Object.getOwnPropertyDescriptor(
        SessionAutomationCompatibility.prototype,
        'markSessionAutomation',
      ),
    ).toMatchObject({ writable: true, configurable: true, enumerable: false });
  } finally {
    spy.mockRestore();
  }
});

it('forwards omitted optional arguments through inherited calls', async () => {
  const spy = vi.spyOn(EventStore.prototype, 'setSessionAutomation');
  try {
    const record = await ctx.store.setSessionAutomation({
      sessionId: 'automation',
      name: 'Review',
      schedule: { kind: 'daily', hour: 9, minute: 0 },
      prompt: 'Review changes',
    });
    expect(record.status).toBe('enabled');
    expect((await ctx.store.getSessionAutomation('automation'))?.id).toBe(record.id);
    expect((await ctx.store.setSessionAutomationStatus('automation', 'paused'))?.status).toBe(
      'paused',
    );
    expect(await ctx.store.deleteSessionAutomation('automation')).toBe(true);
    expect(spy.mock.contexts).toEqual([ctx.store]);
  } finally {
    spy.mockRestore();
  }
});
