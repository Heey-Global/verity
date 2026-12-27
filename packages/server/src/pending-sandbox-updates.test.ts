import type { PendingSandboxUpdateRecord } from '@verity/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ACTIVITY_CHECK_DEADLINE_MS,
  PendingSandboxUpdates,
  type PendingUpdateOutcome,
} from './pending-sandbox-updates.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const request = {
  forceRebuild: false,
  confirmWarnings: true,
  interruptServices: true,
  consent: { services: ['web'], previews: [] },
};

function memoryStore(rows = new Map<string, PendingSandboxUpdateRecord>()) {
  return {
    rows,
    list: async () => new Map(rows),
    set: async (id: string, value: PendingSandboxUpdateRecord) => void rows.set(id, value),
    clear: async (id: string) => void rows.delete(id),
  };
}

it('checks again after 1, 2, 4, 8 and 15 seconds and starts once activity is verified', async () => {
  const started = Date.now();
  const at: number[] = [];
  const outcomes: PendingUpdateOutcome['state'][] = Array(5).fill('unconfirmed');
  const run = vi.fn(async (): Promise<PendingUpdateOutcome> => {
    at.push((Date.now() - started) / 1000);
    return { state: (outcomes.shift() ?? 'finished') as 'finished' | 'unconfirmed' };
  });
  const store = memoryStore();
  const updates = new PendingSandboxUpdates({ store, run });
  await updates.add('p', request);
  expect(updates.get('p')).toMatchObject({ state: 'checking', attempts: 0 });
  await vi.advanceTimersByTimeAsync(61_000);
  expect(at).toEqual([1, 3, 7, 15, 30, 60]);
  expect(updates.get('p')).toBeUndefined();
  expect(store.rows.size).toBe(0);
});

it('stops at the deadline without running the update, and leaves one decision', async () => {
  const run = vi.fn(async (): Promise<PendingUpdateOutcome> => ({ state: 'unconfirmed' }));
  const updates = new PendingSandboxUpdates({ store: memoryStore(), run });
  await updates.add('p', request);
  await vi.advanceTimersByTimeAsync(ACTIVITY_CHECK_DEADLINE_MS + 60_000);
  expect(updates.get('p')?.state).toBe('timed_out');
  const checks = run.mock.calls.length;
  await vi.advanceTimersByTimeAsync(ACTIVITY_CHECK_DEADLINE_MS);
  expect(run).toHaveBeenCalledTimes(checks);
});

// A restart must not hand out a fresh ten minutes, nor forget the request.
it('continues after a restart on the original clock', async () => {
  const run = vi.fn(async (): Promise<PendingUpdateOutcome> => ({ state: 'unconfirmed' }));
  const store = memoryStore();
  const first = new PendingSandboxUpdates({ store, run });
  await first.add('p', request);
  await vi.advanceTimersByTimeAsync(ACTIVITY_CHECK_DEADLINE_MS - 40_000);
  first.close();
  const second = new PendingSandboxUpdates({ store, run });
  await second.restore();
  expect(second.get('p')).toMatchObject({ state: 'checking', consent: request.consent });
  await vi.advanceTimersByTimeAsync(80_000);
  expect(second.get('p')?.state).toBe('timed_out');
});

// The provisioner owns the attempt once it starts: a record left behind would
// replace the sandbox a second time after a restart.
it('forgets the durable request before the sandbox may change', async () => {
  const store = memoryStore();
  let finish!: () => void;
  const updates = new PendingSandboxUpdates({
    store,
    run: async (_id, _request, begin) => {
      expect(await begin()).toBe(true);
      expect(store.rows.size).toBe(0);
      await new Promise<void>((resolve) => (finish = resolve));
      return { state: 'finished' };
    },
  });
  await updates.add('p', request);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(updates.get('p')).toBeUndefined();
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(updates.get('p')).toBeUndefined();
});

it('refuses to begin when the person decided otherwise during the check', async () => {
  let release!: () => void;
  const began: boolean[] = [];
  const updates = new PendingSandboxUpdates({
    store: memoryStore(),
    run: async (_id, _request, begin) => {
      await new Promise<void>((resolve) => (release = resolve));
      began.push(await begin());
      return { state: 'finished' };
    },
  });
  await updates.add('p', request);
  await vi.advanceTimersByTimeAsync(1_000);
  await updates.cancel('p');
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(began).toEqual([false]);
});

it('keeps a failed attempt visible with its message', async () => {
  const updates = new PendingSandboxUpdates({
    store: memoryStore(),
    run: async () => ({ state: 'failed', error: 'image build failed' }),
  });
  await updates.add('p', request);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(updates.get('p')).toMatchObject({ state: 'failed', error: 'image build failed' });
});

it('does not begin when it is cancelled while the record is being removed', async () => {
  const store = memoryStore();
  const updates: PendingSandboxUpdates = new PendingSandboxUpdates({
    store: {
      ...store,
      clear: async (id) => {
        store.rows.delete(id);
        if (updates.get(id) === undefined) void updates.cancel(id);
      },
    },
    run: async (_id, _request, begin) => {
      expect(await begin()).toBe(false);
      return { state: 'finished' };
    },
  });
  await updates.add('p', request);
  await vi.advanceTimersByTimeAsync(1_000);
  expect.assertions(1);
});

it.each(['during the check', 'while the record is removed'])(
  'keeps the request for the next process when the server stops %s',
  async (when) => {
    const store = memoryStore();
    const updates: PendingSandboxUpdates = new PendingSandboxUpdates({
      store: {
        ...store,
        clear: async (id) => {
          store.rows.delete(id);
          updates.close();
        },
      },
      run: async (_id, _request, begin) => {
        if (when === 'during the check') updates.close();
        expect(await begin()).toBe(false);
        return { state: 'finished' };
      },
    });
    await updates.add('p', request);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.rows.get('p')).toMatchObject({ state: 'checking' });
    expect.assertions(2);
  },
);

it('leaves no record when a cancel overtakes a slow save', async () => {
  const store = memoryStore();
  const updates = new PendingSandboxUpdates({
    store: {
      ...store,
      set: async (id, value) => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        store.rows.set(id, value);
      },
    },
    run: async () => ({ state: 'finished' }),
  });
  const added = updates.add('p', request);
  const cancelled = updates.cancel('p');
  await vi.advanceTimersByTimeAsync(200);
  await Promise.all([added, cancelled]);
  expect(store.rows.size).toBe(0);
});
