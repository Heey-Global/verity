import { lookup } from 'node:dns/promises';
import type { DockerClient } from './docker.js';
import type { LocalNetworkGuard } from './local-network-guard.js';
import { projectNetworkName } from './sandbox-identity.js';

export interface MaintenanceNetwork {
  network: string;
  extraHosts: string[];
}

/**
 * The network of a Git helper beside a sleeping project. It reads configuration that code in
 * the sandbox can write, and Git runs programs named there, so it gets the project's own
 * guarded network and never Docker's default bridge, which no rule covers.
 *
 * gVisor cannot use Docker's resolver on such a network and no relay runs while the project
 * sleeps. These fetches go to GitHub only, so its addresses are resolved here instead.
 */
export function createMaintenanceNetwork(options: {
  docker: Pick<DockerClient, 'ensureNetwork'>;
  localNetwork: Pick<LocalNetworkGuard, 'refresh'> | undefined;
  resolve?: (host: string) => Promise<string[]>;
}): (projectId: string) => Promise<MaintenanceNetwork> {
  const resolve =
    options.resolve ??
    (async (host: string) =>
      (await lookup(host, { all: true, family: 4 })).map(({ address }) => address));
  return async (projectId) => {
    if (options.docker.ensureNetwork === undefined)
      throw new Error('Project network creation is unavailable');
    const network = projectNetworkName(projectId);
    await options.docker.ensureNetwork(network, {
      labels: { 'verity.project-id': projectId, 'verity.component': 'project-network' },
    });
    // The rules have to name this network before the helper starts on it.
    await options.localNetwork?.refresh();
    // Without an address the fetch fails and the worktree is kept, which is the safe outcome.
    const addresses = await resolve('github.com').catch(() => []);
    return { network, extraHosts: addresses.map((address) => `github.com:${address}`) };
  };
}
