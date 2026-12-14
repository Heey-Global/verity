import {
  brokeredHttpRequestAliases,
  brokeredHttpRequestSchema,
  secretDestinationSchema,
  trustedCliRequestSchema,
  type SecretApprovalCard,
} from '@verity/secret-contracts';
import { secretRunDelivery, type SecretDeliveryEntry } from './secret-run-delivery.js';
import {
  SafeSecretManageRequiredError,
  SecretDestinationLimitError,
  SecretDestinationTargetGoneError,
  type EventStore,
  type SecretDestinationTarget,
} from '@verity/store';
import { z } from 'zod';

import { resolveSecretReference, type ProjectSecretSource } from './doppler-secret-reference.js';
import {
  cardRequest,
  secretApprovalCard,
  type SignedSecretApprovalDeps,
} from './signed-secret-approvals.js';
import type { SecretAuditLog } from './secret-audit-log.js';
import { tripCardCanaries, type TripCanaries } from './safe-canary-trip.js';
import { permissionEvent } from './permission-decision-authority.js';
import { recordSecretDestinationChange } from './secret-destination-routes.js';
import { createSecretDestinationPolicy } from './secret-destination-policy.js';

/**
 * What an approval card shows when a brokered HTTP request uses secrets that have no
 * destination yet (ADR 0036): the host, and the secrets "Remember this destination"
 * would bind to it. The Server writes it into the card's event; a decision reads it
 * back from there, never from the app.
 */
const secretDestinationPresentationSchema = z
  .object({
    /** The project the card's session runs in; the app reads the approver's rights there. */
    projectId: z.string().min(1).max(200),
    host: secretDestinationSchema,
    references: z.array(z.string().min(1).max(200)).min(1).max(16),
  })
  .strict();
export type SecretDestinationPresentation = z.infer<typeof secretDestinationPresentationSchema>;

export function createSecretDestinationApprovals(deps: {
  store: Pick<EventStore, 'secretDestinations' | 'safeSecrets'>;
  getProjectBindings: (projectId: string) => Promise<readonly ProjectSecretSource[]>;
  audit?: Pick<SecretAuditLog, 'append'>;
  /** The Safe's protection state; without it, cards describe no protection (ADR 0038). */
  protectionOf?: SignedSecretApprovalDeps['protectionOf'];
  /** Trips trap secrets in the Safe; without it, a trap is still refused, unrecorded. */
  tripCanaries?: TripCanaries;
}) {
  const policy = createSecretDestinationPolicy(deps.store);
  const { protectionOf } = deps;
  /** Always a value, even undefined, so an agent's field of that name never stays. */
  const secretApproval = async (projectId: string, toolName: string, request: unknown) =>
    protectionOf === undefined
      ? undefined
      : await secretApprovalCard({ ...deps, protectionOf }, projectId, toolName, request).catch(
          () => undefined,
        );

  /** A command's delivery as its approval binds it; undefined when it cannot be read,
   *  in which case the gateway could not bind an approval either. */
  const delivery = async (
    projectId: string,
    request: unknown,
  ): Promise<SecretDeliveryEntry[] | undefined> => {
    const parsed = trustedCliRequestSchema.safeParse(request);
    if (!parsed.success) return undefined;
    try {
      return await secretRunDelivery(policy, await deps.getProjectBindings(projectId), parsed.data);
    } catch {
      return undefined;
    }
  };

  return {
    /**
     * Whether the request reaches for a trap secret, which is then tripped instead of
     * shown on a card (ADR 0038). The caller refuses it with `CANARY_TRIPPED_MESSAGE`.
     */
    tripCanary: async (projectId: string, toolName: string, request: unknown) =>
      tripCardCanaries(
        deps.tripCanaries,
        projectId,
        await secretApproval(projectId, toolName, request),
      ),

    /**
     * The card's destination field, or nothing when every secret already has destinations;
     * for a command, how each of its secrets reaches the program (ADR 0036).
     */
    async presentation(
      projectId: string,
      toolName: string,
      request: unknown,
    ): Promise<{
      secretDestination: SecretDestinationPresentation | undefined;
      secretDelivery?: SecretDeliveryEntry[] | undefined;
      secretApproval?: SecretApprovalCard | undefined;
    }> {
      // Always set, so a field of that name in the agent's input never reaches the card.
      if (toolName === 'verity_secret_run')
        return {
          secretDestination: undefined,
          secretDelivery: await delivery(projectId, request),
          secretApproval: await secretApproval(projectId, toolName, request),
        };
      if (toolName !== 'verity_http_request')
        return { secretDestination: undefined, secretApproval: undefined };
      const approval = { secretApproval: await secretApproval(projectId, toolName, request) };
      const parsed = brokeredHttpRequestSchema.safeParse(request);
      if (!parsed.success) return { secretDestination: undefined, ...approval };
      const host = secretDestinationSchema.safeParse(new URL(parsed.data.url).hostname);
      // An IP address or a single-label host can never become a destination.
      if (!host.success) return { secretDestination: undefined, ...approval };
      const references = brokeredHttpRequestAliases(parsed.data);
      let destinations;
      try {
        destinations = await policy.destinationsOf(
          await deps.getProjectBindings(projectId),
          references,
        );
      } catch {
        // The card still appears, only without the offer; use is checked again at the gateway.
        return { secretDestination: undefined, ...approval };
      }
      const open = references.filter(
        (reference) => (destinations.get(reference) ?? []).length === 0,
      );
      return open.length === 0
        ? { secretDestination: undefined, ...approval }
        : {
            secretDestination: { projectId, host: host.data, references: [...new Set(open)] },
            ...approval,
          };
    },

    delivery,

    /**
     * Stores the card's host as a destination of each secret it named, for the approving
     * person. The store checks Manage in each secret's own project and records every
     * addition; the first refusal stops before the decision is made.
     */
    async remember(input: {
      projectId: string;
      presentation: unknown;
      userId: string;
      /** Only checks that the person may remember it; stores and records nothing. */
      check?: true;
    }): Promise<void> {
      const { projectId, host, references } = secretDestinationPresentationSchema.parse(
        input.presentation,
      );
      // The card's own project, never another one named in its event.
      if (projectId !== input.projectId) throw new Error('destination is for another project');
      const sources = await deps.getProjectBindings(input.projectId);
      const entries = [];
      for (const reference of references) {
        const resolved = resolveSecretReference(sources, reference);
        let target: SecretDestinationTarget;
        let secretId: string | undefined;
        let name = reference;
        if (resolved.builtin !== undefined) {
          // A shared secret's destinations belong to its home project.
          const secret = await deps.store.safeSecrets.getAvailable(
            input.projectId,
            resolved.builtin.secretId,
          );
          if (secret === undefined) throw new Error('secret not found');
          target = { kind: 'builtin', projectId: secret.projectId, secretId: secret.id };
          secretId = secret.id;
          name = secret.name;
        } else {
          target = {
            kind: 'doppler',
            projectId: input.projectId,
            bindingId: resolved.binding.id,
            secretName: resolved.name,
          };
        }
        entries.push({
          target,
          record: recordSecretDestinationChange(deps.audit, input.userId, {
            projectId: target.projectId,
            reference: name,
            ...(secretId === undefined ? {} : { secretId }),
          }),
        });
      }
      // All secrets of the card or none, so a refusal never leaves some remembered.
      await deps.store.secretDestinations.addAll({
        ...(input.check ? { check: true as const } : {}),
        entries,
        destination: host,
        addedBy: input.userId,
      });
    },
  };
}

