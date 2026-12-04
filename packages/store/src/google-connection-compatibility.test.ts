import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { GoogleConnectionCompatibility } from './google-connection-compatibility.js';
import { EventStore } from './store.js';
import { createTestDb, type TestDb } from './testing.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});

it('preserves inherited Google methods and routes read callbacks through overrides', async () => {
  const userId = '00000000-0000-4000-8000-000000000001';
  await ctx.store.createSession({
    sessionId: 'callback-session',
    worktree: '/wt/callback',
    model: 'claude-opus-4-8',
  });
  const result = {
    sessionId: 'callback-session',
    accountEmail: 'override@example.test',
    enabledAt: new Date(0),
  };
  class CustomStore extends EventStore {
    override async getSessionGmailConnection() {
      return result;
    }
  }
  const store = new CustomStore(ctx.db);
  const callback = vi.spyOn(store, 'getSessionGmailConnection');
  const inherited = vi.spyOn(GoogleConnectionCompatibility.prototype, 'enableSessionGmail');
  try {
    expect(
      await store.enableSessionGmail('callback-session', 'saved@example.test', userId),
    ).toEqual(result);
    expect(callback).toHaveBeenCalledWith('callback-session', userId);
    expect(inherited).toHaveBeenCalledOnce();
    expect(Object.hasOwn(EventStore.prototype, 'enableSessionGmail')).toBe(false);
  } finally {
    callback.mockRestore();
    inherited.mockRestore();
  }
});

it('forwards Google methods to their corresponding collaborator method with the same arguments', async () => {
  const methods = Object.getOwnPropertyNames(GoogleConnectionCompatibility.prototype).filter(
    (name) => name !== 'constructor',
  );
  const targets = Object.fromEntries(
    methods.map((name) => [name, vi.fn().mockResolvedValue(name)]),
  );
  const store = Object.assign(
    Object.create(EventStore.prototype) as Record<string, (...args: unknown[]) => Promise<unknown>>,
    { googleConnections: targets },
  );
  for (const name of methods) {
    const method = store[name]!;
    const args = Array.from({ length: method.length }, (_, index) => 'argument-' + index);
    expect(await method.apply(store, args)).toBe(name);
    expect(targets[name]).toHaveBeenCalledExactlyOnceWith(...args);
    expect(Object.hasOwn(EventStore.prototype, name)).toBe(false);
  }
  expect(methods).toHaveLength(17);
});
