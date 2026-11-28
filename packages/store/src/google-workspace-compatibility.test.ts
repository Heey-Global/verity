import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { EventStore } from './store.js';
import { GoogleWorkspaceCompatibility } from './google-workspace-compatibility.js';
import { createTestDb, type TestDb } from './testing.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  await ctx.store.createSession({ sessionId: 'workspace', worktree: '/workspace', model: 'test' });
});
afterAll(async () => {
  await ctx.close();
});

const file = {
  sessionId: 'workspace',
  fileId: 'deck',
  name: 'Deck',
  webViewLink: 'https://example.com/deck',
};

it('keeps inherited methods available to prototype spies and subclass overrides', async () => {
  class CustomStore extends EventStore {
    reads = 0;
    override async getSessionWorkspaceFile(sessionId: string) {
      this.reads++;
      return super.getSessionWorkspaceFile(sessionId);
    }
  }
  const store = new CustomStore(ctx.db);
  const spy = vi.spyOn(EventStore.prototype, 'setSessionWorkspaceFile');
  try {
    const record = await store.setSessionSlideDeck(file);
    expect(spy).toHaveBeenCalledWith({ ...file, kind: 'slides' });
    expect(spy.mock.contexts).toEqual([store]);
    expect(await store.getSessionSlideDeck(file.sessionId)).toMatchObject(record);
    expect(store.reads).toBe(1);
    const descriptor = Object.getOwnPropertyDescriptor(
      GoogleWorkspaceCompatibility.prototype,
      'getSessionSlideDeck',
    );
    expect(descriptor).toMatchObject({ writable: true, configurable: true, enumerable: false });
    expect(Object.hasOwn(store, 'getSessionSlideDeck')).toBe(false);
  } finally {
    spy.mockRestore();
  }
});

it('dispatches revision and invocation aliases through instance overrides', async () => {
  const store = new EventStore(ctx.db);
  const revision = vi.spyOn(store, 'updateSessionWorkspaceRevision').mockResolvedValue(false);
  const claim = vi
    .spyOn(store, 'claimGoogleSlideInvocation')
    .mockResolvedValue({ status: 'pending' });
  const complete = vi.spyOn(store, 'completeGoogleSlideInvocation').mockResolvedValue();
  const input = { invocationId: 'call', sessionId: 'workspace', turnId: 'turn' };
  expect(await store.updateSessionSlideDeckRevision('workspace', 'assignment', 'revision')).toBe(
    false,
  );
  expect(revision).toHaveBeenCalledWith('workspace', 'assignment', 'revision');
  expect(await store.claimGoogleWorkspaceInvocation(input)).toEqual({ status: 'pending' });
  expect(claim).toHaveBeenCalledWith(input);
  await store.completeGoogleWorkspaceInvocation('call', { done: true });
  expect(complete).toHaveBeenCalledWith('call', { done: true });
  expect(revision.mock.contexts[0]).toBe(store);
  expect(claim.mock.contexts[0]).toBe(store);
  expect(complete.mock.contexts[0]).toBe(store);
});

it('uses the active transaction after the compatibility object has been constructed', async () => {
  const store = new EventStore(ctx.db);
  await store.setSessionSlideDeck(file);
  const before = await store.getSessionWorkspaceFile('workspace');
  await expect(
    store.withEgressDestinationTransaction(async () => {
      await store.updateSessionWorkspaceRevision('workspace', before!.assignmentId, 'rolled-back');
      expect(await store.getSessionWorkspaceFile('workspace')).toMatchObject({
        revisionId: 'rolled-back',
      });
      throw new Error('rollback');
    }),
  ).rejects.toThrow('rollback');
  expect(await store.getSessionWorkspaceFile('workspace')).toEqual(before);
});
