import { PermissionDecisionInProgressError, type Conductor } from '@verity/session';
import { viewerId } from './view-state-routes.js';
import type { DockerSessionGrants } from './docker-session-grants.js';
import { snapshotHasPlaintext } from './brokered-doppler-binding.js';
import type { EventStore } from '@verity/store';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { deviceSignedApprovalSchema, type DeviceSignedApproval } from '@verity/secret-contracts';
import { z } from 'zod';

import { sessionParams } from './session-route-schemas.js';
import type { SignedApprovalHold, SignedDecisionCheck } from './signed-secret-approvals.js';

const cancelBody = z.object({ force: z.boolean().optional() }).optional();
const permissionParams = sessionParams.extend({ toolUseId: z.string().min(1) });
const queuedItemParams = sessionParams.extend({ itemId: z.string().min(1) });
const permissionDecisionBody = z.discriminatedUnion('behavior', [
  z.object({
    behavior: z.literal('allow'),
    updatedInput: z.record(z.string(), z.unknown()).optional(),
    scope: z.enum(['once', 'session', 'project', 'forever']).optional(),
    /** Store the card's host as the secret's destination (ADR 0036). */
    rememberDestination: z.literal(true).optional(),
    /** The app showed the card's plaintext warning (ADR 0036). */
    plaintextAcknowledged: z.literal(true).optional(),
    /** Signed on a registered device for a protected secret (ADR 0038). */
    deviceApproval: deviceSignedApprovalSchema.optional(),
  }),
  z.object({ behavior: z.literal('deny'), message: z.string().min(1).optional() }),
]);

export interface SessionControlRouteDeps {
  store: Pick<EventStore, 'getSession'>;
  conductor: Pick<
    Conductor,
    | 'stopSession'
    | 'releaseUnconfirmedTermination'
    | 'decidePermission'
    | 'dequeue'
    | 'secretApprovalSnapshot'
  >;
  cancelMeetingJobs: (sessionId: string) => boolean;
  permissionResolved?: (sessionId: string, toolUseId: string) => void;
  /**
   * "Remember this destination" (ADR 0036). `check` runs before the decision, so a
   * refusal leaves the card open: `manage_required` when the approver lacks Manage,
   * `unavailable` when the card offers no destination. `save` runs once the card was
   * allowed, so a card decided elsewhere never changes a secret's destinations.
   */
  rememberDestination?: (
    request: FastifyRequest,
    sessionId: string,
    toolUseId: string,
    phase: 'check' | 'save',
  ) => Promise<'ok' | 'manage_required' | 'unavailable'>;
  /** Whether the requester may allow this prompt. Denying stays with execute. */
  mayAllowPermission?:
    | ((request: FastifyRequest, sessionId: string, toolUseId: string) => Promise<boolean>)
    | undefined;
  /**
   * Protected secrets (ADR 0038): whether an allow may decide the card, and where its
   * signed statement waits for the run. Absent → no Safe, so no secret is protected.
   */
  signedApprovals?: {
    check(
      sessionId: string,
      toolUseId: string,
      decision: { approval: DeviceSignedApproval | undefined; scope?: string; edited: boolean },
    ): Promise<SignedDecisionCheck>;
    hold: Pick<SignedApprovalHold, 'hold' | 'drop'>;
  };
  /** Where a Docker "Allow for this session" is recorded: read-only access, or exactly the
   *  approved change (ADR 0006 Amendment 2). */
  dockerSessionGrants?: Pick<DockerSessionGrants, 'offered' | 'grant'> | undefined;
  decidePendingLinkedMessage?: (
    sessionId: string,
    toolUseId: string,
    decision: { behavior: 'allow' | 'deny'; updatedInput?: Record<string, unknown> },
    /** The user answering the saved approval; a delivered message runs for them. */
    decidedBy?: { userId: string },
  ) => Promise<boolean>;
}

