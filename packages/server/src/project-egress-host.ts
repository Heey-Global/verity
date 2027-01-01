import {
  EgressDockerReadError,
  EgressDockerReadTimeoutError,
} from './project-egress-docker-read.js';
import { RefreshStepError, refreshStep } from './project-egress-refresh-step.js';
import { ProjectEgressHealthError, ProjectEgressHostRefusal } from './project-egress-health.js';
import { ProjectEgressInventoryError } from './project-egress-inventory-error.js';
import { hostFailureDiagnostic } from './project-egress-refresh-diagnostic.js';
import {
  transportRules,
  directCorridorRules,
  type EgressDirectCorridor,
  type EgressTransport,
} from './project-egress-transport.js';
import { createHash, randomBytes } from 'node:crypto';
import type { EgressTarget } from '@verity/store';
import { fenceExclusions, type ProjectFenceExclusion } from './project-egress-exclusion.js';
import { z } from 'zod';

// Only a read failure before a confirmed revocation can be replayed. Never
// unwrap aggregates: they can include a failed containment operation.
function temporaryAttachmentFailure(error: unknown): boolean {
  if (!(error instanceof RefreshStepError) || error.step !== 'docker-attachment-inspection')
    return false;
  return (
    error.cause instanceof EgressDockerReadTimeoutError ||
    (error.cause instanceof EgressDockerReadError && [502, 503, 504].includes(error.cause.status))
  );
}

const identity = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/u);
const objectId = z.string().regex(/^[a-f0-9]{64}$/u);
const networkBinding = z.strictObject({
  projectId: identity,
  generation: identity,
  networkId: objectId,
  networkName: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/u),
  bridge: z.string().regex(/^vep[a-f0-9]{12}$/u),
});
const reference = { projectId: identity, generation: identity };
/** A canonical DNS name as the relay's answerer sends it; never a URL or address. */
const hostname = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u);
/** Keeps a request and its answer within the control transport's size limits. */
export const DIRECT_STATUS_TARGETS = 50;
const directTarget = z.strictObject({
  host: z.union([hostname, z.ipv4(), z.ipv6()]),
  protocol: z.enum(['tcp', 'udp']),
  port: z.number().int().min(1).max(65535),
});
const directState = z.enum(['active', 'not_granted', ...fenceExclusions]);
export const projectEgressHostRequest = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('health') }),
  z.strictObject({ operation: z.literal('inventory-begin'), token: z.uuid() }),
  z.strictObject({ operation: z.literal('inventory-abort'), token: z.uuid() }),
  z.strictObject({ operation: z.literal('inventory-renew'), token: z.uuid(), hash: objectId }),
  z.strictObject({
    operation: z.literal('inventory-commit'),
    token: z.uuid(),
    hosts: z.array(hostname).max(100),
    addresses: z.array(z.union([z.ipv4(), z.ipv6()])).max(100),
  }),
  z.strictObject({ operation: z.literal('current'), projectId: identity }),
  z.strictObject({ operation: z.literal('register'), binding: networkBinding }),
  z.strictObject({ operation: z.literal('allocate-network'), ...reference }),
  z.strictObject({ operation: z.literal('prepare'), ...reference }),
  z.strictObject({
    operation: z.literal('connect'),
    ...reference,
    restoredOnly: z.literal(true).optional(),
  }),
  z.strictObject({
    operation: z.literal('inspect-start'),
    ...reference,
    containerId: objectId,
    includePorts: z.literal(true).optional(),
  }),
  z.strictObject({ operation: z.literal('refresh-direct'), ...reference }),
  z.strictObject({ operation: z.literal('revoke-direct'), ...reference }),
  z.strictObject({
    operation: z.literal('start'),
    ...reference,
    role: z.enum(['sandbox', 'relay']),
    containerId: objectId,
  }),
  z.strictObject({
    operation: z.literal('retire'),
    ...reference,
    preserveSandbox: z.literal(true).optional(),
  }),
  z.strictObject({ operation: z.literal('resolve-direct'), ...reference, name: hostname }),
  z.strictObject({
    operation: z.literal('direct-status'),
    ...reference,
    targets: z.array(directTarget).min(1).max(DIRECT_STATUS_TARGETS),
  }),
]);
export const projectEgressHostResponse = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.enum(['inventory-denied', 'inventory-ready', 'inventory-aborted']),
    token: z.uuid(),
  }),
  z.strictObject({
    state: z.literal('health'),
    protocolVersion: z.literal(1),
    packetEnforcement: z.boolean(),
  }),
  z.strictObject({
    state: z.literal('current'),
    projectId: identity,
    binding: networkBinding.nullable(),
    packetEnforcement: z.boolean().optional(),
  }),
  z.strictObject({
    state: z.enum(['denied', 'started-denied', 'retired', 'direct-refreshed', 'direct-revoked']),
    generation: identity,
  }),
  z.strictObject({ state: z.literal('network-allocated'), binding: networkBinding }),
  z.strictObject({
    state: z.literal('resolved'),
    generation: identity,
    addresses: z
      .array(z.union([z.ipv4(), z.ipv6()]))
      .min(1)
      .max(32),
    ttlSeconds: z.number().int().min(1).max(5),
  }),
  z.strictObject({
    state: z.literal('unresolved'),
    generation: identity,
    /** The name is granted but has no open lease; absent for every ungranted name. */
    granted: z.enum(['pending', 'unavailable']).optional(),
  }),
  z.strictObject({
    state: z.literal('direct-status'),
    generation: identity,
    /** One entry per requested target, in the same order. */
    targets: z.array(directState).max(DIRECT_STATUS_TARGETS),
  }),
  z.strictObject({
    state: z.enum(['connected', 'started-connected']),
    generation: identity,
    relayAddress: z.ipv4(),
    directAuthority: z.boolean().optional(),
    codex: z.boolean().optional(),
  }),
]);
export type ProjectEgressHostResponse = z.infer<typeof projectEgressHostResponse>;
export type ProjectEgressHostRequest = z.infer<typeof projectEgressHostRequest>;
export type ProjectEgressNetworkBinding = z.infer<typeof networkBinding>;
const recordSchema = z.strictObject({
  binding: networkBinding,
  retired: z.boolean(),
  networkRemoved: z.boolean().optional(),
  cleanupContainers: z.boolean().optional(),
  allocationExpiresAt: z.number().int().positive().optional(),
  allocationAbandoned: z.boolean().optional(),
  bootId: z.uuid().optional(),
  containers: z.strictObject({ sandbox: objectId.optional(), relay: objectId.optional() }),
});
export const projectEgressHostState = z.strictObject({
  version: z.literal(1),
  records: z.array(recordSchema).max(10000),
  pendingNetworks: z.array(z.strictObject(reference)).max(10000).optional(),
});
export type ProjectEgressHostState = z.infer<typeof projectEgressHostState>;
type RecordState = z.infer<typeof recordSchema>;
const containerIds = (record: RecordState): string[] =>
  Object.values(record.containers).filter((id): id is string => id !== undefined);
