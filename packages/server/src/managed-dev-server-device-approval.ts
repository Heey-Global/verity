import {
  deviceSignedApprovalSchema,
  secretApprovalNeedsDevice,
  type DeviceSignedApproval,
  type ManagedDevServerApprovalRequest,
  type SecretApprovalCard,
} from '@verity/secret-contracts';
import {
  normalizeManagedDevServerSecretBindings,
  type EventStore,
  type ManagedDevServerSecretBinding,
} from '@verity/store';

import { ManagedDevServerError } from './managed-dev-server-error.js';
import { CANARY_TRIPPED_MESSAGE, tripCardCanaries, type TripCanaries } from './safe-canary-trip.js';
import type { SecretDeliveryEntry } from './secret-run-delivery.js';
import {
  MANAGED_DEV_SERVER_APPROVAL,
  checkSignedDecision,
  secretApprovalCard,
  type SignedSecretApprovalDeps,
} from './signed-secret-approvals.js';

/**
 * Device-signed approvals of managed dev servers with protected secrets (ADR 0038).
 *
 * One approval covers starts and restarts of the same server until its signed end, at most
 * 12 hours: the Server keeps the statement with the approval, and every start hands it to
 * the Safe, which checks it again and refuses it once anything it names has changed. The
 * Server refuses early what the Safe would refuse anyway, so a start that cannot succeed
 * asks for a new approval instead of failing in the Safe.
 */

/** A start that needs a new device approval; its message is shown on the server. */
export class ManagedDevServerApprovalNeededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManagedDevServerApprovalNeededError';
  }
}

/** What a run executes, as the statement names it. */
export interface ManagedDevServerRun {
  serverId: string;
  command: string;
  workdir: string;
}

/**
 * The request a `dev-server` statement signs: the run and each secret with the delivery
 * it gets. Undefined when a secret's delivery is unknown: nothing can be signed for it,
 * and the Safe refuses an unsigned use of a protected secret on its own.
 */
export function managedDevServerApprovalRequest(
  run: ManagedDevServerRun,
  bindings: readonly ManagedDevServerSecretBinding[],
  delivery: readonly SecretDeliveryEntry[] | undefined,
): ManagedDevServerApprovalRequest | undefined {
  const how = new Map((delivery ?? []).map((entry) => [entry.reference, entry]));
  const secretBindings: ManagedDevServerApprovalRequest['secretBindings'] = [];
  for (const { secretAlias, env } of normalizeManagedDevServerSecretBindings(bindings)) {
    const entry = how.get(secretAlias);
    if (entry === undefined) return undefined;
    secretBindings.push(
      entry.delivery === 'placeholder'
        ? { secretAlias, env, delivery: 'placeholder', destinations: [...entry.destinations] }
        : { secretAlias, env, delivery: 'plaintext' },
    );
  }
  return { serverId: run.serverId, command: run.command, workdir: run.workdir, secretBindings };
}

/** Refusals that end a statement for good; a busy Safe or a skewed clock do not. */
const SPENDING_REFUSALS: ReadonlySet<string> = new Set([
  'wrong-safe',
  'wrong-kind',
  'expired',
  'replayed',
  'unknown-device',
  'bad-key',
  'bad-signature',
  'approval-required',
  'not-registered',
  'malformed',
]);

/** Whether the Safe's refusal means the stored statement can never be used again. */
export function approvalSpent(reason: string): boolean {
  return SPENDING_REFUSALS.has(reason);
}

export type ManagedDevServerDeviceApproval = ReturnType<
  typeof createManagedDevServerDeviceApproval
>;

