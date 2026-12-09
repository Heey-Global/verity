import type { createEmbeddedAgentGateway } from './embedded-agent-gateway.js';
import type {
  ClaudeEgressIdentityService,
  ClaudeEgressIdentityOptions,
} from './claude-egress-identity.js';
import type {
  createEmbeddedAgentGatewayRouting,
  RouteInspectionFailureHandler,
} from './embedded-agent-gateway-routing.js';

type ProjectionContext = Pick<
  ReturnType<typeof createEmbeddedAgentGateway>,
  'state' | 'agentGatewayConfiguration' | 'agentGatewaySynchronizer' | 'syncAgentGateway'
> & {
  routedAgentGatewayBindings: ReturnType<typeof createEmbeddedAgentGatewayRouting>;
};

export function createEmbeddedAgentGatewayBindingCallbacks({
  state: agentGatewayState,
  agentGatewayConfiguration,
  agentGatewaySynchronizer,
  syncAgentGateway,
  routedAgentGatewayBindings,
}: ProjectionContext): Pick<
  ClaudeEgressIdentityOptions,
  'onBindingsChanged' | 'onGatewayLeafChanged'
> {
  return {
    async onBindingsChanged(bindings): Promise<void> {
      agentGatewayState.bindingGeneration += 1;
      const bindingGeneration = agentGatewayState.bindingGeneration;
      const routingSnapshotGeneration = agentGatewayState.routingSnapshotGeneration;
      const currentFingerprints = new Set(
        bindings.map((binding) => `${binding.projectId}\0${binding.fingerprint256}`),
      );
      // Denials are synchronous and never depend on Docker: remove revoked
      // fingerprints from the projected cache before inspecting containers
      // to decide whether newly issued bindings may be authorized.
      agentGatewayState.bindings = agentGatewayState.bindings.filter((binding) =>
        currentFingerprints.has(`${binding.projectId}\0${binding.fingerprint256}`),
      );
      const denialConfiguration = agentGatewayConfiguration();
      if (denialConfiguration !== undefined && agentGatewaySynchronizer !== undefined) {
        await agentGatewaySynchronizer.updateAndWait(denialConfiguration);
      }
      const superseded = (): boolean =>
        bindingGeneration !== agentGatewayState.bindingGeneration ||
        routingSnapshotGeneration !== agentGatewayState.routingSnapshotGeneration;
      if (superseded()) return;
      const projection = (async (): Promise<void> => {
        while (!superseded()) {
          const routingGeneration = agentGatewayState.routingGeneration;
          try {
            const routedBindings = await routedAgentGatewayBindings(bindings);
            if (superseded()) return;
            // A relay may have restarted while this inspection still saw it down.
            if (routingGeneration !== agentGatewayState.routingGeneration) continue;
            agentGatewayState.bindings = routedBindings;
            syncAgentGateway();
            return;
          } catch (error) {
            if (superseded()) return;
            if (error instanceof Error) throw error;
            throw new Error('Agent Gateway binding scan failed', { cause: error });
          }
        }
      })();
      agentGatewayState.bindingProjection = projection;
      await projection;
    },
    onGatewayLeafChanged(material, placeholderCa): void {
      agentGatewayState.tls = material;
      agentGatewayState.placeholderCa = placeholderCa;
      syncAgentGateway();
    },
  };
}

