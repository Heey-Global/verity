import type { FastifyInstance } from 'fastify';
import { createServerAuthority } from './server-authority.js';
import type { ServerContext } from './server-context.js';
import {
  registerManagedDevServerAgentRoute,
  registerManagedDevServerRoutes,
} from './managed-dev-server-routes.js';
import { registerProjectDnsRoute } from './project-dns-route.js';
import { registerLocalPreviewRoutes } from './local-preview-routes.js';
import { registerPreviewShareRoutes } from './preview-share-routes.js';
import { createMcpAppAuthorization } from './mcp-apps-authorization.js';
import { PreviewLifecycle } from './preview-lifecycle.js';
import { createPreviewReminder } from './preview-reminder.js';
import { registerPreviewRoutes } from './preview-routes.js';

const LIFECYCLE_INTERVAL_MS = 5_000;

/** Previews run, stop and come back by themselves (docs/PREVIEWS.md). */
function installSessionPreviews(
  app: FastifyInstance,
  ctx: ServerContext,
): PreviewLifecycle | undefined {
  const { deps, lifecycle } = ctx;
  const log = (message: string, detail?: Record<string, unknown>) =>
    app.log.info(detail ?? {}, message);
  const authorization = createMcpAppAuthorization(deps);
  registerPreviewRoutes(app, {
    eventStore: deps.eventStore,
    captureAccess: (request) => authorization.captureDocumentAccess(request),
  });
  const stopAnnouncing = deps.eventStore.sessionPreviews.onChange((sessionId) =>
    ctx.resources.invalidate(`/sessions/${encodeURIComponent(sessionId)}/previews`),
  );
  app.addHook('onClose', (_instance, done) => {
    stopAnnouncing();
    done();
  });
  const { managedDevServerManager: servers, localPreviewManager: local, listenerDiscovery } = deps;
  let running: PreviewLifecycle | undefined;
  if (servers && local) {
    const previews = new PreviewLifecycle({
      store: deps.eventStore,
      servers,
      mayRun: createServerAuthority(ctx).canExecuteAs,
      local,
      links: deps.previewShareManager,
      log,
    });
    lifecycle.every(
      LIFECYCLE_INTERVAL_MS,
      () =>
        void previews
          .tick()
          .catch((error: unknown) => app.log.warn({ err: error }, 'preview lifecycle failed')),
      { startWhenReady: true },
    );
    lifecycle.onClose(() => previews.close());
    running = previews;
  }
  if (listenerDiscovery && deps.mcpGateway) {
    const reminder = createPreviewReminder({
      store: deps.eventStore,
      listServers: (sessionId) => listenerDiscovery.listSessionDevServers(sessionId),
      dispatch: (sessionId, prompt, options) => {
        if (ctx.sessionsBeingReaped.has(sessionId)) throw new Error('session is being deleted');
        // Alone or not at all: steering into the user's next turn would mix the two.
        return ctx.conductor.dispatchTurn(sessionId, prompt, { requireStandalone: true }, options);
      },
      log,
    });
    lifecycle.every(
      LIFECYCLE_INTERVAL_MS,
      () =>
        void reminder
          .tick()
          .catch((error: unknown) => app.log.warn({ err: error }, 'preview reminder failed')),
      { startWhenReady: true },
    );
  }
  return running;
}

export function installPreviews(app: FastifyInstance, ctx: ServerContext): void {
  const { deps } = ctx;
  // Share writes announce themselves, so devices showing a project's shares
  // re-read them on a change instead of the server re-reading them every 15 s.
  const stopAnnouncing = deps.previewShareManager?.changes.onChange((projectId) =>
    ctx.resources.invalidate(`/projects/${encodeURIComponent(projectId)}/public-shares`),
  );
  if (stopAnnouncing)
    app.addHook('onClose', (_instance, done) => {
      stopAnnouncing();
      done();
    });
  const previews = installSessionPreviews(app, ctx);
  const startGroup = previews?.startGroup.bind(previews);
  registerManagedDevServerRoutes(app, {
    manager: deps.managedDevServerManager,
    startGroup,
  });
  registerProjectDnsRoute(app, { resolveDirect: deps.projectEgressResolve });
  registerManagedDevServerAgentRoute(app, {
    manager: deps.managedDevServerManager,
    startGroup,
    capabilities: deps.ghTokenCapabilities,
    eventStore: deps.eventStore,
  });
  registerLocalPreviewRoutes(app, {
    eventStore: deps.eventStore,
    ...(deps.localPreviewManager ? { manager: deps.localPreviewManager } : {}),
    ...(deps.previewSharingCapability ? { publicSharing: deps.previewSharingCapability } : {}),
  });
  registerPreviewShareRoutes(app, {
    eventStore: deps.eventStore,
    ...(deps.listenerDiscovery ? { listenerDiscovery: deps.listenerDiscovery } : {}),
    ...(deps.localPreviewManager ? { localManager: deps.localPreviewManager } : {}),
    ...(deps.previewShareManager ? { manager: deps.previewShareManager } : {}),
  });
}
