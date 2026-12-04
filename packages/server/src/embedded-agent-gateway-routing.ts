import type { EmbeddedServerConfig } from './embedded-types.js';
import type { createEmbeddedAgentGateway } from './embedded-agent-gateway.js';
import type { EventStore } from '@verity/store';
import { DockerError, type DockerClient } from './docker.js';
import type { ProjectRelayControl } from './provisioner.js';
import { originalSandbox, type ProjectRelaySandboxRef } from './project-relay-lifecycle.js';
import { projectedAgentGatewayFingerprint } from './agent-gateway-projection.js';
import { claudeEgressRelayHealthy } from './claude-egress-agent-env.js';
import { CONTAINER_GENERATION_LABEL } from './project-relay-migration.js';
import type { ClaudeEgressPeerBinding } from './claude-egress-mtls.js';
import { CONTROL_PLANE_RUNNER_PROJECT_ID } from './embedded-support.js';
import { recordedDefaultSandboxUser } from './project-sandbox.js';
import { sandboxIdentity } from './sandbox-identity.js';

type GatewayState = ReturnType<typeof createEmbeddedAgentGateway>['state'];

export type RouteInspectionFailureHandler = (
  error: unknown,
  binding: ClaudeEgressPeerBinding,
) => void;

function matchesSandboxBinding(
  binding: ClaudeEgressPeerBinding,
  sandbox: ProjectRelaySandboxRef,
  fingerprint: string | undefined,
): boolean {
  // A binding naming a person vouches only for that person's sandbox.
  return (
    binding.projectId === sandbox.projectId &&
    binding.fingerprint256 === fingerprint &&
    (sandbox.userId === undefined ||
      binding.userId === undefined ||
      binding.userId === sandbox.userId)
  );
}

export function createEmbeddedAgentGatewayReadiness({
  secretRoot,
  state: agentGatewayState,
  refreshRoutes,
}: {
  secretRoot: string | undefined;
  state: Pick<GatewayState, 'bindings' | 'bindingProjection'>;
  refreshRoutes?: (onIncomplete: RouteInspectionFailureHandler) => Promise<void>;
}) {
  const projectRelayControlRef: { current: Pick<ProjectRelayControl, 'isHealthy'> | undefined } = {
    current: undefined,
  };
  // Every check below names one sandbox, never a project: a member's own sandbox
  // has its own relay and its own gateway certificate, and a lookup by project id
  // alone would answer for the project's original sandbox instead (ADR 0023 §4).
  const healthyRelayGeneration = async (
    sandbox: ProjectRelaySandboxRef,
    inspected: Awaited<ReturnType<DockerClient['inspectContainer']>>,
  ): Promise<boolean> =>
    claudeEgressRelayHealthy(
      inspected,
      CONTAINER_GENERATION_LABEL,
      async (containerGeneration) =>
        (await projectRelayControlRef.current?.isHealthy?.({
          sandbox,
          containerGeneration,
        })) === true,
    );
  const hasProjectedAgentGatewayBinding = (
    sandbox: ProjectRelaySandboxRef,
    inspected: Awaited<ReturnType<DockerClient['inspectContainer']>>,
  ): boolean => {
    // A woken Sandbox holds a certificate re-issued after its creation-time label
    // was written; the provisioner vouches for that one per container generation.
    const fingerprint = projectedAgentGatewayFingerprint(secretRoot, sandbox.projectId, inspected);
    return agentGatewayState.bindings.some((binding) =>
      matchesSandboxBinding(binding, sandbox, fingerprint),
    );
  };
  let routeRefresh: Promise<readonly Parameters<RouteInspectionFailureHandler>[]> | undefined;
  const refreshMissingRoutes = () => {
    routeRefresh ??= (async () => {
      const failures: Parameters<RouteInspectionFailureHandler>[] = [];
      await refreshRoutes?.((...failure) => {
        failures.push(failure);
      });
      return failures;
    })().finally(() => {
      routeRefresh = undefined;
    });
    return routeRefresh;
  };
  const agentGatewayReady = async (
    sandbox: ProjectRelaySandboxRef,
    inspected: Awaited<ReturnType<DockerClient['inspectContainer']>>,
    retryMissingRoute = false,
  ): Promise<boolean> => {
    let previousProjectionFailed = false;
    try {
      await agentGatewayState.bindingProjection;
    } catch (error) {
      if (!retryMissingRoute || refreshRoutes === undefined) {
        throw new Error('Agent Gateway binding projection failed', { cause: error });
      }
      previousProjectionFailed = true;
    }
    if (!(await healthyRelayGeneration(sandbox, inspected))) return false;
    if (!previousProjectionFailed && hasProjectedAgentGatewayBinding(sandbox, inspected))
      return true;
    if (!retryMissingRoute || refreshRoutes === undefined) return false;
    const fingerprint = projectedAgentGatewayFingerprint(secretRoot, sandbox.projectId, inspected);
    if (fingerprint === undefined) return false;
    // A restart can leave Docker running even if rebuilding the gateway snapshot
    // failed. Retry the projection once before considering a sandbox rebuild.
    const failures = await refreshMissingRoutes();
    const inspectionFailure = failures.find(([, binding]) =>
      matchesSandboxBinding(binding, sandbox, fingerprint),
    )?.[0];
    const ready = await agentGatewayReady(sandbox, inspected);
    if (!ready && inspectionFailure !== undefined) {
      throw new Error('Agent Gateway route inspection did not complete', {
        cause: inspectionFailure,
      });
    }
    return ready;
  };

  return { projectRelayControlRef, healthyRelayGeneration, agentGatewayReady };
}