export interface ProjectEgressHostEnforcement {
  directAuthority(binding: ProjectEgressNetworkBinding): boolean;
  invalidate(binding: { projectId: string; generation: string }): void;
  connect(
    binding: ProjectEgressNetworkBinding,
    ids: { sandbox: string; relay: string },
    relay: { transport: EgressTransport; flowLabel: string },
  ): Promise<EgressDirectCorridor>;
  deny(binding: ProjectEgressNetworkBinding): Promise<void>;
  refresh(binding: ProjectEgressNetworkBinding): Promise<void>;
  revoke(binding: ProjectEgressNetworkBinding): Promise<void>;
  /** Read-only: addresses admitted right now for a granted name of this generation. */
  admitted(
    binding: ProjectEgressNetworkBinding,
    name: string,
  ): { addresses: readonly string[]; ttlSeconds: number } | undefined;
  /** Read-only: what the last check of this generation's grants said about a destination. */
  destination?(
    binding: ProjectEgressNetworkBinding,
    target: EgressTarget,
  ): 'active' | ProjectFenceExclusion | undefined;
  grantedName?(
    binding: ProjectEgressNetworkBinding,
    name: string,
  ): 'pending' | 'unavailable' | undefined;
  /** A name the Sandbox asked for without a grant becomes a pending destination request.
   * Recorded before returning refusal; no admission, bounded by the control transport deadline. */
  requestDirect?(binding: ProjectEgressNetworkBinding, name: string): void | Promise<void>;
}
interface Dependencies {
  systemInventory?: {
    invalidate(): void;
    begin(token: string): void;
    abort(token: string): void;
    commit(token: string, hosts: readonly string[], addresses: readonly string[]): Promise<void>;
    ready(): boolean;
    renew(hash: string): void;
  };
  /** Read-only checks; must not renew admission or mutate rules. */
  onFatalRegistryError?(): void;
  verifyHealth?(): Promise<void>;
  bootId?: string;
  enforcement?: ProjectEgressHostEnforcement;
  save(state: ProjectEgressHostState): Promise<void>;
  apply(script: string): Promise<void>;
  inspectNetwork(
    binding: ProjectEgressNetworkBinding,
    allowedContainers: readonly string[],
  ): Promise<void>;
  inspectContainer(
    binding: ProjectEgressNetworkBinding,
    id: string,
    role: 'sandbox' | 'relay',
    restoring?: boolean,
  ): Promise<void>;
  /** A fresh, phase-local batch that performs all role, network and transport checks. */
  inspectDirectTransport?(
    binding: ProjectEgressNetworkBinding,
    ids: { sandbox: string; relay: string },
  ): Promise<EgressTransport | undefined>;
  inspectTransport?(
    binding: ProjectEgressNetworkBinding,
    ids: { sandbox: string; relay: string },
  ): Promise<EgressTransport | undefined>;
  allocateNetwork?(identity: {
    projectId: string;
    generation: string;
  }): Promise<ProjectEgressNetworkBinding>;
  cleanupNetwork?(
    binding: ProjectEgressNetworkBinding,
    containers?: { sandbox?: string | undefined; relay?: string | undefined },
    discoverUnstarted?: boolean,
  ): Promise<boolean>;
  cleanupPendingNetwork?(identity: { projectId: string; generation: string }): Promise<void>;
  startContainer(id: string): Promise<void>;
  stopContainer(id: string): Promise<void>;
  /** True only when Docker positively reports that this object no longer exists. */
  objectAbsent?(kind: 'container' | 'network', id: string): Promise<boolean>;
}
const key = (binding: { projectId: string; generation: string }): string =>
  `${binding.projectId}:${binding.generation}`;