export function createManagedDevServerDeviceApproval(
  deps: Omit<SignedSecretApprovalDeps, 'store'> & {
    store: Pick<EventStore, 'safeSecrets' | 'managedDevServers'>;
    /** Trips a trap secret a start names in the Safe (ADR 0038). */
    tripCanaries?: TripCanaries | undefined;
  },
) {
  const now = deps.now ?? Date.now;
  const stored = async (serverId: string) => {
    const parsed = deviceSignedApprovalSchema.safeParse(
      await deps.store.managedDevServers.approvedDeviceApproval(serverId),
    );
    return parsed.success && parsed.data.statement.kind === 'dev-server' ? parsed.data : undefined;
  };
  const decide = (
    projectId: string,
    request: ManagedDevServerApprovalRequest,
    approval: DeviceSignedApproval | undefined,
  ) =>
    checkSignedDecision(deps, {
      projectId,
      toolName: MANAGED_DEV_SERVER_APPROVAL,
      request,
      approval,
      scope: undefined,
      edited: false,
    });

  return {
    /**
     * Whether an approval may be stored with the configuration it approves. Throws, with
     * the reason, when a protected secret lacks a statement for exactly this request.
     */
    async check(
      projectId: string,
      serverId: string,
      seen: {
        command: string;
        workdir: string;
        secretBindings?: readonly ManagedDevServerSecretBinding[] | undefined;
      },
      delivery: readonly SecretDeliveryEntry[] | undefined,
      approval: DeviceSignedApproval | undefined,
    ): Promise<void> {
      const request = managedDevServerApprovalRequest(
        { serverId, command: seen.command, workdir: seen.workdir },
        seen.secretBindings ?? [],
        delivery,
      );
      if (request === undefined) {
        if (approval === undefined) return;
        throw new ManagedDevServerError(
          'Could not read where this server’s secrets go. Try again. Nothing was approved.',
          409,
        );
      }
      const result = await decide(projectId, request, approval);
      if (!result.ok) throw new ManagedDevServerError(result.error, result.status);
    },

    /**
     * The stored statement a start hands to the Safe, or undefined for a start without
     * protected secrets. Throws when the start needs a new approval, and drops a stored
     * statement once it has expired. One that names another configuration stays: a
     * recovery runs what last ran, and the statement may approve the current entry.
     */
    async forStart(
      projectId: string,
      request: ManagedDevServerApprovalRequest,
    ): Promise<DeviceSignedApproval | undefined> {
      let card: SecretApprovalCard | undefined;
      try {
        card = await secretApprovalCard(deps, projectId, MANAGED_DEV_SERVER_APPROVAL, request);
      } catch {
        // Unknown protection: the Safe refuses an unsigned use of a protected secret. A
        // server approved on a device is protected, so say what actually went wrong.
        if ((await stored(request.serverId)) === undefined) return undefined;
        throw new ManagedDevServerApprovalNeededError(
          'Could not read whether its secrets are protected right now. Try again. No server ' +
            'was started.',
        );
      }
      // A server bound to a trap is never started, and the attempt stops the project.
      if (await tripCardCanaries(deps.tripCanaries, projectId, card))
        throw new ManagedDevServerApprovalNeededError(
          `${CANARY_TRIPPED_MESSAGE.replace(/^Nothing ran\. /u, '')} No server was started.`,
        );
      if (card === undefined || !secretApprovalNeedsDevice(card)) return undefined;
      const approval = await stored(request.serverId);
      if (approval === undefined)
        throw new ManagedDevServerApprovalNeededError(
          'Approve this server in the Verity app on your approval device. No server was started.',
        );
      let result: Awaited<ReturnType<typeof decide>>;
      try {
        result = await decide(projectId, request, approval);
      } catch {
        throw new ManagedDevServerApprovalNeededError(
          'Could not check the approval for its protected secrets right now. Try again. No ' +
            'server was started.',
        );
      }
      if (result.ok) return approval;
      if (Date.parse(approval.statement.expiresAt) <= now()) {
        await deps.store.managedDevServers.clearDeviceApproval(
          request.serverId,
          approval.statement.approvalId,
        );
        throw new ManagedDevServerApprovalNeededError(
          'The approval for its protected secrets expired. Approve again. No server was started.',
        );
      }
      throw new ManagedDevServerApprovalNeededError(
        result.code === 'device_approval_clock' || result.code === 'secret_protection_unknown'
          ? `${result.error.replace(/ Nothing ran\.$/u, '')} No server was started.`
          : 'The approval for its protected secrets does not cover what this start runs. ' +
              'Approve again. No server was started.',
      );
    },

    /** Drops a statement the Safe refused for good, so the next start asks for a new
     *  one. Never throws: the start reports the Safe's reason either way. */
    async refused(serverId: string, approval: DeviceSignedApproval): Promise<void> {
      try {
        await deps.store.managedDevServers.clearDeviceApproval(
          serverId,
          approval.statement.approvalId,
        );
      } catch {
        // Kept, it is refused again at the next start and dropped then.
      }
    },

    /**
     * What the app shows about a server's device approval: whether its secrets need one,
     * the card it signs from, and until when the stored one covers its starts.
     */
    async view(
      projectId: string,
      serverId: string,
      seen: {
        command: string;
        workdir: string;
        secretBindings?: readonly ManagedDevServerSecretBinding[] | undefined;
      },
      delivery: readonly SecretDeliveryEntry[] | undefined,
    ): Promise<
      { secretApproval: SecretApprovalCard; deviceApprovalExpiresAt: string | null } | undefined
    > {
      let card: SecretApprovalCard | undefined;
      // Only what the app adds to the list; a failure here must not fail the list itself.
      try {
        const request = managedDevServerApprovalRequest(
          { serverId, command: seen.command, workdir: seen.workdir },
          seen.secretBindings ?? [],
          delivery,
        );
        if (request === undefined) return undefined;
        card = await secretApprovalCard(deps, projectId, MANAGED_DEV_SERVER_APPROVAL, request);
        if (card === undefined) return undefined;
        const approval = await stored(request.serverId);
        const usable =
          approval !== undefined &&
          Date.parse(approval.statement.expiresAt) > now() &&
          (await decide(projectId, request, approval)).ok;
        return {
          secretApproval: card,
          deviceApprovalExpiresAt: usable ? approval.statement.expiresAt : null,
        };
      } catch {
        return undefined;
      }
    },
  };
}