export function createEmbeddedAgentGatewayIdentityProjection({
  state: agentGatewayState,
  agentGatewayConfiguration,
  agentGatewaySynchronizer,
  syncAgentGateway,
  routedAgentGatewayBindings,
  claudeEgressIdentity,
  refreshAgentGatewayCredential,
  onRouteRefreshError,
}: ProjectionContext & {
  claudeEgressIdentity: Pick<ClaudeEgressIdentityService, 'gatewayMaterial'> | undefined;
  refreshAgentGatewayCredential: () => Promise<void>;
  onRouteRefreshError: (error: unknown) => void;
}) {
  const projectAgentGatewayIdentity = async (
    confirm = false,
    onIncomplete?: RouteInspectionFailureHandler,
  ): Promise<void> => {
    if (claudeEgressIdentity === undefined) return;
    agentGatewayState.routingGeneration += 1;
    // A sealed boot cannot read the Claude credential, so it stays `undefined`
    // and the projection below sends nothing at all — the synchronizer has no
    // snapshot, and its reconciler is a no-op until the 60s credential timer.
    // That hole is wide enough for a self-update to replace the gateway with an
    // empty container and give up waiting for a health it cannot reach yet, so
    // resolve the credential here, before the generation-guarded loop. Once it
    // is resolved this is skipped, which keeps the per-container-start path free.
    if (agentGatewayState.accessToken === undefined) await refreshAgentGatewayCredential();
    for (;;) {
      const bindingGeneration = agentGatewayState.bindingGeneration;
      const routingGeneration = agentGatewayState.routingGeneration;
      const routingSnapshotGeneration = agentGatewayState.routingSnapshotGeneration;
      const material = await claudeEgressIdentity.gatewayMaterial();
      const failures: Parameters<RouteInspectionFailureHandler>[] = [];
      const routedBindings = await routedAgentGatewayBindings(
        material.peerBindings,
        onIncomplete === undefined ? undefined : (...failure) => failures.push(failure),
      );
      // Issuance/revocation callbacks advance the generation before doing their
      // own asynchronous Docker inspection. Never let an older snapshot overtake
      // one of those mutations and re-authorize a revoked certificate.
      if (
        bindingGeneration !== agentGatewayState.bindingGeneration ||
        routingGeneration !== agentGatewayState.routingGeneration ||
        routingSnapshotGeneration !== agentGatewayState.routingSnapshotGeneration
      )
        continue;
      // Earlier callbacks may still carry certificate rows read before a revocation
      // committed. The newly read material supersedes their input as well as their routes.
      agentGatewayState.routingSnapshotGeneration += 1;
      agentGatewayState.tls = material.tls;
      agentGatewayState.placeholderCa = material.placeholderCa;
      agentGatewayState.bindings = routedBindings;
      // This snapshot supersedes a failed binding scan of the same certificate
      // generation. Keep the error visible to its caller, while allowing turns
      // to read the completed replacement projection.
      agentGatewayState.bindingProjection = Promise.resolve();
      // A sealed store must not revoke recovery spill. Once another provider's
      // settings are readable, its updates may proceed with Claude in recovery
      // mode even while Claude's token resolution remains unavailable.
      if (
        agentGatewayState.accessToken !== undefined ||
        agentGatewayState.codexAuthJson !== undefined ||
        agentGatewayState.openCode !== undefined
      ) {
        const configuration = agentGatewayConfiguration();
        if (configuration !== undefined && agentGatewaySynchronizer !== undefined && confirm) {
          await agentGatewaySynchronizer.updateAndWait(configuration);
        } else {
          syncAgentGateway();
        }
      }
      if (onIncomplete !== undefined) {
        for (const failure of failures) onIncomplete(...failure);
      }
      return;
    }
  };
  const restartRoutes = createRelayRestartRouteProjection(
    (onIncomplete) => projectAgentGatewayIdentity(false, onIncomplete),
    onRouteRefreshError,
  );
  return {
    projectAgentGatewayIdentity,
    restartRoutes,
    refreshRoutesForTurn: (onIncomplete: RouteInspectionFailureHandler) =>
      projectAgentGatewayIdentity(false, (error, binding) => {
        restartRoutes.scheduleRetry(error);
        onIncomplete(error, binding);
      }),
  };
}

/** Retry building a snapshot independently of the relay health probe. Once queued,
 * the gateway synchronizer owns delivery and retries control-socket failures. */
export function createRelayRestartRouteProjection(
  projectRoutes: (onIncomplete: RouteInspectionFailureHandler) => Promise<void>,
  onError: (error: unknown) => void,
) {
  let retry: ReturnType<typeof setTimeout> | undefined;
  let projection: Promise<void> | undefined;
  let requested = false;
  let closed = false;
  const scheduleRetry = (error: unknown): void => {
    if (closed || retry !== undefined) return;
    onError(error);
    retry = setTimeout(() => {
      retry = undefined;
      void refresh();
    }, 5_000);
    retry.unref();
  };
  const refresh = (): Promise<void> => {
    if (closed) return Promise.resolve();
    requested = true;
    projection ??= (async () => {
      while (!closed && requested) {
        requested = false;
        try {
          await projectRoutes(scheduleRetry);
        } catch (error) {
          scheduleRetry(error);
        }
      }
    })().finally(() => {
      projection = undefined;
      if (!closed && requested) void refresh();
    });
    return projection;
  };
  return {
    refresh,
    scheduleRetry,
    close(): void {
      closed = true;
      if (retry !== undefined) clearTimeout(retry);
    },
  };
}
