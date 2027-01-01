import {
  awaitProjectEgressReady,
  ProjectEgressHealthError,
  projectEgressFailure,
  type ProjectEgressHealth,
} from './project-egress-health.js';
import type { DockerClient } from './docker.js';
import type { SandboxGenerationRef } from './internal-listener.js';
import type { EgressTarget } from '@verity/store';
import {
  DIRECT_STATUS_TARGETS,
  type ProjectEgressHostRequest,
  type ProjectEgressHostResponse,
  type ProjectEgressNetworkBinding,
} from './project-egress-host.js';

export type ProjectDestinationState = Extract<
  ProjectEgressHostResponse,
  { state: 'direct-status' }
>['targets'][number];
/** Pauses after refused renewals. The first ones are short, because a rule change during
 * a renewal refuses it; a lasting cause is then retried without flooding the host. */
const REFUSED_RENEWAL_MS = [250, 1000, 5000, 15_000] as const;
/** The relay gives up on a name after two seconds. */
const PENDING_NAME_ATTEMPTS = 6;
const PENDING_NAME_MS = 250;

interface TransportWatch {
  identity: SandboxGenerationRef;
  ready: boolean;
  relayOnly: boolean;
  containerId?: string;
  timer?: ReturnType<typeof setTimeout>;
}

/** Experimental, fixed relay-transport integration. Not installed by production configuration.
 * Every selected generation must be registered with the authoritative host; no
 * labels, missing host state or transport errors permit a legacy network fallback.
 */
