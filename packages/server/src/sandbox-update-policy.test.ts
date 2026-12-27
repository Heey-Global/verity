import { ProjectEgressHealthError } from './project-egress-health.js';
import { createSandboxUpdateView } from './sandbox-update-view.js';
import { UNKNOWN_SANDBOX_UPDATE } from './server-support.js';
import type { ProjectRecord } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import { nightlySandboxUpdate } from './sandbox-update-policy.js';
describe('fixed sandbox update window', () => {
  it.each([
    [2, 59, false],
    [3, 0, true],
    [4, 59, true],
    [5, 0, false],
  ])('local %i:%i => %s', (hour, minute, expected) => {
    expect(
      nightlySandboxUpdate(new Date(2026, 10, 16, hour, minute).getTime(), [
        'dev_server',
        'preview',
      ]),
    ).toBe(expected);
  });
  it.each([['turn'], ['unknown'], ['preview', 'turn'], ['dev_server', 'unknown'], []])(
    'never overrides %j',
    (...reasons) => {
      expect(nightlySandboxUpdate(new Date(2026, 10, 16, 3).getTime(), reasons as never)).toBe(
        false,
      );
    },
  );
});

import { SandboxUpdateTracker, type SandboxUpdateState } from './sandbox-update-policy.js';
it('restores original waiting time and throttles repeated reports', async () => {
  const durable = new Map();
  const store = {
    list: async () => durable,
    set: async (id: string, value: unknown) => {
      durable.set(id, value);
    },
    clear: async (id: string) => {
      durable.delete(id);
    },
  };
  const before = new SandboxUpdateTracker();
  expect(await before.defer(store, 'p', ['preview'], 100)).toBe(true);
  const after = new SandboxUpdateTracker();
  await after.restore(store);
  expect(await after.defer(store, 'p', ['preview'], 1000)).toBe(false);
  expect(after.states.get('p')?.since).toBe(100);
  expect(await after.defer(store, 'p', ['dev_server'], 1001)).toBe(true);
  expect(await after.defer(store, 'p', ['dev_server'], 1001 + 30 * 60_000)).toBe(true);
  await after.clearWait(store, 'p');
  expect(after.states.has('p')).toBe(false);
});
it('starts a fresh wait after recovery and never lets telemetry fail a healthy update', async () => {
  const tracker = new SandboxUpdateTracker();
  await expect(
    tracker.checkRecovery(
      undefined,
      'p',
      async () => ({ state: 'ready', detail: 'restored' }),
      () => 10,
      () => {
        throw new Error('logger unavailable');
      },
    ),
  ).resolves.toBeUndefined();
  expect(tracker.states.get('p')?.recovery?.state).toBe('ready');
  await tracker.defer(undefined, 'p', ['preview'], 10000);
  expect(tracker.states.get('p')?.since).toBe(10000);
  expect(tracker.states.get('p')?.recovery).toBeUndefined();
});
it('terminates a recovery interrupted by server restart and persists its concrete outcome', async () => {
  const saved = {
    since: 10,
    reasons: [],
    reportedAt: 10,
    recovery: { state: 'checking' as const, at: 10, detail: 'Checking' },
  };
  let persisted: unknown;
  const tracker = new SandboxUpdateTracker();
  await tracker.restore({
    list: async () => new Map([['p', saved]]),
    set: async (_id, state) => {
      persisted = state;
    },
    clear: async () => {},
  });
  expect(tracker.states.get('p')?.recovery).toMatchObject({
    state: 'failed',
    detail: expect.stringContaining('server restart'),
  });
  expect(persisted).toEqual(tracker.states.get('p'));
});

it('preserves a manual recovery started before the first reconcile restore', async () => {
  const durable = new Map<string, SandboxUpdateState>();
  const store = {
    list: vi.fn(async () => new Map(durable)),
    set: vi.fn(async (id: string, state: SandboxUpdateState) => {
      durable.set(id, state);
    }),
    clear: async () => {},
  };
  const tracker = new SandboxUpdateTracker();
  await tracker.beginRecovery(store, 'p');
  await tracker.restore(store);
  expect(store.list).toHaveBeenCalledTimes(1);
  expect(store.set).toHaveBeenCalledTimes(1);
  expect(tracker.states.get('p')?.recovery?.state).toBe('checking');
  expect(durable.get('p')?.recovery?.state).toBe('checking');
});

