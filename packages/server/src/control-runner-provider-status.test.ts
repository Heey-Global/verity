import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAgentGatewayControlServer } from '@verity/vault';
import { expect, it } from 'vitest';
import { controlProviderAccountsAvailable } from './control-runner-provider-status.js';

it('requires a ready supervisor that supports Control provider grants', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ctl-'));
  const directory = join(root, 'runners', 'verity-control');
  const config = {
    runnerSupervisor: true,
    dataVolumeRoot: root,
    agentGatewayControlSocket: join(root, 'gateway.sock'),
  };
  let supportsGrants = false;
  let gatewaySupportsGrants = false;
  let gateway: Awaited<ReturnType<typeof startAgentGatewayControlServer>> | undefined;
  const server = createServer((socket) => {
    socket.once('data', () =>
      socket.end(`${JSON.stringify({ ok: true, controlProviderAccounts: supportsGrants })}\n`),
    );
  });
  try {
    expect(await controlProviderAccountsAvailable(config)).toBe(false);
    await mkdir(directory, { recursive: true });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(join(directory, 'supervisor.sock'), resolve);
    });
    expect(await controlProviderAccountsAvailable(config)).toBe(false);
    supportsGrants = true;
    gateway = await startAgentGatewayControlServer({
      socketPath: config.agentGatewayControlSocket,
      configure: () => undefined,
      status: () => ({
        ready: true,
        configured: true,
        claudePeerCount: 1,
        controlProviderAccounts: gatewaySupportsGrants,
      }),
    });
    expect(await controlProviderAccountsAvailable(config)).toBe(false);
    gatewaySupportsGrants = true;
    expect(await controlProviderAccountsAvailable(config)).toBe(true);
    expect(await controlProviderAccountsAvailable({ ...config, runnerSupervisor: false })).toBe(
      false,
    );
  } finally {
    await gateway?.close();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
