import {
  canonicalJson,
  deviceSignedApprovalSchema,
  emergencyStopRequestSchema,
  emergencyStopStateSchema,
  safeCanaryIncidentSchema,
  pendingSafeCanaryIncidentSchema,
  sha256HexSchema,
  secretContractIdSchema,
  type EmergencyStopCause,
  type EmergencyStopState,
  type SafeCanaryIncident,
} from '@verity/secret-contracts';
import { z } from 'zod';

import {
  SafeApprovalRefusedError,
  safeApprovalFingerprint,
  secretProtection,
  transactSafeApproval,
  type SafeApprovalState,
} from './safe-approval-devices.js';
import type { SafeKeyring } from './safe-keyring.js';
import type { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';

export interface ApprovalContext {
  approvalStatePath: string | undefined;
  keyring: SafeKeyring | undefined;
  placeholders?: (() => SecretPlaceholderRegistry | undefined) | undefined;
}

export function approvalTransaction<T>(
  context: ApprovalContext,
  prepare: Parameters<typeof transactSafeApproval<T>>[2],
): Promise<T> {
  const { approvalStatePath, keyring } = context;
  if (approvalStatePath === undefined || keyring === undefined) {
    throw new SafeApprovalRefusedError('unavailable');
  }
  return transactSafeApproval(
    approvalStatePath,
    safeApprovalFingerprint(keyring.importKey.publicKey),
    prepare,
  );
}

function projectStop(state: SafeApprovalState, projectId: string): EmergencyStopState {
  return (
    state.emergency?.stops.find((stop) => stop.projectId === projectId) ?? {
      projectId,
      stopped: false,
      lastSequence: 0,
    }
  );
}

export function assertProjectsRunning(
  state: SafeApprovalState,
  projectIds: Iterable<string>,
): void {
  for (const projectId of projectIds) {
    if (projectStop(state, projectId).stopped)
      throw new SafeApprovalRefusedError('project-stopped');
  }
}

function nextStop(
  previous: EmergencyStopState,
  cause: EmergencyStopCause,
  at: string,
): Extract<EmergencyStopState, { stopped: true }> {
  const sequence = (previous.stopped ? previous.sequence : previous.lastSequence) + 1;
  if (!Number.isSafeInteger(sequence)) throw new SafeApprovalRefusedError('busy');
  return { projectId: previous.projectId, stopped: true, sequence, since: at, cause };
}

const MAX_PENDING_PER_PROJECT = 8;
const MAX_DELIVERY_CHECKPOINTS_PER_INCIDENT = 1024;
const MAX_DELIVERY_CHECKPOINTS = 4096;

function queueIncidents(
  previous: NonNullable<SafeApprovalState['emergency']>['pending'],
  incidents: SafeCanaryIncident[],
) {
  const pending = [...previous];
  for (const incident of incidents) {
    const forProject = pending.filter(({ projectId }) => projectId === incident.projectId);
    if (forProject.length < MAX_PENDING_PER_PROJECT) {
      pending.push({ ...incident, attempts: 1 });
      continue;
    }
    // A long push outage must not fill the Safe's stop storage with retries.
    // Keep the new stop number and count every attempt even when one alert covers several.
    const oldest = forProject[0]!;
    pending.splice(pending.indexOf(oldest), 1);
    pending.push({ ...incident, attempts: oldest.attempts + 1 });
  }
  return pending;
}

function updateEmergency(
  state: SafeApprovalState,
  stops: EmergencyStopState[],
  incidents: SafeCanaryIncident[] = [],
): NonNullable<SafeApprovalState['emergency']> {
  const projects = new Set(stops.map(({ projectId }) => projectId));
  return {
    stops: [
      ...(state.emergency?.stops ?? []).filter(({ projectId }) => !projects.has(projectId)),
      ...stops,
    ],
    pending: queueIncidents(state.emergency?.pending ?? [], incidents),
    recent: [...(state.emergency?.recent ?? []), ...incidents].slice(-64),
    total: (state.emergency?.total ?? 0) + incidents.length,
  };
}

type UseSecret = { id: string; projectId: string };

export async function transactSecretUse<T>(
  context: ApprovalContext,
  usedInProjectId: string,
  secrets: readonly UseSecret[],
  prepare: Parameters<typeof transactSafeApproval<T>>[2],
): Promise<T> {
  const result = await approvalTransaction<{ allowed: true; value: T } | { allowed: false }>(
    context,
    (state) => {
      const canaries = new Map<string, UseSecret>();
      for (const secret of secrets) {
        const { id, projectId } = secret;
        if (secretProtection(state, { secretId: id, projectId })?.protection === 'canary') {
          canaries.set(JSON.stringify([projectId, id]), secret);
        }
      }
      if (canaries.size === 0) {
        assertProjectsRunning(state, [
          usedInProjectId,
          ...secrets.map(({ projectId }) => projectId),
        ]);
        const transaction = prepare(state);
        return { ...transaction, result: { allowed: true as const, value: transaction.result } };
      }
      const at = new Date().toISOString();
      const stops = new Map<string, EmergencyStopState>();
      const incidents: SafeCanaryIncident[] = [];
      for (const canary of canaries.values()) {
        const cause = { kind: 'canary', secretId: canary.id } as const;
        for (const projectId of new Set([usedInProjectId, canary.projectId])) {
          const stop = nextStop(stops.get(projectId) ?? projectStop(state, projectId), cause, at);
          stops.set(projectId, stop);
          incidents.push({
            projectId,
            sequence: stop.sequence,
            at,
            secretId: canary.id,
            ownerProjectId: canary.projectId,
            usedInProjectId,
          });
        }
      }
      return {
        result: { allowed: false as const },
        emergency: updateEmergency(state, [...stops.values()], incidents),
        afterCommit: () => context.placeholders?.()?.revokeProjects(new Set(stops.keys())),
      };
    },
  );
  if (!result.allowed) throw new SafeApprovalRefusedError('canary-triggered');
  return result.value;
}

export async function assertEmergencyUse(
  context: ApprovalContext,
  usedInProjectId: string,
  secrets: readonly UseSecret[],
): Promise<void> {
  if (context.approvalStatePath === undefined) return;
  await transactSecretUse(context, usedInProjectId, secrets, () => ({ result: undefined }));
}

const incidentKey = safeCanaryIncidentSchema.pick({ projectId: true, sequence: true });
const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status'), projectId: secretContractIdSchema }).strict(),
  emergencyStopRequestSchema.extend({ action: z.literal('stop') }),
  z
    .object({
      action: z.literal('resume'),
      projectId: secretContractIdSchema,
      approval: deviceSignedApprovalSchema,
    })
    .strict(),
  z
    .object({ action: z.literal('incidents'), offset: z.number().int().nonnegative().optional() })
    .strict(),
  incidentKey.extend({ action: z.literal('delivered'), device: sha256HexSchema }),
  incidentKey.extend({
    action: z.literal('delivery-status'),
    devices: z.array(sha256HexSchema).max(128),
  }),
  incidentKey.extend({ action: z.literal('acknowledge') }),
]);
const frameSchema = z
  .object({ type: z.literal('emergency-stop'), request: requestSchema })
  .strict();
