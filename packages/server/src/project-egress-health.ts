import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Public diagnostics are a fixed vocabulary; never expose host errors or configuration. */
export const projectEgressHealthReasons = [
  'ready',
  'not_configured',
  'provisioning_pending',
  'provisioning_in_progress',
  'runtime_unsupported',
  'assessment_authorization_invalid',
  'docker_host_unsupported',
  'native_package_unavailable',
  'native_packages_changed',
  'relay_runtime_missing',

  'provisioning_failed',
  'controller_failed',
  'key_unreadable',
  'invalid_configuration',
  'socket_missing',
  'permission_denied',
  'service_unreachable',
  'authentication_failed',
  'timeout',
  'protocol_mismatch',
  'host_not_ready',
  'mandatory_inventory_incomplete',
  'packet_enforcement_unavailable',
] as const;
export type ProjectEgressHealthReason = (typeof projectEgressHealthReasons)[number];
const hostRefusalReasons = [
  ...projectEgressHealthReasons,
  'operation_failed',
  'invalid_request',
  'host_busy',
  'address_pool_exhausted',
  'registry_restart_required',
  'generation_unknown',
  'generation_retired',
  'allocation_expired',
  'direct_enforcement_not_ready',
  'direct_transport_inspection_failed',
  'direct_transport_changed',
  'direct_refresh_failed',
  'direct_refresh_transient',
  'direct_revocation_failed',
  'direct_containment_failed',
] as const;
type HostRefusalReason = (typeof hostRefusalReasons)[number];

export function hostRefusalReason(value: unknown): HostRefusalReason | undefined {
  return hostRefusalReasons.find((reason) => reason === value);
}

export class ProjectEgressHostRefusal extends Error {
  constructor(
    readonly reason: HostRefusalReason,
    message: string,
    cause?: unknown,
  ) {
    super(message, { cause });
  }
}

export interface ProjectEgressHealth {
  available: boolean;
  reason: ProjectEgressHealthReason;
}
/** Which host-control command failed, for logs. Only the fixed operation name and
 *  the project it concerned: never a binding, address, token or host detail. */
export interface ProjectEgressOperationContext {
  operation?: string | undefined;
  projectId?: string | undefined;
  httpStatus?: number | undefined;
  hostReason?: HostRefusalReason | undefined;
  correlationId?: string | undefined;
  completed?: boolean;
  rejectedBeforeDispatch?: boolean;
}
export class ProjectEgressHealthError extends Error {
  /** Enumerable so a logged `err` names the operation and project it belongs to;
   *  without them a timed-out start cannot be told apart from inventory upkeep. */
  declare readonly operation?: string;
  declare readonly projectId?: string;
  declare readonly httpStatus?: number;
  declare readonly hostReason?: HostRefusalReason;
  declare readonly correlationId?: string;
  #completed: boolean;
  #rejectedBeforeDispatch: boolean;
  get rejectedBeforeDispatch(): boolean {
    return this.#rejectedBeforeDispatch;
  }
  get outcomeUnknown(): boolean {
    return (
      !this.#completed &&
      !this.#rejectedBeforeDispatch &&
      (this.reason === 'timeout' ||
        this.reason === 'service_unreachable' ||
        this.reason === 'host_not_ready' ||
        this.reason === 'protocol_mismatch')
    );
  }
  constructor(
    readonly reason: ProjectEgressHealthReason,
    context: ProjectEgressOperationContext = {},
  ) {
    super(
      context.operation === undefined
        ? 'Host control operation failed; execution outcome may be unknown'
        : `Host control ${context.operation} failed (${context.hostReason ?? reason}${context.httpStatus === undefined ? '' : `, HTTP ${context.httpStatus}`}${context.correlationId === undefined ? '' : `, reference ${context.correlationId}`})${context.completed || context.rejectedBeforeDispatch ? '' : '; execution outcome may be unknown'}`,
    );
    this.#completed = context.completed === true;
    this.#rejectedBeforeDispatch = context.rejectedBeforeDispatch === true;
    if (context.operation !== undefined) this.operation = context.operation;
    if (context.httpStatus !== undefined) this.httpStatus = context.httpStatus;
    if (context.hostReason !== undefined) this.hostReason = context.hostReason;
    if (context.correlationId !== undefined) this.correlationId = context.correlationId;
    if (context.projectId !== undefined) this.projectId = context.projectId;
  }
}
export function projectEgressFailure(error: unknown): ProjectEgressHealth {
  return {
    available: false,
    reason: error instanceof ProjectEgressHealthError ? error.reason : 'host_not_ready',
  };
}

/** Root-owned provisioning diagnostics can explain an outage, never establish readiness.
 * /etc/verity-egress-server/status.json deliberately records an unavailable reboot
 * fallback. /run is ephemeral; neither file overrides authenticated live health.
 */
export function projectEgressInstallationFailure(input: unknown): ProjectEgressHealth | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const status = input as Record<string, unknown>;
  if (status.version !== 1 || status.state !== 'unavailable') return undefined;
  if (
    status.reason !== 'provisioning_in_progress' &&
    status.reason !== 'mandatory_inventory_incomplete' &&
    status.reason !== 'runtime_unsupported' &&
    status.reason !== 'assessment_authorization_invalid' &&
    status.reason !== 'docker_host_unsupported' &&
    status.reason !== 'native_package_unavailable' &&
    status.reason !== 'native_packages_changed' &&
    status.reason !== 'relay_runtime_missing' &&
    status.reason !== 'provisioning_failed' &&
    status.reason !== 'controller_failed'
  )
    return undefined;
  return { available: false, reason: status.reason };
}

/** Reads the host's provisioning status beside the control socket. It shares the
 * socket's bind mount, so it can explain why the socket is missing. */
export function projectEgressStatusReader(socketPath: string | undefined): () => unknown {
  return () =>
    socketPath
      ? (JSON.parse(readFileSync(join(dirname(socketPath), 'status.json'), 'utf8')) as unknown)
      : undefined;
}

/** Host egress availability for Settings, cached for ten seconds so a hung host service
 * cannot stall every settings read. Enabling always bypasses this display cache. */
export function projectEgressAvailability(
  lifecycle: () => { health(): Promise<ProjectEgressHealth> } | undefined,
  installationStatus?: () => unknown,
  provisioningPending: () => boolean = () => false,
): (fresh?: boolean) => Promise<ProjectEgressHealth> {
  let cached: { value: ProjectEgressHealth; at: number } | undefined;
  return async (fresh = false) => {
    if (!fresh && cached && Date.now() - cached.at < 10_000) return cached.value;
    let value = (await lifecycle()?.health()) ?? {
      available: false,
      reason: 'not_configured' as const,
    };
    if (
      !value.available &&
      ['not_configured', 'socket_missing', 'service_unreachable'].includes(value.reason)
    ) {
      try {
        value = projectEgressInstallationFailure(installationStatus?.()) ?? value;
      } catch {
        // Missing, corrupt or unreadable diagnostics never hide the live probe result.
      }
    }
    if (value.reason === 'not_configured' && provisioningPending())
      value = { available: false, reason: 'provisioning_pending' };
    cached = { value, at: Date.now() };
    return value;
  };
}

export function hostReference(value: unknown): string | undefined {
  return typeof value === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value)
    ? value
    : undefined;
}