export class ProjectEgressLifecycle {
  private readonly renewals = new Map<string, TransportWatch>();
  private closed = false;
  private stopRenewal(identity: SandboxGenerationRef): void {
    const pending = this.renewals.get(identity.projectId);
    if (!pending || pending.identity.containerGeneration !== identity.containerGeneration) return;
    clearTimeout(pending.timer);
    this.renewals.delete(identity.projectId);
  }
  private async renew(
    identity: SandboxGenerationRef,
    address: string,
    relayContainer?: string,
  ): Promise<void> {
    this.stopRenewal(identity);
    if (this.closed) throw new Error('Project egress lifecycle is closed');
    const state: TransportWatch = {
      identity: { ...identity },
      ready: relayContainer !== undefined,
      relayOnly: relayContainer !== undefined,
      ...(relayContainer ? { containerId: relayContainer } : {}),
    };
    this.renewals.set(identity.projectId, state);
    const active = () => this.renewals.get(identity.projectId) === state && !this.closed;
    const schedule = (action: () => Promise<void>, delay: number) => {
      if (!active()) return;
      state.timer = setTimeout(() => {
        void action().catch(() => undefined);
      }, delay);
      state.timer.unref();
    };
    const inspect = async () => {
      if (!state.containerId) return false;
      const result = await this.command({
        operation: 'inspect-start',
        ...this.reference(identity),
        containerId: state.containerId,
        includePorts: true,
      });
      return (
        result.state === 'connected' &&
        result.generation === identity.containerGeneration &&
        result.relayAddress === address &&
        result.directAuthority === !state.relayOnly
      );
    };
    // Relay-only installations have no direct lease or inventory authority.
    // Periodically check their existing admission without refreshing grants.
    const checkRelay = async () => {
      if (!active()) return;
      try {
        if (await inspect()) {
          state.ready = true;
          return schedule(checkRelay, 10000);
        }
      } catch (error) {
        if (!active()) return;
        // An unanswered read cannot establish that the controller restarted.
        // Wait for a definitive inspection before attempting a restored connect.
        state.ready = false;
        if (
          hostInterrupted(error) ||
          (error instanceof ProjectEgressHealthError && error.outcomeUnknown)
        )
          return schedule(checkRelay, 5000);
        return this.stopRenewal(identity);
      }
      state.ready = false;
      await recover();
    };
    // A restart drops all transports. Only the host can distinguish a restored
    // binding from a deliberate prepare or revocation of this same generation.
    let uncertain = false;
    const recover = async (): Promise<void> => {
      if (!active()) return;
      if (!state.relayOnly && !(await this.available())) return schedule(recover, 5000);
      if (!active()) return;
      try {
        const binding = await this.current(identity.projectId);
        if (!active()) return;
        if (binding?.generation !== identity.containerGeneration) return this.stopRenewal(identity);
        // A successful connect consumes restoredOnly even when the response
        // is lost. Inspect the exact admitted pair before another attempt.
        const observed = uncertain && (await inspect());
        if (!active()) return;
        if (!observed) {
          uncertain = true;
          const reply = await this.command({
            operation: 'connect',
            ...this.reference(identity),
            restoredOnly: true,
          });
          if (!active()) return;
          if (
            reply.state !== 'connected' ||
            reply.generation !== identity.containerGeneration ||
            reply.relayAddress !== address ||
            (reply.directAuthority === true) === state.relayOnly
          ) {
            await this.prepare(identity);
            return;
          }
        }
        uncertain = false;
        if (state.relayOnly) {
          state.ready = true;
          return schedule(checkRelay, 10000);
        }
        await tick('recovery');
      } catch (error) {
        if (!active()) return;
        if (
          uncertain &&
          error instanceof ProjectEgressHealthError &&
          error.outcomeUnknown &&
          error.reason === 'protocol_mismatch'
        )
          return schedule(recover, 5000);
        if (
          hostInterrupted(error) &&
          !(
            error instanceof ProjectEgressHealthError &&
            error.hostReason === 'direct_enforcement_not_ready'
          )
        )
          return schedule(recover, 5000);
        this.stopRenewal(identity);
      }
    };
    let refusals = 0;
    const tick = async (phase: 'startup' | 'recovery' | 'renewal' = 'renewal') => {
      if (!active()) return;
      const started = performance.now();
      try {
        if (phase !== 'renewal') await this.initialRefresh(identity, active);
        else await this.refreshDirect(identity);
        state.ready = true;
        if (refusals) console.info('verity: direct network access is renewed again');
        refusals = 0;
      } catch (error) {
        if (active()) {
          state.ready = false;
          const failure: unknown = await this.command({
            operation: 'revoke-direct',
            ...this.reference(identity),
          }).catch((cause: unknown) => cause);
          if (active()) {
            if (phase !== 'startup' && (hostInterrupted(error) || hostInterrupted(failure)))
              return schedule(recover, 2000);
            // The host closed direct access and kept the relay. Stopping here would leave
            // every approved destination refused until the sandbox restarts, so ask again:
            // each attempt reads the current rules and admits nothing on its own.
            if (phase !== 'startup' && containedRefusal(error) && !(failure instanceof Error)) {
              if (!refusals)
                console.warn('verity: direct network access was not renewed; retrying', {
                  projectId: identity.projectId,
                  reason: error.hostReason,
                  correlationId: error.correlationId,
                });
              const pause =
                REFUSED_RENEWAL_MS[Math.min(refusals++, REFUSED_RENEWAL_MS.length - 1)]!;
              return schedule(tick, pause);
            }
            this.stopRenewal(identity);
          }
        }
        throw error;
      }
      schedule(tick, Math.max(0, 250 - (performance.now() - started)));
    };
    if (state.relayOnly) return schedule(checkRelay, 10000);
    await tick('startup');
  }
  private async initialRefresh(
    identity: SandboxGenerationRef,
    active: () => boolean,
  ): Promise<void> {
    // Limit extra startup time, including the serialized binding read and
    // refresh itself. Normal lease renewals must still fail closed immediately.
    let deadline: number | undefined;
    for (const delay of [100, 300, 0]) {
      try {
        await this.refreshDirect(identity, deadline);
        if (!active()) throw new Error('Direct admission superseded');
        return;
      } catch (error) {
        if (!delay || !active() || !containedRefusal(error)) throw error;
        deadline ??= performance.now() + 5000;
        if (performance.now() + delay >= deadline) throw error;
        await new Promise<void>((resolve) => setTimeout(resolve, delay));
        if (!active() || performance.now() >= deadline) throw error;
        const binding = await this.current(identity.projectId, deadline);
        if (
          !active() ||
          binding?.generation !== identity.containerGeneration ||
          performance.now() >= deadline
        )
          throw error;
      }
    }
  }
  /** Authenticated read-only readiness; never registers a project or renews authority. */
  async available(): Promise<boolean> {
    return (await this.health()).available;
  }
  async health(): Promise<ProjectEgressHealth> {
    if (this.closed) return { available: false, reason: 'host_not_ready' };
    try {
      const response = await this.command({ operation: 'health' });
      if (response.state !== 'health') return { available: false, reason: 'protocol_mismatch' };
      return response.packetEnforcement
        ? { available: true, reason: 'ready' }
        : { available: false, reason: 'packet_enforcement_unavailable' };
    } catch (error) {
      return projectEgressFailure(error);
    }
  }
  /** Call before stopping, retiring or replacing anything the host must then restart. */
  awaitReady(): Promise<void> {
    return awaitProjectEgressReady(() => this.health());
  }
  async requiresFreshWakeGeneration(projectId: string): Promise<boolean> {
    const reply = await this.command({ operation: 'current', projectId });
    if (
      reply.state !== 'current' ||
      reply.projectId !== projectId ||
      (reply.binding !== null && reply.binding.projectId !== projectId)
    )
      throw new Error('Mismatched host binding');
    return reply.packetEnforcement === true;
  }
  async close(): Promise<void> {
    this.closed = true;
    const watches = [...this.renewals.values()];
    const identities = watches.map((item) => item.identity);
    for (const identity of identities) this.stopRenewal(identity);
    const errors: unknown[] = [];
    for (const { identity, relayOnly } of watches) {
      if (relayOnly) continue;
      try {
        await this.revokeDirect(identity);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Direct admission shutdown failed');
  }
  constructor(
    private readonly command: (
      input: ProjectEgressHostRequest,
      deadline?: number,
    ) => Promise<ProjectEgressHostResponse>,
    // Kept for callers shared with unfenced provisioning; protected creation is host-owned.
    _docker: Pick<DockerClient, 'createEgressNetwork'>,
    private readonly renewDirect = true,
    private readonly onRetired?: (identity: SandboxGenerationRef) => Promise<void>,
  ) {}
  async current(
    projectId: string,
    deadline?: number,
  ): Promise<ProjectEgressNetworkBinding | undefined> {
    const result = await this.command({ operation: 'current', projectId }, deadline);
    if (
      result.state !== 'current' ||
      result.projectId !== projectId ||
      (result.binding !== null && result.binding.projectId !== projectId)
    )
      throw new Error('Mismatched host binding');
    return result.binding ?? undefined;
  }
  async create(identity: SandboxGenerationRef): Promise<ProjectEgressNetworkBinding> {
    const prior = await this.current(identity.projectId);
    if (prior !== undefined) throw new Error('Retire the current generation before replacement');
    // Creation belongs to the host so its durable intent precedes the Docker mutation.
    const result = await this.command({
      operation: 'allocate-network',
      projectId: identity.projectId,
      generation: identity.containerGeneration,
    });
    if (
      result.state !== 'network-allocated' ||
      result.binding.projectId !== identity.projectId ||
      result.binding.generation !== identity.containerGeneration
    )
      throw new Error('Mismatched allocated network');
    return result.binding;
  }

  async binding(identity: SandboxGenerationRef): Promise<ProjectEgressNetworkBinding> {
    const binding = await this.current(identity.projectId);
    if (binding?.generation !== identity.containerGeneration)
      throw new Error('Unknown or stale host generation');
    return binding;
  }
  async prepare(identity: SandboxGenerationRef): Promise<ProjectEgressNetworkBinding> {
    this.stopRenewal(identity);
    const binding = await this.binding(identity);
    await this.acknowledge(
      { operation: 'prepare', ...this.reference(identity) },
      'denied',
      identity.containerGeneration,
    );
    return binding;
  }
  async start(
    identity: SandboxGenerationRef,
    role: 'sandbox' | 'relay',
    containerId: string,
  ): Promise<void> {
    if (this.closed) throw new Error('Project egress lifecycle is closed');
    this.stopRenewal(identity);
    const result = await this.command({
      operation: 'start',
      ...this.reference(identity),
      role,
      containerId,
    });
    if (
      (result.state !== 'started-denied' && result.state !== 'started-connected') ||
      result.generation !== identity.containerGeneration
    )
      throw new Error('Mismatched host acknowledgement');
    if (result.state === 'started-connected' && result.directAuthority === true && this.renewDirect)
      await this.renew(identity, result.relayAddress);
  }
  async connect(identity: SandboxGenerationRef): Promise<string> {
    if (this.closed) throw new Error('Project egress lifecycle is closed');
    const result = await this.command({ operation: 'connect', ...this.reference(identity) });
    if (result.state !== 'connected' || result.generation !== identity.containerGeneration)
      throw new Error('Transport readiness was not acknowledged');
    if (result.directAuthority === true && this.renewDirect)
      await this.renew(identity, result.relayAddress);
    return result.relayAddress;
  }
  async startSandbox(identity: SandboxGenerationRef, containerId: string): Promise<string> {
    try {
      await this.start(identity, 'sandbox', containerId);
      return await this.connect(identity);
    } catch (error) {
      if (
        !(error instanceof ProjectEgressHealthError) ||
        !error.outcomeUnknown ||
        !['start', 'connect'].includes(error.operation ?? '')
      )
        throw error;
      // The serialized host read follows any in-flight mutation. It verifies
      // the admitted endpoints without replaying either start or connect.
      const observed = await this.command({
        operation: 'inspect-start',
        ...this.reference(identity),
        containerId,
      }).catch(() => undefined);
      if (observed?.state !== 'connected' || observed.generation !== identity.containerGeneration)
        throw error;
      if (observed.directAuthority === true && this.renewDirect)
        await this.renew(identity, observed.relayAddress);
      return observed.relayAddress;
    }
  }
  async confirmTransport(
    identity: SandboxGenerationRef,
    containerId: string,
    address: string,
  ): Promise<boolean> {
    const renewal = this.renewals.get(identity.projectId);
    if (
      renewal &&
      (!renewal.ready || renewal.identity.containerGeneration !== identity.containerGeneration)
    )
      throw new Error('Protected renewal is not active');
    const result = await this.command(
      {
        operation: 'inspect-start',
        ...this.reference(identity),
        containerId,
        includePorts: true,
      },
      performance.now() + 5000,
    );
    if (
      result.state !== 'connected' ||
      result.generation !== identity.containerGeneration ||
      result.relayAddress !== address ||
      result.directAuthority === undefined ||
      result.directAuthority !== (renewal?.relayOnly === false) ||
      (renewal?.containerId !== undefined && renewal.containerId !== containerId) ||
      renewal?.ready === false ||
      result.codex === undefined ||
      this.renewals.get(identity.projectId) !== renewal
    )
      throw new Error('Protected transport is not active');
    if (renewal) renewal.containerId = containerId;
    else await this.renew(identity, address, containerId);
    return result.codex;
  }
  async refreshDirect(identity: SandboxGenerationRef, deadline?: number): Promise<void> {
    const reply = await this.command(
      { operation: 'refresh-direct', ...this.reference(identity) },
      deadline,
    );
    if (reply.state !== 'direct-refreshed' || reply.generation !== identity.containerGeneration)
      throw new Error('Direct admission was not acknowledged');
  }
  async revokeDirect(identity: SandboxGenerationRef): Promise<void> {
    this.stopRenewal(identity);
    const reply = await this.command({ operation: 'revoke-direct', ...this.reference(identity) });
    if (reply.state !== 'direct-revoked' || reply.generation !== identity.containerGeneration)
      throw new Error('Direct revocation was not acknowledged');
  }
  /** Addresses the host admitted for a granted name of exactly this generation. */
  async resolveDirect(
    identity: SandboxGenerationRef,
    name: string,
  ): Promise<{ addresses: readonly string[]; ttlSeconds: number } | undefined> {
    if (this.closed) return undefined;
    let reply: ProjectEgressHostResponse;
    for (let attempt = 1; ; attempt++) {
      reply = await this.command({
        operation: 'resolve-direct',
        ...this.reference(identity),
        name,
      });
      if (reply.state !== 'unresolved' || reply.generation !== identity.containerGeneration) break;
      if (!reply.granted) return undefined;
      // An approved name must not read as refused: resolvers take that as final. Its lease
      // usually opens with the next renewal; otherwise the caller reports a failure.
      if (reply.granted === 'unavailable' || attempt >= PENDING_NAME_ATTEMPTS || this.closed)
        throw new Error('Granted name is not open');
      await new Promise<void>((resolve) => setTimeout(resolve, PENDING_NAME_MS));
    }
    if (reply.state !== 'resolved' || reply.generation !== identity.containerGeneration)
      throw new Error('Direct name answer was not acknowledged');
    return { addresses: reply.addresses, ttlSeconds: reply.ttlSeconds };
  }
  /** What is in force for granted destinations of exactly this generation, in order. */
  async destinationStates(
    identity: SandboxGenerationRef,
    targets: readonly EgressTarget[],
  ): Promise<ProjectDestinationState[]> {
    const states: ProjectDestinationState[] = [];
    for (let offset = 0; offset < targets.length; offset += DIRECT_STATUS_TARGETS) {
      const batch = targets.slice(offset, offset + DIRECT_STATUS_TARGETS);
      const reply = await this.command({
        operation: 'direct-status',
        ...this.reference(identity),
        targets: batch.map(({ host, protocol, port }) => ({ host, protocol, port })),
      });
      if (
        reply.state !== 'direct-status' ||
        reply.generation !== identity.containerGeneration ||
        reply.targets.length !== batch.length
      )
        throw new Error('Mismatched destination status');
      states.push(...reply.targets);
    }
    return states;
  }
  async retire(identity: SandboxGenerationRef, preserveSandbox = false): Promise<void> {
    this.stopRenewal(identity);
    await this.acknowledge(
      {
        operation: 'retire',
        ...this.reference(identity),
        ...(preserveSandbox ? { preserveSandbox: true as const } : {}),
      },
      'retired',
      identity.containerGeneration,
    );
    // The host already retired the generation; failing to expire its temporary rules
    // must not report a completed stop or restart as failed. Admission ignores them anyway.
    await this.onRetired?.(identity).catch((err: unknown) => {
      console.warn('verity: could not expire temporary network rules of a retired sandbox', err);
    });
  }
  private reference(identity: SandboxGenerationRef) {
    return { projectId: identity.projectId, generation: identity.containerGeneration };
  }
  private async acknowledge(
    command: ProjectEgressHostRequest,
    state: 'denied' | 'started-denied' | 'retired',
    generation: string,
  ): Promise<void> {
    const result = await this.command(command);
    if (result.state !== state || result.generation !== generation)
      throw new Error('Mismatched host acknowledgement');
  }
}

/** A completed refusal after which the host confirmed that direct access is closed. */
function containedRefusal(error: unknown): error is ProjectEgressHealthError {
  return (
    error instanceof ProjectEgressHealthError &&
    error.operation === 'refresh-direct' &&
    error.httpStatus === 409 &&
    (error.hostReason === 'direct_refresh_transient' ||
      error.hostReason === 'direct_refresh_failed') &&
    !error.outcomeUnknown &&
    !error.rejectedBeforeDispatch
  );
}

function hostInterrupted(error: unknown): boolean {
  return (
    error instanceof ProjectEgressHealthError &&
    (error.hostReason === 'registry_restart_required' ||
      error.hostReason === 'direct_enforcement_not_ready' ||
      error.reason === 'socket_missing' ||
      error.reason === 'service_unreachable' ||
      error.reason === 'timeout' ||
      (error.reason === 'host_not_ready' && !error.hostReason))
  );
}