/** Reserved bridge prefix is denied even before a generation is registered. */
export function projectEgressBootstrapRules(
  active: readonly {
    binding: ProjectEgressNetworkBinding;
    transport: EgressTransport;
    flowLabel: string;
    direct?: EgressDirectCorridor;
  }[] = [],
): string {
  const allowed = (family: 'inet' | 'bridge') =>
    active
      .map(
        ({ binding, transport, flowLabel, direct }) =>
          transportRules(networkBinding.parse(binding), transport, family, flowLabel) +
          directCorridorRules(binding, transport, direct, 'forward', family),
      )
      .join('\n');
  const input = (family: 'inet' | 'bridge') =>
    active
      .map(({ binding, transport, direct }) =>
        directCorridorRules(binding, transport, direct, 'input', family),
      )
      .join('\n');
  return `add table inet verity_egress_boot
  delete table inet verity_egress_boot
  table inet verity_egress_boot {
    chain forward { type filter hook forward priority -220; policy accept; ${allowed('inet')} iifname "vep*" counter drop; oifname "vep*" counter drop; }
    chain input { type filter hook input priority -220; policy accept; ${input('inet')} iifname "vep*" counter drop; }
  }
  add table bridge verity_egress_boot
  delete table bridge verity_egress_boot
  table bridge verity_egress_boot {
    chain forward { type filter hook forward priority -220; policy accept; ${allowed('bridge')} meta ibrname "vep*" counter drop; meta obrname "vep*" counter drop; }
    chain input { type filter hook input priority -220; policy accept; ${input('bridge')} meta ibrname "vep*" counter drop; }
  }
`;
}

/** Denial does not depend on endpoints, which Docker may allocate only at start.
 * Replacing both tables in one transaction also restores denial after a restart.
 * These tables remain until explicit, trusted host cleanup, including retirement.
 */
export function projectEgressStartupRules(
  binding: ProjectEgressNetworkBinding,
  admission?: { transport: EgressTransport; flowLabel: string; direct?: EgressDirectCorridor },
): string {
  networkBinding.parse(binding);
  const table =
    'verity_start_' + createHash('sha256').update(key(binding)).digest('hex').slice(0, 24);
  return `add table inet ${table}
delete table inet ${table}
table inet ${table} {
 chain forward { type filter hook forward priority -210; policy accept; ${admission ? transportRules(binding, admission.transport, 'inet', admission.flowLabel) + directCorridorRules(binding, admission.transport, admission.direct, 'forward', 'inet') : ''} iifname "${binding.bridge}" counter drop; oifname "${binding.bridge}" counter drop; }
 chain input { type filter hook input priority -210; policy accept; ${admission ? directCorridorRules(binding, admission.transport, admission.direct, 'input', 'inet') : ''} iifname "${binding.bridge}" counter drop; }
}
add table bridge ${table}
delete table bridge ${table}
table bridge ${table} {
 chain forward { type filter hook forward priority -210; policy accept; ${admission ? transportRules(binding, admission.transport, 'bridge', admission.flowLabel) : ''} meta ibrname "${binding.bridge}" counter drop; meta obrname "${binding.bridge}" counter drop; }
}
`;
}

/** Trusted host process only. No supplied labels, commands, rules or destinations.
 * Only inspected Sandbox-to-relay service ports can cross the startup fence.
 * General network admission and production activation remain separate gates.
 */
export class ProjectEgressStartError extends AggregateError {
  constructor(cause: unknown, cleanupFailures: unknown[]) {
    super([cause, ...cleanupFailures], 'Host start failed; containment attempted', { cause });
    this.containmentConfirmed =
      cleanupFailures.length === 0 &&
      !(cause instanceof ProjectEgressHealthError && cause.outcomeUnknown);
  }
  readonly containmentConfirmed: boolean;
}

