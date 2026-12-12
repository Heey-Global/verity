import type { EventStore, ManagedDevServerInstanceRecord, ProjectRecord } from '@verity/store';

import type { BrokeredHttpProjectBinding } from './brokered-http-tool.js';
import type { ManagedDevServerRuntime } from './managed-dev-server-options.js';
import type { SecretDestinationPolicy } from './secret-destination-policy.js';
import type { SecretPlaceholderIssue } from '@verity/secret-contracts';
import { ManagedDevServerApprovalNeededError } from './managed-dev-server-device-approval.js';
import type {
  createSecretPlaceholders,
  SecretPlaceholderDelivery,
  SecretPlaceholderDeliverInput,
} from './trusted-cli-placeholders.js';

/**
 * Placeholders of managed dev servers (ADR 0036). A server whose secrets have destinations
 * receives placeholders instead of values. They stay valid while the server runs: the
 * Server renews them, revokes them as soon as the server is stopped, and lets them end at
 * the next renewal once the server is no longer running for any other reason, such as a
 * crash. If the Server itself is gone, they expire within their 15-minute lifetime.
 *
 * Nothing about them is stored. After a Server restart, a running server whose secrets
 * have destinations is restarted with fresh placeholders, see {@link restartDue}.
 */
const RESTART_DUE_INTERVAL_MS = 10 * 60_000;

export type ManagedDevServerPlaceholders = ReturnType<typeof createManagedDevServerPlaceholders>;

interface DeliverInput {
  projectId: string;
  instanceId: string;
  /** Who started the server; null for the project's original sandbox user. */
  startedBy: string | null;
  bindings: readonly BrokeredHttpProjectBinding[];
  references: readonly string[];
}