export function createEmbeddedAgentGatewayRouting({
  config,
  agentGatewayUrl,
  getDocker,
  eventStore,
  state: agentGatewayState,
  healthyRelayGeneration,
}: {
  config: Pick<EmbeddedServerConfig, 'controlPlaneRunner'>;
  agentGatewayUrl: URL | undefined;
  getDocker: () => Pick<DockerClient, 'inspectContainer'> | undefined;
  eventStore: Pick<EventStore, 'getProject' | 'projectSandboxes'>;
  state: Pick<GatewayState, 'bindings'>;
  healthyRelayGeneration: ReturnType<
    typeof createEmbeddedAgentGatewayReadiness
  >['healthyRelayGeneration'];
}) {
  const hasCachedBinding = (binding: ClaudeEgressPeerBinding): boolean =>
    agentGatewayState.bindings.some(
      (cached) =>
        cached.projectId === binding.projectId &&
        cached.userId === binding.userId &&
        cached.fingerprint256 === binding.fingerprint256,
    );
  const routedAgentGatewayBindings = async (
    bindings: readonly ClaudeEgressPeerBinding[],
    onIncomplete?: RouteInspectionFailureHandler,
  ): Promise<readonly ClaudeEgressPeerBinding[]> => {
    const docker = getDocker();
    if (docker === undefined || agentGatewayUrl === undefined) return [];
    const routed: ClaudeEgressPeerBinding[] = [];
    for (const binding of bindings) {
      // The dedicated control-plane runner is a fixed Compose peer on the private
      // control network, not a project container with a generation relay. Its
      // certificate is projected through a private named volume below, so Docker
      // relay inspection is neither applicable nor a substitute trust check.
      if (
        binding.projectId === CONTROL_PLANE_RUNNER_PROJECT_ID &&
        config.controlPlaneRunner === true
      ) {
        routed.push(binding);
        continue;
      }
      let project: Awaited<ReturnType<EventStore['getProject']>>;
      try {
        project = await eventStore.getProject(binding.projectId);
      } catch (error) {
        if (onIncomplete === undefined) {
          throw new Error('Could not look up project for Agent Gateway routing', { cause: error });
        }
        if (hasCachedBinding(binding)) routed.push(binding);
        onIncomplete(error, binding);
        continue;
      }
      if (project === undefined || project.kind === 'control_plane') continue;
      let containerName: string;
      let sandbox: ProjectRelaySandboxRef;
      try {
        // Each person's binding is checked against that person's container and relay.
        const defaultUser = await recordedDefaultSandboxUser(eventStore, project.id);
        sandbox =
          binding.userId === undefined || binding.userId === defaultUser
            ? originalSandbox(project.id)
            : { projectId: project.id, userId: binding.userId, projectDefault: false };
        containerName =
          sandbox.userId === undefined
            ? project.containerName
            : sandboxIdentity(project, sandbox).containerName;
      } catch (error) {
        if (onIncomplete !== undefined && hasCachedBinding(binding)) routed.push(binding);
        onIncomplete?.(error, binding);
        continue;
      }
      try {
        const inspected = await docker.inspectContainer(containerName);
        if (await healthyRelayGeneration(sandbox, inspected)) {
          routed.push(binding);
        }
      } catch (error) {
        // A transient Docker failure must not permanently deauthorize an already
        // verified certificate. Preserve only the exact cached binding; a new or
        // rotated certificate still fails closed until its container is inspected.
        // Definitive absence and unknown errors are also fail-closed.
        const transient =
          error instanceof DockerError &&
          (error.kind === 'network' || (error.kind === 'other' && (error.status ?? 0) >= 500));
        if (transient && hasCachedBinding(binding)) routed.push(binding);
        if (!(error instanceof DockerError && error.kind === 'container_not_found')) {
          onIncomplete?.(error, binding);
        }
      }
    }
    return routed;
  };
  return routedAgentGatewayBindings;
}
