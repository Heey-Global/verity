import { createServer, type Server } from 'node:http';
import { mkdtemp, rename, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProjectEgressLifecycle } from './project-egress-lifecycle.js';
import { createEmbeddedProjectEgress } from './embedded-project-egress.js';
import {
  awaitProjectEgressReady,
  projectEgressAvailability,
  ProjectEgressUnavailableError,
  type ProjectEgressHealth,
  type ProjectEgressHealthReason,
} from './project-egress-health.js';
import { probeProjectEgress } from './project-egress-probe-main.js';
import { requireProjectEgress } from './project-egress-start-gate.js';

const token = 'a'.repeat(64);
const ready: ProjectEgressHealth = { available: true, reason: 'ready' };
const down = (reason: ProjectEgressHealthReason): ProjectEgressHealth => ({
  available: false,
  reason,
});
let root: string;
let servers: Server[] = [];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'gate-'));
  await writeFile(join(root, 'key'), token);
});
afterEach(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  servers = [];
  await rm(root, { recursive: true, force: true });
});
/** A host service answering `health`; anything else drops its connection unanswered. */
async function hostService(directory = root, expected = token, refusal?: string) {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      if (request.headers.authorization !== `Bearer ${expected}`) response.writeHead(401).end();
      else if ((JSON.parse(body) as { operation: string }).operation !== 'health')
        request.socket.destroy();
      else if (refusal)
        response.writeHead(409).end(JSON.stringify({ error: 'refused', reason: refusal }));
      else
        response.end(
          JSON.stringify({ state: 'health', protocolVersion: 1, packetEnforcement: true }),
        );
    });
  });
  await new Promise<void>((resolve) => server.listen(join(directory, 'control.sock'), resolve));
  servers.push(server);
  return server;
}
const embedded = (onUnreachable?: () => void) =>
  createEmbeddedProjectEgress(
    join(root, 'control.sock'),
    join(root, 'key'),
    {},
    async () => {},
    onUnreachable,
  )!;

it('waits out an ordinary controller restart', async () => {
  const health = vi
    .fn<() => Promise<ProjectEgressHealth>>()
    .mockResolvedValueOnce(down('socket_missing'))
    .mockResolvedValueOnce(down('service_unreachable'))
    .mockResolvedValueOnce(down('mandatory_inventory_incomplete'))
    .mockResolvedValue(ready);
  await awaitProjectEgressReady(health, { sleep: async () => {} });
  expect(health).toHaveBeenCalledTimes(4);
});

it('gives up at its deadline and does not wait for failures waiting cannot repair', async () => {
  let now = 0;
  const options = {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
  await expect(
    awaitProjectEgressReady(async () => down('socket_missing'), options),
  ).rejects.toMatchObject({ reason: 'socket_missing' });
  expect(now).toBe(30_000);
  for (const reason of ['authentication_failed', 'permission_denied', 'key_unreadable'] as const) {
    const health = vi.fn(async () => down(reason));
    await expect(awaitProjectEgressReady(health, options)).rejects.toBeInstanceOf(
      ProjectEgressUnavailableError,
    );
    expect(health).toHaveBeenCalledOnce();
  }
});

it('reports a gate failure as the caller’s own error, with the cause kept', async () => {
  const cause = new ProjectEgressUnavailableError('socket_missing');
  const failure = await requireProjectEgress(
    {
      projectEgress: {
        awaitReady: () => Promise.reject(cause),
      } as unknown as ProjectEgressLifecycle,
    },
    (message, error) => new Error(message, { cause: error }),
  ).catch((error: unknown) => error);
  expect(failure).toMatchObject({ cause });
  expect((failure as Error).message).toContain('Network protection service is unreachable');
});

it('stops displaying ready as soon as any command cannot reach the service', async () => {
  // The silent failure: Settings and diagnostics kept a ten-second-old `ready`
  // while the same Server failed a start with `service_unreachable`.
  const server = await hostService();
  const status = projectEgressAvailability(() => egress);
  const egress = embedded(status.invalidate);
  expect(await status()).toEqual(ready);
  await expect(egress.current('a')).rejects.toMatchObject({ reason: 'service_unreachable' });
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  servers = [];
  expect(await status()).toEqual(down('socket_missing'));
});

it('does not let a probe that started before the failure restore ready', async () => {
  let answer!: (value: ProjectEgressHealth) => void;
  const health = vi
    .fn<() => Promise<ProjectEgressHealth>>()
    .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    .mockResolvedValue(down('service_unreachable'));
  const status = projectEgressAvailability(() => ({ health }));
  const pending = status();
  status.invalidate();
  answer(ready);
  expect(await pending).toEqual(down('service_unreachable'));
  expect(await status()).toEqual(down('service_unreachable'));
});

it('probes with the candidate’s mounts and tells the causes of a dead connection apart', async () => {
  const mount = join(root, 'mount');
  await mkdir(mount);
  const probe = () =>
    probeProjectEgress({
      socketPath: join(mount, 'control.sock'),
      keyPath: join(root, 'key'),
      timeoutMs: 0,
    });
  expect(await probe()).toBe('socket_missing');
  await hostService(mount);
  expect(await probe()).toBe('ready');
  // A replaced host directory leaves the old mount without a socket although the
  // service answers on the new one.
  const replaced = join(root, 'replaced');
  await rename(mount, replaced);
  await mkdir(mount);
  expect(await probe()).toBe('socket_missing');
  expect(
    await probeProjectEgress({
      socketPath: join(replaced, 'control.sock'),
      keyPath: join(root, 'key'),
      timeoutMs: 0,
    }),
  ).toBe('ready');
  await hostService(mount, 'b'.repeat(64));
  expect(await probe()).toBe('authentication_failed');
});

it('waits in the probe for a restarting service', async () => {
  const pending = probeProjectEgress({
    socketPath: join(root, 'control.sock'),
    keyPath: join(root, 'key'),
    timeoutMs: 10_000,
    intervalMs: 20,
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  await hostService();
  expect(await pending).toBe('ready');
});

it('starts relay-only installations although their direct inventory never completes', async () => {
  // The silent failure: these hosts always report an incomplete inventory, so waiting
  // for it refused every start and would have rolled back every update.
  await hostService(root, token, 'relay_only');
  const egress = embedded();
  expect(await egress.health()).toEqual({
    available: false,
    reason: 'mandatory_inventory_incomplete',
    relayOnly: true,
  });
  await egress.awaitReady();
  expect(
    await probeProjectEgress({
      socketPath: join(root, 'control.sock'),
      keyPath: join(root, 'key'),
      timeoutMs: 0,
    }),
  ).toBe('ready');
});