export type SecretDestinationApprovals = ReturnType<typeof createSecretDestinationApprovals>;

function canonicalOffer(offer: unknown): string | undefined {
  const parsed = secretDestinationPresentationSchema.safeParse(offer);
  return parsed.success
    ? JSON.stringify([parsed.data.projectId, parsed.data.host, [...parsed.data.references].sort()])
    : undefined;
}

/**
 * "Remember this destination" from a pending card: reads the destination the Server
 * wrote into the card's event and stores it for the approving person.
 */
export async function rememberCardDestination(
  deps: {
    approvals: SecretDestinationApprovals;
    store: Pick<EventStore, 'getSession' | 'getEventsBeforeSeq'>;
    /** Only an open card is checked; `save` follows its own allow. */
    isPending: (sessionId: string, toolUseId: string) => boolean;
  },
  userId: string,
  sessionId: string,
  toolUseId: string,
  /** `check` before the decision, on the open card; `save` once the card was allowed. */
  phase: 'check' | 'save',
): Promise<'ok' | 'manage_required' | 'unavailable'> {
  if (phase === 'check' && !deps.isPending(sessionId, toolUseId)) return 'unavailable';
  const session = await deps.store.getSession(sessionId);
  const event = await permissionEvent({ store: deps.store }, sessionId, toolUseId);
  const presentation = (event?.input as { secretDestination?: unknown } | undefined)
    ?.secretDestination;
  if (session?.projectId == null || event?.tool !== 'verity_http_request' || !presentation)
    return 'unavailable';
  // Derived again from the request the card stands for, which is what runs; a stored
  // offer that does not match it is never remembered.
  const request = cardRequest(event.input);
  const current = await deps.approvals.presentation(session.projectId, event.tool, request);
  if (canonicalOffer(current.secretDestination) !== canonicalOffer(presentation))
    return 'unavailable';
  try {
    await deps.approvals.remember({
      projectId: session.projectId,
      presentation,
      userId,
      ...(phase === 'check' ? { check: true as const } : {}),
    });
    return 'ok';
  } catch (error) {
    if (error instanceof SafeSecretManageRequiredError) return 'manage_required';
    // A full or vanished secret cannot take the host; the card stays open.
    if (
      error instanceof SecretDestinationLimitError ||
      error instanceof SecretDestinationTargetGoneError
    )
      return 'unavailable';
    throw error;
  }
}