/** Registers stop, permission-decision, and queued-turn retraction controls. */
export function registerSessionControlRoutes(
  app: FastifyInstance,
  deps: SessionControlRouteDeps,
): void {
  app.post('/sessions/:id/cancel', async (request, reply): Promise<unknown> => {
    const { id } = sessionParams.parse(request.params);
    const body = cancelBody.parse(request.body ?? {});
    const session = await deps.store.getSession(id);
    if (!session) {
      reply.code(404);
      return { error: `session ${id} not found` };
    }
    const meetingCancelled = deps.cancelMeetingJobs(id);
    const { droppedQueued, cancelled } = await deps.conductor.stopSession(id);
    // Force release follows the ordinary stop so queue draining and graceful
    // cancellation always get their chance first.
    const forceReleased =
      body?.force === true ? await deps.conductor.releaseUnconfirmedTermination(id) : false;
    return {
      sessionId: id,
      cancelled: cancelled || meetingCancelled,
      forceReleased,
      droppedQueued,
    };
  });

  app.post('/sessions/:id/permissions/:toolUseId', async (request, reply): Promise<unknown> => {
    const { id, toolUseId } = permissionParams.parse(request.params);
    const body = permissionDecisionBody.parse(request.body);
    const session = await deps.store.getSession(id);
    if (!session) {
      reply.code(404);
      return { error: `session ${id} not found` };
    }
    if (
      body.behavior === 'allow' &&
      deps.mayAllowPermission !== undefined &&
      !(await deps.mayAllowPermission(request, id, toolUseId))
    ) {
      reply.code(403);
      return {
        error: 'You do not have permission for one or more requested secrets or resources.',
      };
    }
    // A request card grants at most this session; standing project rules are managed in the
    // project's settings. An older app offering "30 days" gets an answer, never a wider grant.
    if (body.behavior === 'allow' && (body.scope === 'project' || body.scope === 'forever')) {
      reply.code(409);
      return {
        code: 'scope_unavailable',
        error: 'Update the app to allow this request once or for this session. Nothing ran.',
      };
    }
    // A card that lets a command receive plaintext is allowed only by an app that showed its
    // warning (ADR 0036); live and saved cards alike carry their snapshot.
    if (
      body.behavior === 'allow' &&
      snapshotHasPlaintext(deps.conductor.secretApprovalSnapshot(id, toolUseId))
    ) {
      if (body.plaintextAcknowledged !== true) {
        reply.code(409);
        return {
          code: 'plaintext_update_required',
          error: 'Update the app to allow plaintext. Nothing ran.',
        };
      }
    }
    const deviceApproval = body.behavior === 'allow' ? body.deviceApproval : undefined;
    if (body.behavior === 'allow' && deps.signedApprovals !== undefined) {
      const checked = await deps.signedApprovals.check(id, toolUseId, {
        approval: deviceApproval,
        ...(body.scope === undefined ? {} : { scope: body.scope }),
        edited: body.updatedInput !== undefined,
      });
      if (!checked.ok) {
        reply.code(checked.status);
        return { code: checked.code, error: checked.error };
      }
    } else if (deviceApproval !== undefined) {
      reply.code(409);
      return {
        code: 'device_approval_unavailable',
        error: 'This server cannot check device approvals. Nothing ran.',
      };
    }
    if (body.behavior === 'allow' && body.rememberDestination === true) {
      // The remembered host is the card's; an edited request could go elsewhere.
      if (body.updatedInput !== undefined) {
        reply.code(400);
        return {
          code: 'destination_unavailable',
          error: 'A changed request cannot remember its destination.',
        };
      }
      const remembered = await (deps.rememberDestination?.(request, id, toolUseId, 'check') ??
        'unavailable');
      if (remembered !== 'ok') {
        reply.code(remembered === 'manage_required' ? 403 : 409);
        return remembered === 'manage_required'
          ? {
              code: 'destination_manage_required',
              error: 'Only people with Manage access can remember this destination.',
            }
          : { code: 'destination_unavailable', error: 'This request offers no destination.' };
      }
    }
    const decision =
      body.behavior === 'allow'
        ? {
            behavior: 'allow' as const,
            ...(body.updatedInput !== undefined ? { updatedInput: body.updatedInput } : {}),
          }
        : { behavior: 'deny' as const, message: body.message ?? 'Denied by the operator.' };
    let scopeSaved: boolean | undefined;
    let actionContinued: boolean | undefined;
    // Read before the decision: settling the card withdraws its note.
    const dockerAllowance =
      body.behavior === 'allow' && body.scope === 'session' && body.updatedInput === undefined
        ? deps.dockerSessionGrants?.offered(id, toolUseId)
        : undefined;
    // Held before deciding: the run can start as soon as the card is allowed.
    const held =
      deviceApproval === undefined
        ? undefined
        : deps.signedApprovals?.hold.hold(id, toolUseId, deviceApproval);
    if (held === 'busy') {
      reply.code(409);
      return {
        code: 'permission_decision_in_progress',
        error: `permission '${toolUseId}' for session '${id}' is already being decided`,
      };
    }
    if (held === 'full') {
      reply.code(503);
      return {
        code: 'device_approval_capacity',
        error: 'Too many approvals are waiting to run. Try again in a few minutes. Nothing ran.',
      };
    }
    let decided: boolean;
    try {
      decided =
        body.behavior === 'allow' && body.scope !== undefined
          ? await deps.conductor.decidePermission(id, toolUseId, decision, {
              scope: body.scope,
              decidedByUser: viewerId(request),
              onScopeSaved: (saved, continued) => {
                scopeSaved = saved;
                actionContinued = continued;
              },
            })
          : await deps.conductor.decidePermission(id, toolUseId, decision, {
              decidedByUser: viewerId(request),
            });
    } catch (error) {
      if (deviceApproval !== undefined)
        deps.signedApprovals?.hold.drop(id, toolUseId, deviceApproval);
      if (error instanceof PermissionDecisionInProgressError) {
        reply.code(409);
        return { error: error.message };
      }
      throw error;
    }
    if (!decided && deps.decidePendingLinkedMessage !== undefined) {
      try {
        decided = await deps.decidePendingLinkedMessage(
          id,
          toolUseId,
          decision,
          request.localUserId ? { userId: request.localUserId } : undefined,
        );
      } catch (error) {
        if (error instanceof PermissionDecisionInProgressError) {
          reply.code(409);
          return { error: error.message };
        }
        throw error;
      }
    }
    if (!decided) {
      if (deviceApproval !== undefined)
        deps.signedApprovals?.hold.drop(id, toolUseId, deviceApproval);
      reply.code(404);
      return { error: `no pending permission ${toolUseId} for session ${id}` };
    }
    if (dockerAllowance !== undefined) {
      // Only the person answering consents; the gateway applies it to their turns alone.
      deps.dockerSessionGrants?.grant(id, viewerId(request), dockerAllowance);
      scopeSaved = true;
      actionContinued = true;
    }
    deps.permissionResolved?.(id, toolUseId);
    // Stored only now that this person's allow decided the card; a rare change in
    // between (a removed right, a full secret) is reported, the allow stands.
    const destinationRemembered =
      body.behavior === 'allow' && body.rememberDestination === true
        ? (await deps
            .rememberDestination?.(request, id, toolUseId, 'save')
            .catch(() => 'unavailable' as const)) === 'ok'
        : undefined;
    return {
      sessionId: id,
      toolUseId,
      decided: true,
      ...(destinationRemembered === undefined ? {} : { destinationRemembered }),
      ...(scopeSaved === undefined ? {} : { scopeSaved }),
      ...(actionContinued === undefined ? {} : { actionContinued }),
    };
  });

  app.post('/sessions/:id/queue/:itemId/cancel', async (request, reply): Promise<unknown> => {
    const { id, itemId } = queuedItemParams.parse(request.params);
    const removed = await deps.conductor.dequeue(id, itemId);
    if (!removed) {
      reply.code(404);
      return { error: `queued turn ${itemId} not found for session ${id}` };
    }
    return { sessionId: id, itemId, ...removed };
  });
}