export const emergencyAnswerSchema = z
  .object({
    type: z.literal('emergency-stop'),
    state: emergencyStopStateSchema.optional(),
    incidents: z.array(pendingSafeCanaryIncidentSchema).optional(),
    delivered: z.array(sha256HexSchema).max(128).optional(),
  })
  .strict();
export type SafeEmergencyRequest = z.input<typeof requestSchema>;

export async function answerEmergencyFrame(input: unknown, context: ApprovalContext) {
  const parsed = frameSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const { request } = parsed.data;
  const result = await approvalTransaction<Omit<z.infer<typeof emergencyAnswerSchema>, 'type'>>(
    context,
    (state) => {
      if (request.action === 'incidents') {
        const offset = request.offset ?? 0;
        const incidents =
          state.emergency?.pending
            .slice(offset, offset + 64)
            .map((incident) => pendingSafeCanaryIncidentSchema.strip().parse(incident)) ?? [];
        return { result: { incidents } };
      }
      if (
        request.action === 'acknowledge' ||
        request.action === 'delivered' ||
        request.action === 'delivery-status'
      ) {
        const emergency = state.emergency;
        const incident = emergency?.pending.find(
          ({ projectId, sequence }) =>
            projectId === request.projectId && sequence === request.sequence,
        );
        if (request.action === 'delivery-status') {
          const delivered = new Set(incident?.delivered);
          return {
            result: { delivered: request.devices.filter((device) => delivered.has(device)) },
          };
        }
        if (emergency === undefined || incident === undefined) return { result: {} };
        if (
          request.action === 'delivered' &&
          (incident.delivered?.includes(request.device) === true ||
            (incident.delivered?.length ?? 0) >= MAX_DELIVERY_CHECKPOINTS_PER_INCIDENT ||
            emergency.pending.reduce((total, entry) => total + (entry.delivered?.length ?? 0), 0) >=
              MAX_DELIVERY_CHECKPOINTS)
        )
          return { result: {} };
        const pending =
          request.action === 'acknowledge'
            ? emergency.pending.filter((entry) => entry !== incident)
            : emergency.pending.map((entry) =>
                entry !== incident
                  ? entry
                  : {
                      ...entry,
                      delivered: [...new Set([...(entry.delivered ?? []), request.device])],
                    },
              );
        return { result: {}, emergency: { ...emergency, pending } };
      }
      const previous = projectStop(state, request.projectId);
      if (request.action === 'status') return { result: { state: previous } };
      if (request.action === 'stop') {
        if (previous.stopped) return { result: { state: previous } };
        const next = nextStop(
          previous,
          { kind: 'manual', personId: request.personId },
          new Date().toISOString(),
        );
        return {
          result: { state: next },
          emergency: updateEmergency(state, [next]),
          afterCommit: () => context.placeholders?.()?.revokeProjects(new Set([request.projectId])),
        };
      }
      const { approval } = request;
      const { statement } = approval;
      if (statement.kind !== 'resume') throw new SafeApprovalRefusedError('wrong-kind');
      if (
        !previous.stopped ||
        statement.projectId !== request.projectId ||
        statement.stopSequence !== previous.sequence ||
        canonicalJson(statement.cause) !== canonicalJson(previous.cause)
      ) {
        throw new SafeApprovalRefusedError('malformed');
      }
      const next = {
        projectId: request.projectId,
        stopped: false,
        lastSequence: previous.sequence,
      } as const;
      return { result: { state: next }, emergency: updateEmergency(state, [next]), approval };
    },
  );
  return { type: 'emergency-stop' as const, ...result };
}