export function createManagedDevServerPlaceholders(deps: {
  placeholders: Pick<ReturnType<typeof createSecretPlaceholders>, 'deliver'> &
    Partial<Pick<ReturnType<typeof createSecretPlaceholders>, 'prepare'>>;
  destinations: Pick<SecretDestinationPolicy, 'destinationsOf'>;
  store: Pick<EventStore, 'managedDevServers'>;
  /** SHA-256 of the egress client certificate of the sandbox a server started by
   *  `userId` runs in; undefined when it has none. */
  peerFingerprint(projectId: string, userId: string | null): Promise<string | undefined>;
  getProjectBindings(projectId: string): Promise<readonly BrokeredHttpProjectBinding[]>;
  now?: () => number;
}) {
  const held = new Map<string, SecretPlaceholderDelivery>();
  const now = deps.now ?? Date.now;
  /** When each instance last asked for placeholders, so a restart that keeps ending
   *  without them cannot turn into a restart on every pass. */
  const lastDelivered = new Map<string, number>();
  /** The runtime this module guards, for its capability check. */
  let guarded: ManagedDevServerRuntime | undefined;
  /** What the next start of each instance received, until that start consumes it. */
  const launching = new Map<string, SecretPlaceholderDelivery>();

  const release = async (instanceId: string): Promise<void> => {
    const delivery = held.get(instanceId);
    held.delete(instanceId);
    await delivery?.release();
  };

  /** Whether the instance should still be running. Unknown counts as running: a store
   *  outage must not end a live server's placeholders. */
  const running = async (instanceId: string): Promise<boolean> => {
    try {
      const instance = await deps.store.managedDevServers.getInstance(instanceId);
      return (
        instance !== undefined &&
        instance.desired === 'running' &&
        (instance.state === 'running' || instance.state === 'starting')
      );
    } catch {
      return true;
    }
  };

  /** Revokes the previous run's placeholders and describes this start's, with the
   *  callbacks that end them once the start is no longer the one this module holds. */
  const begin = async (input: DeliverInput) => {
    await release(input.instanceId);
    launching.delete(input.instanceId);
    lastDelivered.set(input.instanceId, now());
    // Undefined while the placeholders are still being issued: a renewal or refresh can
    // reach these callbacks before `deliver` returns.
    const issued: { delivery?: SecretPlaceholderDelivery } = {};
    const placeholderInput: SecretPlaceholderDeliverInput = {
      projectId: input.projectId,
      person: { userId: input.startedBy },
      bindings: input.bindings,
      references: input.references,
      purpose: 'dev-server',
      outcome: 'No server was started',
      sandbox: {
        // The broker reports this when the server is launched; an older one refuses
        // the launch there (`DockerProjectRuntime.startManagedServer`).
        supportsPlaceholders: () => Promise.resolve(true),
        peerFingerprint: () => deps.peerFingerprint(input.projectId, input.startedBy),
      },
      // A placeholder the Safe no longer renews leaves the server without it: end the
      // rest too, so the server counts as holding none and is restarted.
      onEnded: () => {
        if (issued.delivery !== undefined && held.get(input.instanceId) === issued.delivery)
          void release(input.instanceId);
      },
      live: async () =>
        issued.delivery === undefined ||
        (held.get(input.instanceId) === issued.delivery && (await running(input.instanceId))),
    };
    const adopt = (delivery: SecretPlaceholderDelivery) => {
      issued.delivery = delivery;
      if (delivery.placeholders.size > 0) {
        held.set(input.instanceId, delivery);
        launching.set(input.instanceId, delivery);
      }
      return delivery;
    };
    return { placeholderInput, adopt };
  };

  return {
    /**
     * Issues the placeholders of one start of `instanceId`, after revoking those of its
     * previous run. Refuses rather than fall back to plaintext.
     */
    async deliver(input: DeliverInput): Promise<SecretPlaceholderDelivery> {
      const { placeholderInput, adopt } = await begin(input);
      return adopt(await deps.placeholders.deliver(placeholderInput));
    },

    /**
     * For a start a registered device signed for (ADR 0038): checks how each secret with
     * destinations goes out, lets `issue` obtain the placeholders from the Safe together
     * with the start's values, and holds them like {@link deliver} does.
     */
    async deliverSigned(
      input: DeliverInput,
      /** Returns each placeholder the Safe issued, with its reference. */
      issue: (
        requests: ReadonlyMap<string, SecretPlaceholderIssue>,
      ) => Promise<readonly (readonly [reference: string, placeholder: string])[]>,
    ): Promise<SecretPlaceholderDelivery> {
      const prepare = deps.placeholders.prepare;
      if (prepare === undefined)
        throw new ManagedDevServerApprovalNeededError(
          'This server cannot start dev servers with protected secrets. No server was started.',
        );
      const { placeholderInput, adopt } = await begin(input);
      const prepared = await prepare(placeholderInput);
      try {
        const issued = await issue(prepared?.requests ?? new Map());
        if (prepared === undefined && issued.length > 0)
          throw new Error('the Safe issued placeholders this start did not ask for');
        for (const [reference, placeholder] of issued) prepared!.hold(reference, placeholder);
        return adopt({
          placeholders: new Map(issued),
          delivered: prepared?.delivered ?? [],
          release: prepared?.release ?? (() => Promise.resolve()),
        });
      } catch (error) {
        await prepared?.release();
        throw error;
      }
    },

    /** Revokes the placeholders of `instanceId`. Never throws. */
    release,

    /**
     * Starts a server holding placeholders behind the Sandbox's egress connector, and
     * revokes its placeholders when it is stopped or does not start.
     */
    guard(runtime: ManagedDevServerRuntime): ManagedDevServerRuntime {
      guarded = runtime;
      return {
        managedServerStatus: (project, id) => runtime.managedServerStatus(project, id),
        supportsManagedPlaceholders: async (project, id) =>
          (await runtime.supportsManagedPlaceholders?.(project, id)) === true,
        managedServerLogs: (project, id, lines) => runtime.managedServerLogs(project, id, lines),
        listListeningProcesses: (project, options) =>
          runtime.listListeningProcesses(project, options),
        async startManagedServer(project, input) {
          // Decided by what this start received, not by what is still held: a server
          // carrying placeholders always starts behind the connector, or not at all.
          // A start without secrets holds no placeholders, whatever an abandoned one left.
          const delivered = input.secrets?.length ? launching.get(input.instanceId) : undefined;
          launching.delete(input.instanceId);
          if (delivered !== undefined && held.get(input.instanceId) !== delivered)
            return {
              ok: false,
              reason:
                "This server's placeholders ended before it started. Start it again. " +
                'No secret value was exposed.',
            };
          const proxied = delivered !== undefined;
          let result: Awaited<ReturnType<ManagedDevServerRuntime['startManagedServer']>>;
          try {
            result = await runtime.startManagedServer(project, {
              ...input,
              ...(proxied ? { egressProxy: true as const } : {}),
            });
          } catch (error) {
            await release(input.instanceId);
            throw error;
          }
          if (!result.ok) await release(input.instanceId);
          return result;
        },
        async stopManagedServer(project, id) {
          try {
            await runtime.stopManagedServer(project, id);
          } finally {
            await release(id);
          }
        },
      };
    },

    /**
     * Whether a running instance must be restarted to receive placeholders: its secrets
     * have destinations, but this Server holds none for it. That is the case after a
     * Server restart, whose renewals were lost with it.
     */
    async restartDue(
      instance: ManagedDevServerInstanceRecord,
      target: ProjectRecord,
    ): Promise<boolean> {
      if (instance.lastRunSecretBindings.length === 0 || held.has(instance.id)) return false;
      // Asked once in the cycle and again when the restart begins: no side effects here.
      if (now() - (lastDelivered.get(instance.id) ?? -Infinity) < RESTART_DUE_INTERVAL_MS)
        return false;
      try {
        const bindings = await deps.getProjectBindings(instance.projectId);
        const references = instance.lastRunSecretBindings.map(({ secretAlias }) => secretAlias);
        const destinations = await deps.destinations.destinationsOf(bindings, references);
        if (![...destinations.values()].some((list) => list.length > 0)) return false;
        // A server that runs on an older Sandbox keeps running as it was: stopping it
        // there would only end in a refused start, until the Sandbox is updated.
        return (await guarded?.supportsManagedPlaceholders?.(target, instance.id)) === true;
      } catch {
        // Unknown is not "restart": the next pass asks again.
        return false;
      }
    },
  };
}
