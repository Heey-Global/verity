import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import {
  serveProjectEgressHost,
  hostShutdown,
  verifyProjectEgressDockerHost,
  verifyProjectEgressServiceManager,
} from './project-egress-host-service.js';

function fixture() {
  const events: string[] = [];
  const server = createServer();
  const deps = {
    restore: vi.fn(async () => {
      events.push('deny');
    }),
    deny: vi.fn(async () => {
      events.push('stop-deny');
    }),
    verifyHost: vi.fn(async () => {
      events.push('host');
    }),
    revalidate: vi.fn(async () => {
      events.push('bindings');
    }),
    listen: vi.fn(async () => {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      events.push('socket');
      return server;
    }),
    notifyReady: vi.fn(async () => {
      events.push('ready');
    }),
  };
  return { events, deps, server };
}

it('does not report ready while restored bindings are still being validated', async () => {
  const f = fixture();
  let release!: () => void;
  f.deps.revalidate.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const starting = serveProjectEgressHost(f.deps);
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  expect(f.deps.listen).not.toHaveBeenCalled();
  expect(f.deps.notifyReady).not.toHaveBeenCalled();
  release();
  const service = await starting;
  expect(f.events).toEqual(['deny', 'host', 'socket', 'ready']);
  const a = service.stop();
  expect(service.stop()).toBe(a);
  await a;
  expect(f.server.listening).toBe(false);
  expect(f.deps.restore).toHaveBeenCalledTimes(1);
  expect(f.deps.deny).toHaveBeenCalledTimes(1);
});

it.each(['restore', 'verifyHost', 'revalidate'] as const)(
  'withholds the socket and readiness if %s fails',
  async (stage) => {
    const f = fixture();
    f.deps[stage].mockRejectedValueOnce(new Error('refused'));
    await expect(serveProjectEgressHost(f.deps)).rejects.toThrow('refused');
    expect(f.deps.listen).not.toHaveBeenCalled();
    expect(f.deps.notifyReady).not.toHaveBeenCalled();
  },
);

it('closes control and restores denial when systemd does not accept readiness', async () => {
  const f = fixture();
  f.deps.notifyReady.mockRejectedValueOnce(new Error('notification failed'));
  await expect(serveProjectEgressHost(f.deps)).rejects.toThrow('notification failed');
  expect(f.server.listening).toBe(false);
  expect(f.events).toEqual(['deny', 'host', 'bindings', 'socket', 'stop-deny']);
});

it('answers the command whose failure ends the controller before closing its connection', async () => {
  // The silent failure: cutting the connection reported a named refusal as an
  // unreachable service with an unknown outcome.
  const f = fixture();
  let respond!: () => void;
  f.server.on('request', (_request, response) => {
    respond = () => response.writeHead(409).end('refused');
  });
  const service = await serveProjectEgressHost(f.deps);
  const address = f.server.address() as { port: number };
  const reply = fetch(`http://127.0.0.1:${address.port}/`);
  await vi.waitFor(() => expect(respond).toBeDefined());
  f.deps.deny.mockImplementationOnce(async () => respond());
  await service.stop();
  expect((await reply).status).toBe(409);
  expect(f.server.listening).toBe(false);
});

describe('supported host contract', () => {
  it.each([
    ['systemd 248', 'systemd'],
    ['systemd 249', 'bash'],
    ['', 'systemd'],
  ])('rejects unavailable lifecycle semantics: %s / %s', (version, init) => {
    expect(() => verifyProjectEgressServiceManager(version, init)).toThrow();
  });
  it('accepts the minimum service manager and rejects incomplete daemon facts', () => {
    verifyProjectEgressServiceManager('systemd 249 (249.1)\n+PAM', 'systemd\n');
    const host = {
      OSType: 'linux',
      ServerVersion: '29.9.2',
      LiveRestoreEnabled: false,
      SecurityOptions: ['name=seccomp'],
    };
    verifyProjectEgressDockerHost(host);
    verifyProjectEgressDockerHost({ ...host, ServerVersion: '29.8.0' });
    verifyProjectEgressDockerHost({ ...host, ServerVersion: '29.9.3' });
    verifyProjectEgressDockerHost({ ...host, ServerVersion: '29.10.0' });
    verifyProjectEgressDockerHost({ ...host, ServerVersion: '29.10.1' });
    verifyProjectEgressDockerHost({ ...host, ServerVersion: '29.10.2' });
    for (const bad of [
      { ...host, OSType: 'windows' },
      { ...host, ServerVersion: 'unverified' },
      { ...host, ServerVersion: '29.8.1' },
      { ...host, ServerVersion: '29.9.4' },
      { ...host, ServerVersion: '29.10.3' },
      { ...host, ServerVersion: '30.0.0' },
      { ...host, LiveRestoreEnabled: true },
      { ...host, SecurityOptions: ['name=rootless'] },
      { ...host, SecurityOptions: undefined },
    ])
      expect(() => verifyProjectEgressDockerHost(bad)).toThrow();
  });
});

it.each([true, false])(
  'drains once and exits with the appropriate status (fatal %s)',
  async (fatal) => {
    const drain = vi.fn(async () => {});
    const exit = vi.fn();
    const stop = hostShutdown(drain, exit);
    stop(fatal);
    stop(true);
    await Promise.resolve();
    expect(drain).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledExactlyOnceWith(fatal ? 1 : 0);
  },
);
it('bounds shutdown even if containment hangs', async () => {
  vi.useFakeTimers();
  try {
    const exit = vi.fn();
    hostShutdown(() => new Promise<void>(() => {}), exit)(true);
    await vi.advanceTimersByTimeAsync(8000);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  } finally {
    vi.useRealTimers();
  }
});
