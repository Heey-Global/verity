import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { EventStore } from '@verity/store';
import { createTestDb, truncateAll } from '@verity/store/testing';
import { Conductor } from './conductor.js';

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let store: EventStore;
beforeAll(async () => {
  ctx = await createTestDb();
  store = new EventStore(ctx.db);
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  await store.createSession({ sessionId: 's', worktree: '/wt/s', model: 'm' });
  await store.appendEvent('s', { t: 'session', id: 's', model: 'm', worktree: '/wt/s' });
});
afterAll(async () => ctx.close());
const request = {
  requestId: 'receipt',
  toolUseId: 'receipt',
  toolName: 'verity_http_request',
  input: { url: 'https://api.example.com' },
};

it('durably admits one continuation across conductor recreation and repeated refreshes', async () => {
  const run = vi.fn(async () => ({ sessionId: 's', exitCode: 0, stderr: '', aborted: false }));
  const create = () => new Conductor({ store, backend: { run }, worktreeExists: async () => true });
  const first = create();
  await first.resumeDetachedPermission('s', request, 'user', async () => true);
  await vi.waitFor(() => expect(first.isBusy('s')).toBe(false));
  expect(run).toHaveBeenCalledTimes(1);
  const restarted = create();
  await Promise.all(
    [1, 2, 3].map(() => restarted.resumeDetachedPermission('s', request, 'user', async () => true)),
  );
  await vi.waitFor(() => expect(restarted.isBusy('s')).toBe(false));
  expect(run).toHaveBeenCalledTimes(1);
  const prompts = (await store.getEvents('s')).filter((row) => row.t === 'prompt');
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toMatchObject({ initiatedBy: { userId: 'user' } });
});

it('does not touch the session again for a continuation that already ran', async () => {
  const run = vi.fn(async () => ({ sessionId: 's', exitCode: 0, stderr: '', aborted: false }));
  const onSessionChanged = vi.fn();
  const conductor = new Conductor({
    store,
    backend: { run },
    worktreeExists: async () => true,
    onSessionChanged,
  });
  // A session or project approval stays listed until it expires, so every overview
  // read resumes it. Each announced change would cause the next read.
  conductor.configureDetachedPermissions({
    list: async () => [],
    decide: async () => false,
    resumeApproved: (id) => conductor.resumeDetachedPermission(id, request, 'user'),
  });
  await conductor.refreshDetachedPermissions('s');
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(conductor.isBusy('s')).toBe(false));
  onSessionChanged.mockClear();
  await conductor.refreshDetachedPermissions('s');
  await conductor.refreshDetachedPermissions('s');
  expect(onSessionChanged).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledTimes(1);
});

it('does not retry a refused continuation on every read, and never shows it as a turn', async () => {
  const run = vi.fn(async () => ({ sessionId: 's', exitCode: 0, stderr: '', aborted: false }));
  const conductor = new Conductor({ store, backend: { run }, worktreeExists: async () => true });
  const shown: boolean[] = [];
  const validate = vi.fn(async () => {
    shown.push(conductor.isBusy('s', { turnOnly: true }));
    return false;
  });
  const clock = vi.spyOn(Date, 'now');
  try {
    const start = 1_800_000_000_000;
    clock.mockReturnValue(start);
    await conductor.resumeDetachedPermission('s', request, 'user', validate);
    await conductor.resumeDetachedPermission('s', request, 'user', validate);
    expect(validate).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(start + 10_000);
    await conductor.resumeDetachedPermission('s', request, 'user', validate);
    expect(validate).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
  }
  expect(shown).toEqual([false, false]);
  expect(run).not.toHaveBeenCalled();
});

it('continues a second approval as soon as the first one parked with it has finished', async () => {
  let finish = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const run = vi.fn(async () => {
    if (run.mock.calls.length === 1) await gate;
    return { sessionId: 's', exitCode: 0, stderr: '', aborted: false };
  });
  const conductor = new Conductor({ store, backend: { run }, worktreeExists: async () => true });
  const other = { ...request, requestId: 'other', toolUseId: 'other' };
  const resumeBoth = async () => {
    await conductor.resumeDetachedPermission('s', request, 'user');
    await conductor.resumeDetachedPermission('s', other, 'user');
  };
  await conductor.dispatchTurn('s', 'operator turn');
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  await resumeBoth();
  finish();
  // The first continuation takes the lock; the second finds the session busy.
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(conductor.isBusy('s')).toBe(false));
  await resumeBoth();
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3));
  await vi.waitFor(() => expect(conductor.isBusy('s')).toBe(false));
});

it('revalidates deferred admission and preserves a reserved continuation for a later retry', async () => {
  const run = vi.fn(async () => ({ sessionId: 's', exitCode: 0, stderr: '', aborted: false }));
  const first = new Conductor({ store, backend: { run }, worktreeExists: async () => true });
  await first.resumeDetachedPermission('s', request, undefined, async () => false);
  expect(run).not.toHaveBeenCalled();
  const restarted = new Conductor({ store, backend: { run }, worktreeExists: async () => true });
  await restarted.resumeDetachedPermission('s', request, undefined, async () => true);
  await vi.waitFor(() => expect(restarted.isBusy('s')).toBe(false));
  expect(run).toHaveBeenCalledTimes(1);
});

it('keeps pending hydration readable when optional continuation recovery fails', async () => {
  const first = new Conductor({
    store,
    backend: { run: async () => ({ sessionId: 's', exitCode: 0, stderr: '', aborted: false }) },
    worktreeExists: async () => true,
  });
  first.configureDetachedPermissions({
    list: async () => [request],
    decide: async () => false,
    resumeApproved: async () => {
      throw new Error('backend unavailable');
    },
  });
  await expect(first.refreshDetachedPermissions('s')).resolves.toBeUndefined();
  await expect(first.refreshDetachedPermissions('s')).resolves.toBeUndefined();
  expect(first.pendingPermissions('s')).toEqual(['receipt']);
  const notices = (await store.getEvents('s')).filter((row) => row.t === 'notice');
  expect(notices).toHaveLength(1);
});
