import {
  canonicalJson,
  deviceSignedApprovalSchema,
  emergencyStopRequestSchema,
  emergencyStopStateSchema,
  sha256HexSchema,
  safeCanaryCursorSchema as canaryCursorSchema,
  safeQueuedCanaryIncidentSchema as queuedCanarySchema,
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
import {
  listCanaryAlerts,
  restoreCanaryAlerts,
  publishCanaryAlerts,
  updateCanaryDelivery,
} from './safe-canary-outbox.js';
import type { SafeKeyring } from './safe-keyring.js';
import type { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';

export interface ApprovalContext {
  approvalStatePath: string | undefined;
  keyring: SafeKeyring | undefined;
  placeholders?: (() => SecretPlaceholderRegistry | undefined) | undefined;
  stopFence?: EmergencyUseFence;
}

interface EmergencyUseFence {
  assertUninterrupted(projectIds: readonly string[]): void;
  stopped(projects: ReadonlySet<string>): void;
}

/** All connections in one Safe share stop revisions; a restart ends those connections. */
export function createEmergencyUseFences() {
  let revision = 0;
  const changedAt = new Map<string, number>();
  return {
    capture(): EmergencyUseFence {
      const initial = revision;
      return {
        assertUninterrupted(projectIds) {
          if (projectIds.some((projectId) => (changedAt.get(projectId) ?? 0) > initial)) {
            throw new SafeApprovalRefusedError('project-stopped');
          }
        },
        stopped(projects) {
          revision += 1;
          for (const project of projects) changedAt.set(project, revision);
        },
      };
    },
  };
}

function stopDeliveries(context: ApprovalContext, projects: ReadonlySet<string>): void {
  context.stopFence?.stopped(projects);
  context.placeholders?.()?.revokeProjects(projects);
}

export function approvalTransaction<T>(
  context: ApprovalContext,
  prepare: Parameters<typeof transactSafeApproval<T>>[2],
  alertsOnly = false,
): Promise<T> {
  const { approvalStatePath, keyring } = context;
  if (approvalStatePath === undefined || keyring === undefined) {
    throw new SafeApprovalRefusedError('unavailable');
  }
  return transactSafeApproval(
    approvalStatePath,
    safeApprovalFingerprint(keyring.importKey.publicKey),
    prepare,
    alertsOnly,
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

function updateEmergency(
  state: SafeApprovalState,
  stops: EmergencyStopState[],
  incidents: SafeCanaryIncident[] = [],
): NonNullable<SafeApprovalState['emergency']> {
  const projects = new Set(stops.map(({ projectId }) => projectId));
  const recent = [...(state.emergency?.recent ?? []), ...incidents].slice(-64);
  const total = (state.emergency?.total ?? 0) + incidents.length;
  return {
    stops: [
      ...(state.emergency?.stops ?? []).filter(({ projectId }) => !projects.has(projectId)),
      ...stops,
    ],
    recent,
    total,
    pending: state.emergency?.pending ?? [],
  };
}

type UseSecret = { id: string; projectId: string };

function canariesAmong(state: SafeApprovalState, secrets: readonly UseSecret[]) {
  const canaries = new Map<string, UseSecret>();
  for (const secret of secrets) {
    const { id, projectId } = secret;
    if (secretProtection(state, { secretId: id, projectId })?.protection === 'canary') {
      canaries.set(JSON.stringify([projectId, id]), secret);
    }
  }
  return [...canaries.values()];
}

/** Stops every project a canary touches and queues its alerts, in one commit. */
function tripCanaries<T>(
  context: ApprovalContext,
  path: string,
  state: SafeApprovalState,
  usedInProjectId: string,
  canaries: readonly UseSecret[],
  result: T,
) {
  const at = new Date().toISOString();
  const stops = new Map<string, EmergencyStopState>();
  const incidents: SafeCanaryIncident[] = [];
  for (const canary of canaries) {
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
  const emergency = updateEmergency(state, [...stops.values()], incidents);
  const previous = emergency.total - incidents.length;
  // Preserve every recent incident through publication crashes. When
  // unpublished entries roll out of the audit window, retain the newest
  // outstanding event for any project without a newer one in that window.
  const auditFloor = emergency.total - emergency.recent.length + 1;
  const unpublished = [
    ...emergency.pending,
    ...incidents.map((incident, index) => ({ ...incident, cursor: previous + index + 1 })),
  ];
  const recent = unpublished.filter(({ cursor }) => cursor >= auditFloor);
  const recentProjects = new Set(recent.map(({ projectId }) => projectId));
  const older = new Map(
    unpublished
      .filter(({ cursor, projectId }) => cursor < auditFloor && !recentProjects.has(projectId))
      .map((incident) => [incident.projectId, incident]),
  );
  emergency.pending = [...older.values(), ...recent];
  return {
    result,
    emergency,
    stopCommit: true as const,
    afterCommit: async () => {
      stopDeliveries(context, new Set(stops.keys()));
      try {
        await publishCanaryAlerts(
          path,
          previous,
          incidents,
          state.emergency?.pending.map(({ cursor }) => cursor),
        );
      } catch {
        // The committed incident log can restore the alerts when the outbox recovers.
        console.error('verity-agent-gateway: could not publish Secret Safe canary alerts');
      }
    },
  };
}

export async function transactSecretUse<T>(
  context: ApprovalContext,
  usedInProjectId: string,
  secrets: readonly UseSecret[],
  prepare: Parameters<typeof transactSafeApproval<T>>[2],
): Promise<T> {
  const path = context.approvalStatePath;
  if (path === undefined) throw new SafeApprovalRefusedError('unavailable');
  const result = await approvalTransaction<{ allowed: true; value: T } | { allowed: false }>(
    context,
    async (state) => {
      const canaries = canariesAmong(state, secrets);
      if (canaries.length === 0) {
        const projects = [usedInProjectId, ...secrets.map(({ projectId }) => projectId)];
        assertProjectsRunning(state, projects);
        context.stopFence?.assertUninterrupted(projects);
        const transaction = await prepare(state);
        return { ...transaction, result: { allowed: true as const, value: transaction.result } };
      }
      return tripCanaries(context, path, state, usedInProjectId, canaries, {
        allowed: false as const,
      });
    },
  );
  if (!result.allowed) throw new SafeApprovalRefusedError('canary-triggered');
  return result.value;
}

/**
 * An agent asked for these secrets. When one is a canary, trip it right away, before
 * anyone is asked to approve the request, and release nothing (ADR 0038). Otherwise
 * nothing changes: whether the use is allowed is decided when it is approved.
 */
async function attemptSecretUse(
  context: ApprovalContext,
  path: string,
  usedInProjectId: string,
  secrets: readonly UseSecret[],
): Promise<boolean> {
  return approvalTransaction(context, (state) => {
    const canaries = canariesAmong(state, secrets);
    if (canaries.length === 0) return { result: false };
    return tripCanaries(context, path, state, usedInProjectId, canaries, true);
  });
}

export function requiresEmergencyState(context: ApprovalContext): boolean {
  if (context.approvalStatePath === undefined) return false;
  if (context.keyring === undefined) throw new SafeApprovalRefusedError('unavailable');
  return true;
}

export async function assertEmergencyUse(
  context: ApprovalContext,
  usedInProjectId: string,
  secrets: readonly UseSecret[],
): Promise<void> {
  if (!requiresEmergencyState(context)) return;
  await transactSecretUse(context, usedInProjectId, secrets, () => ({ result: undefined }));
}

/** More than one request names: a command, a dev server or an HTTP call. */
const ATTEMPT_SECRETS_MAX = 256;
const incidentKey = queuedCanarySchema.pick({ projectId: true, sequence: true, cursor: true });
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
    .object({
      action: z.literal('incidents'),
      after: canaryCursorSchema.optional(),
      through: canaryCursorSchema.optional(),
    })
    .strict(),
  incidentKey.extend({ action: z.literal('delivered'), device: sha256HexSchema }),
  incidentKey.extend({
    action: z.literal('delivery-status'),
    devices: z.array(sha256HexSchema).max(128),
  }),
  incidentKey.extend({ action: z.literal('acknowledge') }),
  z
    .object({
      action: z.literal('attempt'),
      projectId: secretContractIdSchema,
      secrets: z
        .array(z.object({ id: secretContractIdSchema, projectId: secretContractIdSchema }).strict())
        .min(1)
        .max(ATTEMPT_SECRETS_MAX),
    })
    .strict(),
]);
const frameSchema = z
  .object({ type: z.literal('emergency-stop'), request: requestSchema })
  .strict();
export const emergencyAnswerSchema = z
  .object({
    type: z.literal('emergency-stop'),
    state: emergencyStopStateSchema.optional(),
    incidents: z.array(queuedCanarySchema).optional(),
    through: canaryCursorSchema.optional(),
    nextAfter: canaryCursorSchema.optional(),
    delivered: z.array(sha256HexSchema).max(128).optional(),
    checkpointed: z.boolean().optional(),
    /** For `attempt`: whether a canary was among the secrets, and tripped. */
    triggered: z.boolean().optional(),
  })
  .strict();
export type SafeEmergencyRequest = z.input<typeof requestSchema>;

export async function answerEmergencyFrame(input: unknown, context: ApprovalContext) {
  const parsed = frameSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const { request } = parsed.data;
  const path = context.approvalStatePath;
  if (path === undefined) throw new SafeApprovalRefusedError('unavailable');
  if (request.action === 'attempt') {
    const triggered = await attemptSecretUse(context, path, request.projectId, request.secrets);
    return { type: 'emergency-stop' as const, triggered };
  }
  if (request.action === 'incidents') {
    const snapshot = await approvalTransaction(
      context,
      async (state) => {
        const emergency = state.emergency;
        const total = emergency?.total ?? 0;
        const through = Math.min(request.through ?? total, total);
        const recentFloor = total - (emergency?.recent.length ?? 0) + 1;
        if (emergency === undefined || emergency.recent.length === 0) {
          return { result: { through, recentFloor, unstaged: [], recent: [] } };
        }
        const pending = await restoreCanaryAlerts(path, emergency);
        const result = {
          through,
          recentFloor,
          unstaged: pending.map(({ cursor }) => cursor),
          recent: emergency.recent,
        };
        if (pending.length === emergency.pending.length) return { result };
        return { result, emergency: { ...emergency, pending } };
      },
      true,
    );
    const { through, unstaged, recentFloor, recent } = snapshot;
    const expectedAlerts = new Map(
      recent.map((incident, index) => {
        const cursor = recentFloor + index;
        return [cursor, { ...incident, cursor }] as const;
      }),
    );
    const page = await listCanaryAlerts(
      path,
      request.after ?? 0,
      through,
      new Set(unstaged),
      recentFloor,
      expectedAlerts,
    );
    return { type: 'emergency-stop' as const, through, ...page };
  }
  const result = await approvalTransaction<Omit<z.infer<typeof emergencyAnswerSchema>, 'type'>>(
    context,
    async (state) => {
      const total = state.emergency?.total ?? 0;
      if (
        request.action === 'acknowledge' ||
        request.action === 'delivered' ||
        request.action === 'delivery-status'
      ) {
        const cursorIsPending =
          state.emergency?.pending.some(({ cursor }) => cursor === request.cursor) === true;
        if (cursorIsPending) throw new SafeApprovalRefusedError('unavailable');
        return { result: await updateCanaryDelivery(path, total, request) };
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
          stopCommit: true,
          afterCommit: () => stopDeliveries(context, new Set([request.projectId])),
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
    request.action === 'acknowledge' ||
      request.action === 'delivered' ||
      request.action === 'delivery-status',
  );
  return { type: 'emergency-stop' as const, ...result };
}
