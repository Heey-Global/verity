import type { FastifyInstance } from 'fastify';
import { registerHttpMcpConnectionRoutes } from './http-mcp-connections-route.js';
import { installNetworkShareFiles } from './network-share-file-routes.js';
import { installNetworkShares } from './network-share-routes.js';
import { SmbClient } from './network-share-smb.js';
import { registerProjectEgressRoutes } from './project-egress-routes.js';
import { createProjectEgressResume } from './project-egress-resume.js';
import {
  createProjectEgressAuditWriter,
  pollProjectEgressAudit,
  registerProjectEgressActivity,
} from './project-egress-audit.js';
import type { ServerContext } from './server-context.js';
import { veritySettingsStore } from './server-support.js';

export function installConnections(app: FastifyInstance, ctx: ServerContext): void {
  registerHttpMcpConnectionRoutes(app, ctx.deps.eventStore, {
    browserRequestOrigin: ctx.deps.browserRequestOrigin,
  });
  const projectEgress = ctx.deps.eventStore.projectEgress;
  if (ctx.deps.audit) {
    projectEgress.setAuditWriter(createProjectEgressAuditWriter(ctx.deps.audit.log));
    registerProjectEgressActivity(app, projectEgress, ctx.deps.audit.log);
    pollProjectEgressAudit(ctx.lifecycle, projectEgress, (err) =>
      app.log.warn({ err }, 'Could not record pending network audit events'),
    );
  }
  const localNetwork = ctx.deps.localNetwork;
  if (localNetwork) {
    app.addHook('onReady', (done) => {
      localNetwork.start();
      done();
    });
    app.addHook('onClose', () => localNetwork.close());
  }
  registerProjectEgressRoutes(
    app,
    projectEgress,
    async (id) => {
      const store = ctx.deps.eventStore;
      const [protection, sandboxProtection] = await Promise.all([
        Promise.resolve()
          .then(async () => {
            const settings = await veritySettingsStore(store).getVeritySettings();
            if (!(await ctx.deps.projectEgressAvailable?.())) return 'unavailable' as const;
            return settings?.projectEgressEnabled === true ? ('on' as const) : ('off' as const);
          })
          .catch(() => 'unavailable' as const),
        Promise.resolve()
          .then(async () => {
            const project = await store.getProject(id);
            return project
              ? ((await ctx.deps.projectSandboxProtection?.(project)) ?? 'unknown')
              : 'unknown';
          })
          .catch(() => 'unknown' as const),
      ]);
      return { protection, sandboxProtection };
    },
    createProjectEgressResume({ store: ctx.deps.eventStore, conductor: ctx.conductor }),
    localNetwork && {
      refresh: () => localNetwork.refresh(),
      problem: () => localNetwork.problem(),
      // Verity Control runs beside the Server, not on a project network, so no rule covers it.
      status: async (id) =>
        (await ctx.deps.eventStore.getProject(id))?.kind === 'control_plane'
          ? undefined
          : localNetwork.status(),
    },
    async (id, targets) => {
      const containerGeneration = await ctx.deps.projectEgressGeneration?.(id);
      return containerGeneration === undefined
        ? undefined
        : ctx.deps.projectEgressDestinations?.({ projectId: id, containerGeneration }, targets);
    },
  );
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