it('serializes concurrent startup restore and manual recovery before any writes', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const saved = {
    since: 10,
    reasons: [],
    reportedAt: 10,
    recovery: { state: 'checking' as const, at: 10, detail: 'Prior process' },
  };
  const durable = new Map<string, SandboxUpdateState>([['p', saved]]);
  const store = {
    list: vi.fn(async () => {
      entered();
      await gate;
      return new Map(durable);
    }),
    set: vi.fn(async (id: string, state: SandboxUpdateState) => {
      durable.set(id, state);
    }),
    clear: async () => {},
  };
  const tracker = new SandboxUpdateTracker();
  const first = tracker.restore(store);
  await started;
  const second = tracker.restore(store);
  const manual = tracker.beginRecovery(store, 'p');
  expect(store.set).not.toHaveBeenCalled();
  release();
  await Promise.all([first, second, manual]);
  expect(store.list).toHaveBeenCalledTimes(1);
  expect(store.set.mock.calls.map(([, state]) => state.recovery?.state)).toEqual([
    'failed',
    'checking',
  ]);
  expect(durable.get('p')?.recovery?.state).toBe('checking');
  expect(tracker.states.get('p')?.recovery?.state).toBe('checking');
});

it('keeps a protected wake refusal separate from update recovery across restarts', async () => {
  const durable = new Map<string, SandboxUpdateState>();
  const store = {
    list: async () => durable,
    set: async (id: string, value: SandboxUpdateState) => {
      durable.set(id, value);
    },
    clear: async (id: string) => {
      durable.delete(id);
    },
  };
  const tracker = new SandboxUpdateTracker();
  const reference = '11111111-2222-4333-8444-555555555555';
  const error = new Error('private daemon details', {
    cause: new ProjectEgressHealthError('host_not_ready', {
      operation: 'refresh-direct',
      httpStatus: 409,
      hostReason: 'direct_refresh_failed',
      correlationId: reference,
    }),
  });
  await tracker.beginRecovery(store, 'p');
  expect(await tracker.recordWakeFailure(store, 'p', error, 0)).toBe(true);
  await tracker.clearWait(store, 'p');
  const restarted = new SandboxUpdateTracker();
  await restarted.restore(store);
  const view = createSandboxUpdateView({
    provisioner: { provision: vi.fn(), sandboxUpdateStates: () => restarted.states },
  });
  const project = { id: 'p', state: 'sleeping', stateChangedAt: new Date(0) } as ProjectRecord;
  const status = () =>
    view.withSelfRepair(project, UNKNOWN_SANDBOX_UPDATE, view.sandboxRepairVerdicts());
  expect(status().wakeFailure).toEqual({
    trigger: 'sandbox_wake',
    reason: 'network_protection',
    reference,
  });
  expect(status().lifecycle?.phase).not.toBe('failed');
  expect(status().recovery).toBeUndefined();
  expect(JSON.stringify(status())).not.toContain('private daemon details');
  project.state = 'failed';
  expect(status().wakeFailure?.reference).toBe(reference);
  project.stateChangedAt = new Date(1);
  expect(status().wakeFailure).toBeUndefined();
  await restarted.clearWakeFailure(store, 'p');
  expect(status().wakeFailure).toBeUndefined();
  expect(durable.has('p')).toBe(false);
});

it('does not parse arbitrary failure text or forward malformed support references', async () => {
  const tracker = new SandboxUpdateTracker();
  expect(
    await tracker.recordWakeFailure(undefined, 'p', new Error('direct_refresh_failed'), 0),
  ).toBe(false);
  await tracker.recordWakeFailure(
    undefined,
    'p',
    new ProjectEgressHealthError('host_not_ready', {
      operation: 'refresh-direct',
      httpStatus: 409,
      hostReason: 'direct_refresh_transient',
      correlationId: 'private daemon details',
    }),
    0,
  );
  expect(tracker.states.get('p')?.wakeFailure).toEqual({
    trigger: 'sandbox_wake',
    reason: 'network_protection',
  });
});

it('starts the unverified clock when nothing else holds the update, and keeps it', async () => {
  const tracker = new SandboxUpdateTracker();
  await tracker.defer(undefined, 'p', ['turn'], 1_000);
  await tracker.defer(undefined, 'p', ['unknown'], 9_000);
  await tracker.defer(undefined, 'p', ['unknown'], 12_000);
  expect(tracker.states.get('p')).toMatchObject({ since: 1_000, unknownSince: 9_000 });
  await tracker.defer(undefined, 'p', ['unknown', 'turn'], 15_000);
  expect(tracker.states.get('p')?.unknownSince).toBeUndefined();
});
