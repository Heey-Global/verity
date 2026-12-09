import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  projectEgressAvailability,
  projectEgressFailure,
  projectEgressHealthReasons,
  projectEgressInstallationFailure,
  projectEgressStatusReader,
  type ProjectEgressHealth,
} from './project-egress-health.js';

afterEach(() => vi.useRealTimers());
it('caches display probes but rechecks readiness when enabling', async () => {
  vi.useFakeTimers();
  const health = vi
    .fn<() => Promise<ProjectEgressHealth>>()
    .mockResolvedValue({ available: true, reason: 'ready' });
  const status = projectEgressAvailability(() => ({ health }));
  expect((await status()).available).toBe(true);
  health.mockResolvedValue({ available: false, reason: 'service_unreachable' });
  expect((await status()).available).toBe(true);
  expect(health).toHaveBeenCalledTimes(1);
  expect((await status(true)).reason).toBe('service_unreachable');
  expect(health).toHaveBeenCalledTimes(2);
  health.mockResolvedValue({ available: true, reason: 'ready' });
  await vi.advanceTimersByTimeAsync(10_001);
  expect((await status()).available).toBe(true);
});
it('uses installation failures only as an outage explanation, never as readiness', async () => {
  let installation: unknown = { version: 1, state: 'unavailable', reason: 'runtime_unsupported' };
  const health = vi
    .fn<() => Promise<ProjectEgressHealth>>()
    .mockResolvedValue({ available: false, reason: 'socket_missing' });
  const status = projectEgressAvailability(
    () => ({ health }),
    () => installation,
  );
  expect(await status()).toEqual({ available: false, reason: 'runtime_unsupported' });
  installation = { version: 1, state: 'ready', reason: 'ready' };
  expect(await status(true)).toEqual({ available: false, reason: 'socket_missing' });
  installation = { version: 1, state: 'unavailable', reason: 'private host exception' };
  expect((await status(true)).reason).toBe('socket_missing');
  installation = { version: 1, state: 'unavailable', reason: 'controller_failed' };
  health.mockResolvedValue({ available: true, reason: 'ready' });
  expect((await status(true)).available).toBe(true);
});
it('does not let missing or corrupt provisioning diagnostics break settings', async () => {
  const status = projectEgressAvailability(
    () => undefined,
    () => {
      throw new Error('private file');
    },
  );
  expect(await status()).toEqual({ available: false, reason: 'not_configured' });
  expect(projectEgressInstallationFailure(null)).toBeUndefined();
  expect(
    projectEgressInstallationFailure({
      version: 2,
      state: 'unavailable',
      reason: 'runtime_unsupported',
    }),
  ).toBeUndefined();
  expect(projectEgressFailure(new Error('private error'))).toEqual({
    available: false,
    reason: 'host_not_ready',
  });
  expect(projectEgressHealthReasons).not.toContain('private error');
});

it('explains missing managed wiring without treating pending provisioning as readiness', async () => {
  const pending = projectEgressAvailability(
    () => undefined,
    undefined,
    () => true,
  );
  expect(await pending(true)).toEqual({ available: false, reason: 'provisioning_pending' });
  const ready = projectEgressAvailability(
    () => ({ health: async () => ({ available: true, reason: 'ready' }) }),
    undefined,
    () => true,
  );
  expect(await ready(true)).toEqual({ available: true, reason: 'ready' });
  const failure = projectEgressAvailability(
    () => undefined,
    () => ({ version: 1, state: 'unavailable', reason: 'provisioning_failed' }),
    () => true,
  );
  expect((await failure(true)).reason).toBe('provisioning_failed');
});

it.each(['provisioning_in_progress', 'mandatory_inventory_incomplete'] as const)(
  'exposes the fixed installation reason %s without implying readiness',
  (reason) => {
    expect(projectEgressInstallationFailure({ version: 1, state: 'unavailable', reason })).toEqual({
      available: false,
      reason,
    });
  },
);

it.each([
  'assessment_authorization_invalid',
  'docker_host_unsupported',
  'native_package_unavailable',
  'relay_runtime_missing',
] as const)('retains fixed installation precondition %s without granting readiness', (reason) => {
  expect(projectEgressInstallationFailure({ version: 1, state: 'unavailable', reason })).toEqual({
    available: false,
    reason,
  });
  expect(projectEgressInstallationFailure({ version: 1, state: 'ready', reason })).toBeUndefined();
});

it('keeps authenticated live inventory status authoritative over the persistent reboot fallback', async () => {
  const health = vi.fn<() => Promise<ProjectEgressHealth>>();
  const status = projectEgressAvailability(
    () => ({ health }),
    () => ({ version: 1, state: 'unavailable', reason: 'controller_failed' }),
  );
  health.mockResolvedValue({ available: true, reason: 'ready' });
  expect(await status(true)).toEqual({ available: true, reason: 'ready' });
  health.mockResolvedValue({ available: false, reason: 'mandatory_inventory_incomplete' });
  expect(await status(true)).toEqual({
    available: false,
    reason: 'mandatory_inventory_incomplete',
  });
  health.mockResolvedValue({ available: false, reason: 'service_unreachable' });
  expect(await status(true)).toEqual({ available: false, reason: 'controller_failed' });
});
it('reads the host status beside the control socket, in the shared bind mount', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'egress-status-'));
  try {
    await writeFile(
      join(directory, 'status.json'),
      '{"version":1,"state":"unavailable","reason":"controller_failed"}\n',
    );
    expect(projectEgressStatusReader(join(directory, 'control.sock'))()).toEqual({
      version: 1,
      state: 'unavailable',
      reason: 'controller_failed',
    });
    expect(projectEgressStatusReader(undefined)()).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
it('explains every outcome the host controller records instead of a missing socket', async () => {
  // Read from the host script: a reason it writes but the Server drops would
  // silently fall back to `socket_missing`, which is what hid a failed controller.
  const source = await readFile(
    new URL('../../../scripts/project-egress-managed.py', import.meta.url),
    'utf8',
  );
  const declared = /^CONTROLLER_PREFLIGHT_REASONS = frozenset\(\(([^)]*)\)\)/mu.exec(source)?.[1];
  const reasons = [...(declared ?? '').matchAll(/'([a-z_]+)'/gu)].map((match) => match[1]!);
  expect(reasons.length).toBeGreaterThan(0);
  for (const reason of [...reasons, 'controller_failed']) {
    const health = vi
      .fn<() => Promise<ProjectEgressHealth>>()
      .mockResolvedValue({ available: false, reason: 'socket_missing' });
    const status = projectEgressAvailability(
      () => ({ health }),
      () => ({ version: 1, state: 'unavailable', reason }),
    );
    expect(await status(), reason).toEqual({ available: false, reason });
  }
});
