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
 * it gets. Throws when a secret has no delivery, since the Safe would refuse the start.
 */
export function managedDevServerApprovalRequest(
  run: ManagedDevServerRun,
  bindings: readonly ManagedDevServerSecretBinding[],
  delivery: readonly SecretDeliveryEntry[],
): ManagedDevServerApprovalRequest {
  const how = new Map(delivery.map((entry) => [entry.reference, entry]));
  return {
    serverId: run.serverId,
    command: run.command,
    workdir: run.workdir,
    secretBindings: normalizeManagedDevServerSecretBindings(bindings).map(
      ({ secretAlias, env }) => {
        const entry = how.get(secretAlias);
        if (entry === undefined) throw new TypeError(`no delivery for ${secretAlias}`);
        return entry.delivery === 'placeholder'
          ? { secretAlias, env, delivery: 'placeholder', destinations: [...entry.destinations] }
          : { secretAlias, env, delivery: 'plaintext' };
      },
    ),
  };
}

export type ManagedDevServerDeviceApproval = ReturnType<
  typeof createManagedDevServerDeviceApproval
>;

export function createManagedDevServerDeviceApproval(
  deps: Omit<SignedSecretApprovalDeps, 'store'> & {
    store: Pick<EventStore, 'safeSecrets' | 'managedDevServers'>;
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
        delivery ?? [],
      );
      const result = await decide(projectId, request, approval);
      if (!result.ok) throw new ManagedDevServerError(result.error, result.status);
    },

    /**
     * The stored statement a start hands to the Safe, or undefined for a start without
     * protected secrets. Throws, and drops a statement that can no longer be used, when
     * the start needs a new approval.
     */
    async forStart(
      projectId: string,
      request: ManagedDevServerApprovalRequest,
    ): Promise<DeviceSignedApproval | undefined> {
      let card: SecretApprovalCard | undefined;
      try {
        card = await secretApprovalCard(deps, projectId, MANAGED_DEV_SERVER_APPROVAL, request);
      } catch {
        // Unknown protection: the Safe refuses an unsigned use of a protected secret.
        return undefined;
      }
      if (card === undefined || !secretApprovalNeedsDevice(card)) return undefined;
      const approval = await stored(request.serverId);
      if (approval === undefined)
        throw new ManagedDevServerApprovalNeededError(
          'Approve this server in the Verity app on your approval device. No server was started.',
        );
      const result = await decide(projectId, request, approval);
      if (result.ok) return approval;
      await deps.store.managedDevServers.clearDeviceApproval(
        request.serverId,
        approval.statement.approvalId,
      );
      throw new ManagedDevServerApprovalNeededError(
        Date.parse(approval.statement.expiresAt) <= now()
          ? 'The approval for its protected secrets expired. Approve again. No server was started.'
          : 'The approval for its protected secrets no longer matches this server. Approve ' +
              'again. No server was started.',
      );
    },

    /** Drops a statement the Safe refused, so the next start asks for a new one. */
    async refused(serverId: string, approval: DeviceSignedApproval): Promise<never> {
      await deps.store.managedDevServers.clearDeviceApproval(
        serverId,
        approval.statement.approvalId,
      );
      throw new ManagedDevServerApprovalNeededError(
        'The Secret Safe no longer accepts the approval for its protected secrets. Approve ' +
          'again. No server was started.',
      );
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
      let request: ManagedDevServerApprovalRequest;
      try {
        request = managedDevServerApprovalRequest(
          { serverId, command: seen.command, workdir: seen.workdir },
          seen.secretBindings ?? [],
          delivery ?? [],
        );
        card = await secretApprovalCard(deps, projectId, MANAGED_DEV_SERVER_APPROVAL, request);
      } catch {
        return undefined;
      }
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
    },
  };
}
