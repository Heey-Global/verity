import type { FastifyBaseLogger } from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import type { ServerDeps } from './server-deps.js';
import { startProjectRelayMigrationScheduler } from './server-support.js';

afterEach(() => vi.useRealTimers());

it('preserves unknown discovery through the scheduler and distinguishes confirmed no updates', async () => {
  vi.useFakeTimers();
  const statusAll = vi
    .fn()
    .mockRejectedValueOnce(new Error('Discovery unavailable'))
    .mockResolvedValue(
      new Map([
        ['current-project', { state: 'current' }],
        ['unknown-project', { state: 'unknown' }],
      ]),
    );
  const reconcileRelays = vi.fn(async () => undefined);
  const stop = startProjectRelayMigrationScheduler(
    {
      listProjects: async () => [],
      sandboxUpdates: { statusAll },
      provisioner: { reconcileRelays },
    } as unknown as ServerDeps,
    { info: vi.fn(), warn: vi.fn() } as unknown as FastifyBaseLogger,
    async () => false,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(reconcileRelays).toHaveBeenCalledTimes(1);
    const first = reconcileRelays.mock.calls[0] as unknown as [
      unknown,
      { updateAvailable?: ReadonlySet<string>; updateCurrent?: ReadonlySet<string> },
    ];
    expect(first[1].updateAvailable).toBeUndefined();
    expect(first[1].updateCurrent).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2000);
    expect(reconcileRelays).toHaveBeenCalledTimes(2);
    const next = reconcileRelays.mock.calls[1] as unknown as [
      unknown,
      { updateAvailable?: ReadonlySet<string>; updateCurrent?: ReadonlySet<string> },
    ];
    expect(next[1].updateAvailable).toEqual(new Set());
    expect(next[1].updateCurrent).toEqual(new Set(['current-project']));
  } finally {
    stop();
  }
});

it('logs a reconcile failure during the startup handoff once, and warns once it outlasts it', async () => {
  vi.useFakeTimers();
  const reconcileRelays = vi.fn(async () => {
    throw new Error('relay socket still owned');
  });
  const info = vi.fn();
  const warn = vi.fn();
  const debug = vi.fn();
  const stop = startProjectRelayMigrationScheduler(
    { listProjects: async () => [], provisioner: { reconcileRelays } } as unknown as ServerDeps,
    { info, warn, debug } as unknown as FastifyBaseLogger,
    async () => false,
  );
  const failures = (call: unknown[]) =>
    typeof call[1] === 'string' && call[1].startsWith('relay migration reconcile failed');
  try {
    // Two-second retries for the first 30 s: one line with the reason, the rest at debug.
    await vi.advanceTimersByTimeAsync(29_999);
    expect(reconcileRelays).toHaveBeenCalledTimes(15);
    expect(info.mock.calls.filter(failures)).toEqual([
      [
        { err: expect.objectContaining({ message: 'relay socket still owned' }) },
        'relay migration reconcile failed during the startup handoff; retrying every two seconds',
      ],
    ]);
    expect(debug.mock.calls.filter(failures)).toHaveLength(14);
    expect(warn.mock.calls.filter(failures)).toEqual([]);

    // The first pass after the window warns, and so does each one-minute pass after it.
    await vi.advanceTimersByTimeAsync(1);
    expect(warn.mock.calls.filter(failures)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(warn.mock.calls.filter(failures)).toHaveLength(2);
    expect(info.mock.calls.filter(failures)).toHaveLength(1);
  } finally {
    stop();
  }
});