export class ProjectEgressHost {
  private state: ProjectEgressHostState;
  private queue: Promise<unknown> = Promise.resolve();
  private healthy = true;
  private readonly restored = new WeakSet<RecordState>();
  private readonly transports = new Map<
    string,
    {
      binding: ProjectEgressNetworkBinding;
      transport: EgressTransport;
      flowLabel: string;
      direct?: EgressDirectCorridor;
    }
  >();
  constructor(
    state: unknown,
    private readonly deps: Dependencies,
  ) {
    this.state = projectEgressHostState.parse(state);
    const generations = new Set<string>();
    const bridges = new Set<string>();
    const networks = new Set<string>();
    const containers = new Set<string>();
    const projects = new Set<string>();
    for (const record of this.state.records) {
      if (
        generations.has(key(record.binding)) ||
        bridges.has(record.binding.bridge) ||
        networks.has(record.binding.networkId) ||
        (!record.retired && projects.has(record.binding.projectId))
      )
        throw new Error('Conflicting host registry');
      generations.add(key(record.binding));
      bridges.add(record.binding.bridge);
      networks.add(record.binding.networkId);
      if (!record.retired) projects.add(record.binding.projectId);
      for (const id of containerIds(record)) {
        if (containers.has(id)) throw new Error('Conflicting container registration');
        containers.add(id);
      }
    }
  }
  private serialize<T>(action: () => T | Promise<T>): Promise<T> {
    const pending = this.queue.then(async () => {
      if (!this.healthy)
        throw new ProjectEgressHostRefusal(
          'registry_restart_required',
          'Host registry requires restart',
        );
      return action();
    });
    this.queue = pending.catch(() => undefined);
    return pending;
  }
  private requireRestart(step: string, cause: unknown): void {
    if (!this.healthy) return;
    this.healthy = false;
    console.error('verity: host registry requires restart', {
      step,
      diagnostic: hostFailureDiagnostic(cause),
    });
    this.deps.onFatalRegistryError?.();
  }
  private async save(): Promise<void> {
    try {
      await this.deps.save(structuredClone(this.state));
    } catch (error) {
      this.requireRestart('save_registry', error);
      throw error;
    }
  }
  /** Reject queued/new commands before waiting for any in-flight kernel write. */
  shutdown(): Promise<void> {
    this.healthy = false;
    for (const record of this.state.records) this.deps.enforcement?.invalidate(record.binding);
    return this.queue.then(async () => {
      this.transports.clear();
      try {
        await this.deps.apply(projectEgressBootstrapRules());
        for (const record of this.state.records) await this.deps.enforcement?.deny(record.binding);
      } catch (error) {
        const stopped = await Promise.allSettled(
          this.state.records.flatMap(containerIds).map((id) => this.deps.stopContainer(id)),
        );
        throw new AggregateError(
          [
            error,
            ...stopped.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : [])),
          ],
          'Host shutdown denial failed; containment attempted',
          { cause: error },
        );
      }
    });
  }
  /** Must finish before opening the control socket; does not require Docker. */
  restore(retireGenerations = false): Promise<void> {
    return this.serialize(async () => {
      this.transports.clear();
      try {
        await this.deps.apply(projectEgressBootstrapRules());
        let changed = false;
        for (const record of this.state.records) {
          await this.deps.apply(projectEgressStartupRules(record.binding));
          if (
            !record.retired &&
            (retireGenerations ||
              (this.deps.bootId !== undefined && record.bootId !== this.deps.bootId))
          ) {
            record.retired = true;
            changed = true;
          }
        }
        if (changed) await this.save();
      } catch (error) {
        this.requireRestart('restore_rules', error);
        const stopped = await Promise.allSettled(
          this.state.records.flatMap(containerIds).map((id) => this.deps.stopContainer(id)),
        );
        throw new AggregateError(
          [
            error,
            ...stopped.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : [])),
          ],
          'Host restoration failed; containment attempted',
          { cause: error },
        );
      }
    });
  }
  /** Docker is available here; boot-time restore remains independent of the daemon. */
  revalidate(): Promise<void> {
    return this.serialize(async () => {
      const failures: unknown[] = [];
      for (const record of this.state.records) {
        await this.deny(record);
        if (record.retired) continue;
        const mismatched: Array<{ id: string; error: unknown }> = [];
        for (const role of ['sandbox', 'relay'] as const) {
          const id = record.containers[role];
          if (!id) continue;
          try {
            await this.deps.inspectContainer(record.binding, id, role, true);
            await this.deps.inspectNetwork(record.binding, containerIds(record));
          } catch (error) {
            mismatched.push({ id, error });
          }
        }
        if (!mismatched.length) {
          if (
            record.containers.sandbox &&
            record.containers.relay &&
            record.allocationExpiresAt === undefined
          )
            this.restored.add(record);
          continue;
        }
        // A container or network removed while the controller was down leaves a
        // binding that can never serve again. Any failing role can be the first to
        // notice (a missing network fails the surviving container's check), so the
        // whole binding is probed. Retire it as an explicit retire would; it stays
        // denied and its remaining containers are stopped.
        const absent = await this.removedParts(record);
        if (absent) {
          record.retired = true;
          record.cleanupContainers = true;
          try {
            await this.save();
          } catch (error) {
            failures.push(error);
          }
          const stopped = await Promise.allSettled(
            containerIds(record)
              .filter((id) => !absent.has(id))
              .map((id) => Promise.resolve().then(() => this.deps.stopContainer(id))),
          );
          for (const result of stopped)
            if (result.status === 'rejected') failures.push(result.reason);
          continue;
        }
        for (const { id, error } of mismatched) {
          failures.push(error);
          try {
            await this.deps.stopContainer(id);
          } catch (stopError) {
            failures.push(stopError);
          }
        }
      }
      if (failures.length) {
        const mismatch = new AggregateError(
          failures,
          'Restored container binding mismatch; containment attempted',
        );
        this.requireRestart('revalidate_bindings', mismatch);
        throw mismatch;
      }
    });
  }
  private networkCleanupCursor = 0;
  private pendingNetworkCleanupCursor = 0;
  /** Each network is serialized separately so queued starts and renewals can run between entries. */
  async cleanupNetworks(): Promise<void> {
    // Unclaimed allocations cannot hold a subnet forever after a lost Server reply.
    await this.serialize(async () => {
      for (const record of this.state.records
        .filter(
          (entry) =>
            entry.allocationExpiresAt !== undefined && entry.allocationExpiresAt <= Date.now(),
        )
        .slice(0, 8)) {
        await this.deny(record);
        record.retired = true;
        record.cleanupContainers = true;
        record.allocationAbandoned = true;
        delete record.allocationExpiresAt;
        await this.save();
      }
    });
    const retired = this.state.records.filter((record) => record.retired && !record.networkRemoved);
    const candidates = Array.from(
      { length: Math.min(retired.length, 8) },
      (_, index) => retired[(this.networkCleanupCursor + index) % retired.length]!,
    );
    this.networkCleanupCursor = retired.length
      ? (this.networkCleanupCursor + candidates.length) % retired.length
      : 0;
    const failures: unknown[] = [];
    for (const record of candidates) {
      try {
        const permitted = await this.serialize(async () => {
          if (!record.retired || record.networkRemoved || !this.deps.cleanupNetwork) return false;
          await this.deny(record);
          return true;
        });
        if (!permitted) continue;
        // Retired identities cannot start or be reassigned. Slow Docker housekeeping must
        // not occupy the global admission/renewal queue used by other generations.
        // Explicit preservation still requires stop retries after a failed stop or restart.
        if (record.cleanupContainers !== undefined)
          for (const id of containerIds(record)) await this.deps.stopContainer(id);
        const removed = await this.deps.cleanupNetwork!(
          record.binding,
          record.cleanupContainers
            ? record.containers
            : record.cleanupContainers === false && record.containers.relay !== undefined
              ? { relay: record.containers.relay }
              : {},
          record.allocationAbandoned,
        );
        if (removed)
          await this.serialize(async () => {
            record.networkRemoved = true;
            await this.save();
          });
      } catch (error) {
        failures.push(error);
      }
    }
    const intents = [...(this.state.pendingNetworks ?? [])];
    const pendingCandidates = Array.from(
      { length: Math.min(intents.length, 8) },
      (_, index) => intents[(this.pendingNetworkCleanupCursor + index) % intents.length]!,
    );
    this.pendingNetworkCleanupCursor = intents.length
      ? (this.pendingNetworkCleanupCursor + pendingCandidates.length) % intents.length
      : 0;
    for (const pending of pendingCandidates) {
      try {
        const permitted = await this.serialize(() => {
          if (!this.deps.cleanupPendingNetwork) return false;
          if (!this.state.pendingNetworks?.some((entry) => key(entry) === key(pending)))
            return false;
          return !this.state.records.some((record) => key(record.binding) === key(pending));
        });
        if (!permitted) continue;
        // A pending identity is reserved and cannot register/start while being recovered.
        await this.deps.cleanupPendingNetwork!(pending);
        await this.serialize(async () => {
          this.state.pendingNetworks = this.state.pendingNetworks!.filter(
            (entry) => key(entry) !== key(pending),
          );
          await this.save();
        });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Project network cleanup deferred');
  }
  execute(input: unknown): Promise<ProjectEgressHostResponse> {
    if (!this.healthy)
      return Promise.reject(
        new ProjectEgressHostRefusal('registry_restart_required', 'Host registry requires restart'),
      );
    const request = projectEgressHostRequest.parse(input);
    if (request.operation === 'inventory-begin') {
      this.deps.systemInventory?.invalidate();
      for (const record of this.state.records) this.deps.enforcement?.invalidate(record.binding);
    }
    if (
      request.operation === 'inventory-begin' ||
      request.operation === 'inventory-abort' ||
      request.operation === 'inventory-commit' ||
      request.operation === 'inventory-renew'
    ) {
      return this.serialize(async () => {
        if (!this.deps.systemInventory || !this.deps.enforcement)
          throw new ProjectEgressInventoryError('inventory_not_configured');
        if (request.operation === 'inventory-abort') {
          this.deps.systemInventory.abort(request.token);
          return { state: 'inventory-aborted', token: request.token };
        }
        if (request.operation === 'inventory-renew') {
          this.deps.systemInventory.renew(request.hash);
          return { state: 'inventory-ready', token: request.token };
        }
        if (request.operation === 'inventory-commit') {
          await this.deps.systemInventory.commit(request.token, request.hosts, request.addresses);
          return { state: 'inventory-ready', token: request.token };
        }
        this.deps.systemInventory.begin(request.token);
        const outcomes = await Promise.allSettled(
          [...this.transports.values()].map(async ({ binding }) => {
            try {
              await this.deps.enforcement!.revoke(binding);
            } catch (error) {
              const record = this.state.records.find(
                (entry) => key(entry.binding) === key(binding),
              );
              if (record) await this.deny(record);
              throw error;
            }
          }),
        );
        const failures = outcomes.filter((outcome) => outcome.status === 'rejected');
        if (failures.length) {
          this.deps.systemInventory.abort(request.token);
          throw new ProjectEgressInventoryError('inventory_fencing_failed');
        }
        return { state: 'inventory-denied', token: request.token };
      });
    }
    if (request.operation === 'resolve-direct') {
      // DNS answers read the current admission only. They neither queue behind
      // lifecycle work nor alter, renew or invalidate any authority.
      const record = this.state.records.find(
        (record) => !record.retired && key(record.binding) === key(request),
      );
      const answer =
        record &&
        this.deps.systemInventory?.ready() !== false &&
        this.deps.enforcement?.admitted(record.binding, request.name);
      // Persist a pending request before DNS failure lets the calling turn finish.
      // This never grants admission; the control transport retains its total deadline.
      // A granted name without a lease already has its approval; asking again is no answer.
      const granted =
        record && !answer
          ? this.deps.enforcement?.grantedName?.(record.binding, request.name)
          : undefined;
      const recorded =
        record && !answer && !granted
          ? this.deps.enforcement?.requestDirect?.(record.binding, request.name)
          : undefined;
      return Promise.resolve(recorded).then(() =>
        answer
          ? {
              state: 'resolved',
              generation: request.generation,
              addresses: [...answer.addresses],
              ttlSeconds: answer.ttlSeconds,
            }
          : {
              state: 'unresolved',
              generation: request.generation,
              ...(granted ? { granted } : {}),
            },
      );
    }
    if (request.operation === 'direct-status') {
      // Like a name answer: reads what is in force without queueing or renewing anything.
      const record = this.state.records.find(
        (record) => !record.retired && key(record.binding) === key(request),
      );
      const ready = this.deps.systemInventory?.ready() !== false;
      return Promise.resolve({
        state: 'direct-status',
        generation: request.generation,
        targets: request.targets.map((target) => {
          const state = record && this.deps.enforcement?.destination?.(record.binding, target);
          return state === 'active' && !ready ? 'pending' : (state ?? 'not_granted');
        }),
      });
    }
    if (
      !(request.operation === 'connect' && request.restoredOnly) &&
      request.operation !== 'current' &&
      request.operation !== 'health' &&
      request.operation !== 'inspect-start' &&
      request.operation !== 'refresh-direct'
    )
      this.deps.enforcement?.invalidate(
        request.operation === 'register' ? request.binding : request,
      );
    return this.serialize(async () => {
      if (request.operation === 'health') {
        await this.deps.verifyHealth?.();
        return {
          state: 'health',
          protocolVersion: 1,
          packetEnforcement: this.deps.enforcement !== undefined,
        };
      }
      if (request.operation === 'current') {
        const record = this.state.records.find(
          (record) => !record.retired && record.binding.projectId === request.projectId,
        );
        // Read authority, not health: querying must not alter rules or renew a lease.
        return {
          state: 'current',
          projectId: request.projectId,
          binding: record === undefined ? null : structuredClone(record.binding),
          ...(this.deps.enforcement ? { packetEnforcement: true } : {}),
        };
      }
      if (request.operation === 'allocate-network') {
        if (!this.deps.allocateNetwork) throw new Error('Host network allocation unavailable');
        if (
          this.state.records.some(
            (record) =>
              key(record.binding) === key(request) ||
              (!record.retired && record.binding.projectId === request.projectId),
          )
        )
          throw new Error('Retire the current generation before replacement');
        if (
          this.state.records.length >= 10000 ||
          (this.state.pendingNetworks?.length ?? 0) >= 10000
        )
          throw new Error('Host registry capacity exceeded');
        if (this.state.pendingNetworks?.some((pending) => key(pending) === key(request)))
          throw new Error('Network allocation requires recovery');
        const pending = { projectId: request.projectId, generation: request.generation };
        (this.state.pendingNetworks ??= []).push(pending);
        // The host owns creation and recovery; a lost response cannot orphan an unregistered network.
        await this.save();
        const binding = await this.deps.allocateNetwork(pending);
        if (key(binding) !== key(pending)) throw new Error('Allocated network identity mismatch');
        await this.deps.inspectNetwork(binding, []);
        const record: RecordState = {
          binding,
          retired: false,
          allocationExpiresAt: Date.now() + 5 * 60_000,
          containers: {},
          ...(this.deps.bootId ? { bootId: this.deps.bootId } : {}),
        };
        this.state.records.push(record);
        this.state.pendingNetworks = this.state.pendingNetworks.filter(
          (entry) => key(entry) !== key(pending),
        );
        await this.save();
        await this.prepare(record);
        return { state: 'network-allocated', binding: structuredClone(binding) };
      }
      if (request.operation === 'register') {
        if (this.state.pendingNetworks?.some((pending) => key(pending) === key(request.binding)))
          throw new Error('Network allocation recovery in progress');
        const existing = this.state.records.find(
          (record) => key(record.binding) === key(request.binding),
        );
        if (existing) {
          if (
            existing.retired ||
            JSON.stringify(existing.binding) !== JSON.stringify(request.binding)
          )
            throw new Error('Generation already reserved');
          await this.prepare(existing);
          return { state: 'denied', generation: existing.binding.generation };
        }
        if (this.state.records.length >= 10000) throw new Error('Host registry capacity exceeded');
        if (
          this.state.records.some(
            (record) =>
              record.binding.bridge === request.binding.bridge ||
              record.binding.networkId === request.binding.networkId ||
              (!record.retired && record.binding.projectId === request.binding.projectId),
          )
        )
          throw new Error('Retire the existing generation and use a fresh network');
        await this.deps.inspectNetwork(request.binding, []);
        const record: RecordState = {
          binding: request.binding,
          retired: false,
          containers: {},
          ...(this.deps.bootId === undefined ? {} : { bootId: this.deps.bootId }),
        };
        this.state.records.push(record);
        // Reserve durably before any successful response or process start.
        await this.save();
        await this.prepare(record);
        return { state: 'denied', generation: record.binding.generation };
      }
      const record = this.state.records.find((record) => key(record.binding) === key(request));
      if (!record) {
        // Allocation may have failed before registering the generation. The
        // serialized lookup proves there is no container authority to retire.
        if (request.operation === 'retire')
          return { state: 'retired', generation: request.generation };
        throw new ProjectEgressHostRefusal('generation_unknown', 'Unknown generation');
      }
      if (request.operation === 'retire') {
        await this.deny(record);
        // Retiring a failed wake must keep the original writable layer available
        // until replacement can capture it. A duplicate retirement cannot upgrade GC.
        record.cleanupContainers ??= request.preserveSandbox !== true;
        record.retired = true;
        if (!record.cleanupContainers) delete record.allocationExpiresAt;
        await this.save();
        // A failed stop leaves a permanent deny fence and cannot reactivate.
        const stopped = await Promise.allSettled(
          containerIds(record).map((id) =>
            Promise.resolve().then(() => this.deps.stopContainer(id)),
          ),
        );
        const failures = stopped.flatMap((result) =>
          result.status === 'rejected' ? [result.reason as unknown] : [],
        );
        if (failures.length)
          throw new AggregateError(failures, 'Generation retired; container stop failed');
        return { state: 'retired', generation: record.binding.generation };
      }
      if (record.retired)
        throw new ProjectEgressHostRefusal('generation_retired', 'Retired generation');
      if (record.allocationExpiresAt !== undefined && record.allocationExpiresAt <= Date.now())
        throw new ProjectEgressHostRefusal(
          'allocation_expired',
          'Network allocation expired; provision a fresh generation',
        );
      if (request.operation === 'inspect-start') {
        const { sandbox, relay } = record.containers;
        const admission = this.transports.get(key(record.binding));
        if (sandbox !== request.containerId || !relay || !admission || !this.deps.inspectTransport)
          return { state: 'denied', generation: record.binding.generation };
        const transport = this.deps.inspectDirectTransport
          ? await this.deps.inspectDirectTransport(record.binding, { sandbox, relay })
          : await this.deps.inspectTransport(record.binding, { sandbox, relay });
        if (!transport || JSON.stringify(transport) !== JSON.stringify(admission.transport))
          return { state: 'denied', generation: record.binding.generation };
        // A relay-only policy still installs packet enforcement. Only an
        // enforced inspection may explicitly attest that no lease is needed.
        const directAuthority = this.deps.enforcement?.directAuthority(record.binding);
        return {
          state: 'connected',
          generation: record.binding.generation,
          relayAddress: transport.relay.address,
          ...(request.includePorts ? { codex: transport.codex } : {}),
          ...(directAuthority || (request.includePorts && directAuthority === false)
            ? { directAuthority }
            : {}),
        };
      }
      if (request.operation === 'prepare') {
        await this.prepare(record);
        return { state: 'denied', generation: record.binding.generation };
      }
      if (request.operation === 'refresh-direct' || request.operation === 'revoke-direct') {
        if (!this.deps.enforcement || !this.transports.has(key(record.binding)))
          throw new ProjectEgressHostRefusal(
            'direct_enforcement_not_ready',
            'Direct enforcement is not ready',
          );
        const verifyTransport = async () => {
          const ids = { sandbox: record.containers.sandbox!, relay: record.containers.relay! };
          const transport = this.deps.inspectDirectTransport
            ? await this.deps.inspectDirectTransport(record.binding, ids)
            : await (async () => {
                // Await every reader before admission or containment, including failures.
                const checks = await Promise.allSettled([
                  ...(['sandbox', 'relay'] as const).map((role) =>
                    this.deps.inspectContainer(record.binding, record.containers[role]!, role),
                  ),
                  this.deps.inspectNetwork(record.binding, containerIds(record)),
                  this.deps.inspectTransport?.(record.binding, ids),
                ]);
                for (const check of checks) if (check.status === 'rejected') throw check.reason;
                const result = checks[3]!;
                return result.status === 'fulfilled' ? result.value : undefined;
              })();
          if (
            JSON.stringify(transport) !==
            JSON.stringify(this.transports.get(key(record.binding))!.transport)
          )
            throw new ProjectEgressHostRefusal(
              'direct_transport_changed',
              'Direct transport changed',
            );
        };
        const verifyDirectTransport = () =>
          verifyTransport().catch((error: unknown) => {
            if (error instanceof ProjectEgressHostRefusal) throw error;
            throw new ProjectEgressHostRefusal(
              'direct_transport_inspection_failed',
              'Direct transport inspection failed',
              error,
            );
          });
        let directContained = false;
        try {
          if (request.operation === 'revoke-direct')
            await this.deps.enforcement.revoke(record.binding);
          else {
            await verifyDirectTransport();
            try {
              await this.deps.enforcement.refresh(record.binding);
            } catch (error) {
              // Authority failures close direct access while preserving the checked relay.
              // A topology change or failed containment still closes both paths below.
              try {
                await verifyDirectTransport();
                await refreshStep('direct-revocation', () =>
                  this.deps.enforcement!.revoke(record.binding),
                );
              } catch (recoveryError) {
                throw new ProjectEgressHostRefusal(
                  recoveryError instanceof ProjectEgressHostRefusal
                    ? recoveryError.reason
                    : 'direct_revocation_failed',
                  'Direct refresh recovery failed',
                  new AggregateError([error, recoveryError], 'Direct refresh recovery failed', {
                    cause: error,
                  }),
                );
              }
              directContained = true;
              throw new ProjectEgressHostRefusal(
                temporaryAttachmentFailure(error)
                  ? 'direct_refresh_transient'
                  : 'direct_refresh_failed',
                'Direct refresh failed',
                error,
              );
            }
          }
        } catch (error) {
          if (!directContained) {
            try {
              await refreshStep('transport-containment', () => this.deny(record));
            } catch (containmentError) {
              throw new ProjectEgressHostRefusal(
                'direct_containment_failed',
                'Direct containment failed',
                new AggregateError([error, containmentError]),
              );
            }
          }
          throw error;
        }
        return {
          state: request.operation === 'refresh-direct' ? 'direct-refreshed' : 'direct-revoked',
          generation: record.binding.generation,
        };
      }
      if (request.operation === 'connect') {
        // A delayed recovery must never undo a later prepare, retire or connect.
        if (request.restoredOnly && (!this.deps.enforcement || !this.restored.has(record)))
          throw new ProjectEgressHostRefusal(
            'direct_enforcement_not_ready',
            'No restored transport',
          );
        await this.prepare(record);
        const transport = await this.connect(record);
        if (!transport) throw new Error('Both transport roles must be running');
        if (record.allocationExpiresAt !== undefined) {
          delete record.allocationExpiresAt;
          try {
            await this.save();
          } catch (error) {
            await this.deny(record);
            throw error;
          }
        }
        return {
          state: 'connected',
          generation: record.binding.generation,
          relayAddress: transport.relay.address,
          ...(this.deps.enforcement?.directAuthority(record.binding)
            ? { directAuthority: true }
            : {}),
        };
      }
      // Revoke even when a changed role/image fails the first validation.
      await this.deny(record);
      const prior = record.containers[request.role];
      if (
        (prior !== undefined && prior !== request.containerId) ||
        this.state.records.some((other) =>
          Object.entries(other.containers).some(
            ([role, id]) =>
              id === request.containerId && (other !== record || role !== request.role),
          ),
        )
      )
        throw new Error('Container identity already reserved');
      await this.deps.inspectContainer(record.binding, request.containerId, request.role);
      record.containers[request.role] = request.containerId;
      await this.save();
      await this.prepare(record);
      // This inspection and Docker start share the same serialized generation operation.
      await this.deps.inspectContainer(record.binding, request.containerId, request.role);
      let transport: EgressTransport | undefined;
      try {
        await this.deps.startContainer(request.containerId);
        await this.deps.inspectContainer(record.binding, request.containerId, request.role);
        await this.deps.inspectNetwork(record.binding, containerIds(record));
        transport = await this.connect(record);
        if (transport && record.allocationExpiresAt !== undefined) {
          delete record.allocationExpiresAt;
          await this.save();
        }
      } catch (error) {
        const containment = await Promise.allSettled([
          Promise.resolve().then(() => this.deny(record)),
          Promise.resolve().then(() => this.deps.stopContainer(request.containerId)),
        ]);
        throw new ProjectEgressStartError(
          error,
          containment.flatMap((result) =>
            result.status === 'rejected' ? [result.reason as unknown] : [],
          ),
        );
      }
      if (transport)
        return {
          state: 'started-connected',
          generation: record.binding.generation,
          relayAddress: transport.relay.address,
          ...(this.deps.enforcement?.directAuthority(record.binding)
            ? { directAuthority: true }
            : {}),
        };
      return { state: 'started-denied', generation: record.binding.generation };
    });
  }
  /** Container IDs Docker reports absent, or undefined when nothing is confirmed removed. */
  private async removedParts(record: RecordState): Promise<Set<string> | undefined> {
    const absent = new Set<string>();
    let removed = false;
    try {
      for (const id of containerIds(record))
        if ((await this.deps.objectAbsent?.('container', id)) === true) {
          absent.add(id);
          removed = true;
        }
      if ((await this.deps.objectAbsent?.('network', record.binding.networkId)) === true)
        removed = true;
    } catch {
      // An unanswered check proves nothing; the original mismatch stands.
      return undefined;
    }
    return removed ? absent : undefined;
  }
  private async deny(record: RecordState): Promise<void> {
    this.restored.delete(record);
    this.transports.delete(key(record.binding));
    try {
      await this.deps.apply(
        projectEgressBootstrapRules([...this.transports.values()]) +
          projectEgressStartupRules(record.binding),
      );
      await this.deps.enforcement?.deny(record.binding);
    } catch (error) {
      this.requireRestart('deny_transport', error);
      const stopped = await Promise.allSettled(
        containerIds(record).map((id) => this.deps.stopContainer(id)),
      );
      throw new AggregateError(
        [error, ...stopped.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []))],
        'Transport revocation failed; containment attempted',
        { cause: error },
      );
    }
  }
  private async connect(record: RecordState): Promise<EgressTransport | undefined> {
    const { sandbox, relay } = record.containers;
    if (!sandbox || !relay || !this.deps.inspectTransport) return undefined;
    for (const role of ['sandbox', 'relay'] as const)
      await this.deps.inspectContainer(record.binding, record.containers[role]!, role);
    await this.deps.inspectNetwork(record.binding, containerIds(record));
    const transport = await this.deps.inspectTransport(record.binding, { sandbox, relay });
    if (!transport) return undefined;
    const admission: {
      binding: ProjectEgressNetworkBinding;
      transport: EgressTransport;
      flowLabel: string;
      direct?: EgressDirectCorridor;
    } = {
      binding: record.binding,
      transport,
      flowLabel: randomBytes(16).toString('hex'),
    };
    try {
      if (this.deps.enforcement)
        admission.direct = await this.deps.enforcement.connect(
          record.binding,
          { sandbox, relay },
          admission,
        );
      const next = [...this.transports.values(), admission];
      await this.deps.apply(
        projectEgressBootstrapRules(next) + projectEgressStartupRules(record.binding, admission),
      );
      // Fail closed if an endpoint changed while the kernel transaction was installed.
      const confirmed = await this.deps.inspectTransport(record.binding, { sandbox, relay });
      if (JSON.stringify(confirmed) !== JSON.stringify(transport))
        throw new Error('Transport endpoint changed during admission');
      this.transports.set(key(record.binding), admission);
      return transport;
    } catch (error) {
      await this.deny(record);
      throw error;
    }
  }
  private async prepare(record: RecordState): Promise<void> {
    // Even an unexpected attachment is fenced before reporting a mismatch.
    await this.deny(record);
    await this.deps.inspectNetwork(record.binding, containerIds(record));
  }
}
