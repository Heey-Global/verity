import { expect, it, vi } from 'vitest';
import { sandboxBridges } from './local-network-guard.js';
import { createMaintenanceNetwork } from './maintenance-network.js';

// The guard finds networks by these labels. A helper on any other network would run
// project-controlled Git configuration with the local network open, and nothing would fail.
it('puts the Git helper on a network the guard covers, after its rules are in place', async () => {
  const order: string[] = [];
  const ensureNetwork = vi.fn<
    (name: string, options?: { labels?: Record<string, string> }) => Promise<void>
  >((name) => {
    order.push(name);
    return Promise.resolve();
  });
  const attachment = await createMaintenanceNetwork({
    docker: { ensureNetwork },
    localNetwork: { refresh: () => Promise.resolve(void order.push('rules')) },
    resolve: () => Promise.resolve(['140.82.121.3']),
  })('p1');
  expect(order).toEqual([attachment.network, 'rules']);
  expect(attachment.extraHosts).toEqual(['github.com:140.82.121.3']);
  const labels = ensureNetwork.mock.calls[0]![1]!.labels!;
  expect(
    sandboxBridges([
      {
        Id: 'a'.repeat(64),
        Name: attachment.network,
        Driver: 'bridge',
        Labels: labels,
        Options: {},
        Containers: {},
      },
    ]).size,
  ).toBe(1);
});

it('still attaches the helper when GitHub cannot be resolved', async () => {
  const attachment = await createMaintenanceNetwork({
    docker: { ensureNetwork: () => Promise.resolve() },
    localNetwork: undefined,
    resolve: () => Promise.reject(new Error('no resolver')),
  })('p1');
  expect(attachment.extraHosts).toEqual([]);
});
