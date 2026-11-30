import type { FastifyInstance } from 'fastify';
import { registerHttpMcpConnectionRoutes } from './http-mcp-connections-route.js';
import { installNetworkShareFiles } from './network-share-file-routes.js';
import { installNetworkShares } from './network-share-routes.js';
import { SmbClient } from './network-share-smb.js';
import { registerProjectEgressRoutes } from './project-egress-routes.js';
import type { ServerContext } from './server-context.js';

export function installConnections(app: FastifyInstance, ctx: ServerContext): void {
  registerHttpMcpConnectionRoutes(app, ctx.deps.eventStore, {
    browserRequestOrigin: ctx.deps.browserRequestOrigin,
  });
  registerProjectEgressRoutes(app, ctx.deps.eventStore.projectEgress);
  const networkShares = {
    store: ctx.deps.eventStore,
    client: ctx.deps.networkShareClient ?? new SmbClient(),
    isSealed: () => ctx.deps.secretCipher?.isSealed() === true,
  };
  installNetworkShares(app, networkShares);
  installNetworkShareFiles(app, {
    ...networkShares,
    accountsEnabled: () => ctx.deps.authRegistry?.isEnabled() === true,
  });
}
