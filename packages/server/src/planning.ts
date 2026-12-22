// Planning mode. A session in planning mode runs every turn without permission to
// change files (the conductor maps it onto each agent's own read-only posture).
// The agent starts planning and presents plans through gateway tools; leaving it
// is the user's decision — a tap in the app or an instruction in the chat.
import {
  BUILD_MOCKUPS_DISPLAY,
  IMPLEMENT_PLAN_PROMPT,
  MOCKUPS_FIRST_PROMPT,
  PRESENT_PLAN_TOOL,
  parsePlanningProposal,
  planAcceptanceDisplay,
  planningToolName,
} from '@verity/events';
import { CONTROL_PLANE_PROJECT_ID } from './control-plane-project.js';
import { interactiveTurnUser, parseOpenCodeModel } from './opencode-access.js';
import { legacyAdministratorId } from './view-state-routes.js';
import { isVerityControlSession } from './verity-control-session-route.js';
import type { DispatchTurnOptions, TurnOptions } from '@verity/session';
import type { EventStore, PlanningConsent, SessionPlanning, SessionRecord } from '@verity/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

/** Only a direct, complete instruction can substitute for the implementation card.
 * Quoted instructions, explanations and agent-supplied arguments are not consent. */
export function isPlanImplementationInstruction(text: string): boolean {
  return /^(?:(?:passt|okay|ok|ja|yes)[,.!]?\s+)?(?:leg los|los geht[’']?s|so umsetzen|plan umsetzen|setz(?:e)? (?:den )?plan um|implement(?: the)? plan|go ahead|start implementing)[.!]?$/iu.test(
    text.trim(),
  );
}

export async function trustedPlanInstructionConsent(
  store: Pick<
    EventStore,
    'listRunningTurns' | 'getEventsAfter' | 'getEventsBeforeSeq' | 'getSession'
  >,
  sessionId: string,
  turnId: string,
): Promise<PlanningConsent | undefined> {
  const running = (await store.listRunningTurns()).find((turn) => turn.sessionId === sessionId);
  if (running?.turnId !== turnId) return undefined;
  const events = await store.getEventsAfter(sessionId, running.promptSeq - 1);
  const prompts = events.filter(({ event }) => event.t === 'prompt');
  const latest = prompts.at(-1);
  if (latest?.event.t !== 'prompt' || latest.event.peer || !latest.event.initiatedBy)
    return undefined;
  // A successor prompt belongs to a different turn even before its marker is rebound.
  if (latest.seq !== running.promptSeq && !latest.event.steered) return undefined;
  if (!isPlanImplementationInstruction(latest.event.text)) return undefined;
  const session = await store.getSession(sessionId);
  if (session?.planning !== 'active' || session.planningRevision === undefined) return undefined;
  const { events: preceding } = await store.getEventsBeforeSeq(sessionId, 200, latest.seq);
  const calls = new Set(
    preceding.flatMap(({ event }) =>
      event.t === 'tool_call' && planningToolName(event.name) === PRESENT_PLAN_TOOL
        ? [event.id]
        : [],
    ),
  );
  // Consent covers the revision the user could see when sending their message.
  // Missing or old backend results require the normal confirmation instead.
  const approved = preceding.some(
    ({ event }) =>
      event.t === 'tool_result' &&
      !event.isError &&
      calls.has(event.id) &&
      presentedRevision(event.output) === session?.planningRevision,
  );
  return approved
    ? { turnId, promptSeq: latest.seq, runningPromptSeq: running.promptSeq }
    : undefined;
}

export async function hasTrustedPlanInstruction(
  store: Parameters<typeof trustedPlanInstructionConsent>[0],
  sessionId: string,
  turnId: string,
): Promise<boolean> {
  return (await trustedPlanInstructionConsent(store, sessionId, turnId)) !== undefined;
}

function presentedRevision(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const object = value as Record<string, unknown>;
  if (typeof object.planningRevision === 'number') return object.planningRevision;
  if (object.structuredContent !== undefined) return presentedRevision(object.structuredContent);
  const content = object.content ?? (Array.isArray(value) ? value : undefined);
  if (Array.isArray(content))
    for (const item of content) {
      if (typeof item !== 'object' || item === null) continue;
      const text = (item as Record<string, unknown>).text;
      if (typeof text !== 'string') continue;
      try {
        const revision = presentedRevision(JSON.parse(text));
        if (revision !== undefined) return revision;
      } catch {
        /* Not a structured gateway response. */
      }
    }
  return undefined;
}

/** Decisions the plan still leaves to the user. A plan with any cannot be
 *  implemented: the work would start on a choice nobody made. */
export function openPlanDecisions(plan: string | null | undefined): number {
  return plan ? parsePlanningProposal(plan).decisions.length : 0;
}

export const OPEN_DECISIONS_ERROR =
  'The plan still has open decisions. Answer them so the plan can be revised before implementing.';

export interface PlanningDeps {
  eventStore: Pick<
    EventStore,
    'getSession' | 'setSessionPlanning' | 'startSessionPlanning' | 'presentSessionPlan'
  >;
  modelForApprover?: (session: SessionRecord, userId: string) => Promise<string | null | undefined>;
  dispatchTurn: (
    sessionId: string,
    prompt: string,
    opts: TurnOptions,
    dispatchOpts: DispatchTurnOptions,
  ) => Promise<{ queued: boolean; accepted?: boolean }>;
}

/** The model and the user a turn approved in the app runs with: the approver's
 *  own model choice where the server knows one, and the approver as the turn's
 *  user, so an authenticated server allows its tool calls. Throws 409 when the
 *  approver has no available model, before anything was changed. */
export async function approverTurn(
  deps: { modelForApprover?: PlanningDeps['modelForApprover'] | undefined },
  session: SessionRecord,
  initiatedBy: { userId: string } | undefined,
  useInstanceOwner: boolean | undefined,
  noModelError: string,
): Promise<{ model: string | undefined; turnUser: string | undefined }> {
  const viewer = initiatedBy?.userId ?? (useInstanceOwner ? legacyAdministratorId : undefined);
  const model = viewer === undefined ? undefined : await deps.modelForApprover?.(session, viewer);
  if (model === null) throw Object.assign(new Error(noModelError), { statusCode: 409 });
  const turnUser = interactiveTurnUser(
    initiatedBy?.userId,
    model ?? session.model,
    !useInstanceOwner,
    isVerityControlSession(session) || session.projectId === CONTROL_PLANE_PROJECT_ID,
  );
  return { model, turnUser };
}

export interface SessionPlanningActions {
  /** Enter planning mode. Answers whether the session exists. */
  start(sessionId: string): Promise<boolean>;
  /** Leave planning mode and start the implementation as a turn of its own.
   *  Answers false when the session was not planning (already decided), the
   *  revision is stale, or the plan still lists open decisions.
   *  `initiatedBy` is the user who approved the plan; the implementation turn runs
   *  for them, and an authenticated server refuses tool calls in a turn without one. */
  implement(
    sessionId: string,
    planningRevision: number,
    consent?: PlanningConsent,
    initiatedBy?: { userId: string },
    useInstanceOwner?: boolean,
  ): Promise<boolean>;
  present(sessionId: string, plan: string, model?: string): Promise<number | undefined>;
  /** Leave planning mode without implementing. False when it was not planning. */
  discard(sessionId: string, planningRevision?: number): Promise<boolean>;
  isPlanning(sessionId: string): Promise<boolean>;
}

export function createSessionPlanning(deps: PlanningDeps): SessionPlanningActions {
  const store = deps.eventStore;
  return {
    async start(sessionId) {
      return store.startSessionPlanning(sessionId);
    },
    async present(sessionId, plan, model) {
      return store.presentSessionPlan(
        sessionId,
        plan,
        parseOpenCodeModel(model)?.connectionId === undefined ? undefined : model,
      );
    },
    async implement(sessionId, planningRevision, consent, initiatedBy, useInstanceOwner) {
      const session = await store.getSession(sessionId);
      if (session?.planningRevision !== planningRevision || session.planningPlan == null)
        return false;
      if (openPlanDecisions(session.planningPlan) > 0) return false;
      const { model, turnUser } = await approverTurn(
        deps,
        session,
        initiatedBy,
        useInstanceOwner,
        'Choose an available model before implementing this plan.',
      );
      // Acceptance and the implementation backlog entry share one transaction;
      // recovery can resume it even if the server exits before updating its queue.
      // A plan listing mockups is built in two halves, both still part of the plan:
      // this turn builds only the mockups ("Build mockups"), and "Implement plan" in
      // their review starts the rest (packages/server/src/mockups.ts).
      const display = planAcceptanceDisplay(session.planningPlan);
      const mockupsFirst = display === BUILD_MOCKUPS_DISPLAY ? `\n\n${MOCKUPS_FIRST_PROMPT}` : '';
      const result = await deps.dispatchTurn(
        sessionId,
        `${IMPLEMENT_PLAN_PROMPT}${mockupsFirst}\n\nApproved plan (revision ${planningRevision}):\n${session.planningPlan}`,
        model === undefined ? {} : { model },
        {
          displayPrompt: display,
          queueBehindActiveTurn: true,
          planningRevision,
          ...(consent !== undefined ? { planningConsent: consent } : {}),
          ...(turnUser === undefined ? {} : { initiatedBy: { userId: turnUser } }),
        },
      );
      if (result.accepted === false) return false;
      return true;
    },
    async discard(sessionId, planningRevision) {
      return store.setSessionPlanning(sessionId, 'discarded', ['active'], planningRevision);
    },
    async isPlanning(sessionId) {
      return (await store.getSession(sessionId))?.planning === 'active';
    },
  };
}

const sessionParams = z.object({ id: z.string().min(1) });
const planningBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('implement'), planningRevision: z.number().int().nonnegative() }),
  z.object({
    action: z.literal('discard'),
    planningRevision: z.number().int().nonnegative().optional(),
  }),
]);

/** `POST /sessions/:id/planning` — the operator ends planning mode from the app. */
export function registerPlanningRoutes(
  app: FastifyInstance,
  deps: {
    eventStore: PlanningDeps['eventStore'];
    planning: SessionPlanningActions;
    authEnabled?: (() => boolean) | undefined;
  },
): void {
  app.post('/sessions/:id/planning', async (request, reply) => {
    const { id } = sessionParams.parse(request.params);
    const body = planningBody.parse(request.body);
    const { action } = body;
    const existing = await deps.eventStore.getSession(id);
    if (existing === undefined) {
      reply.code(404);
      return { error: `session ${id} not found` };
    }
    const ended =
      body.action === 'implement'
        ? await deps.planning.implement(
            id,
            body.planningRevision,
            undefined,
            request.localUserId ? { userId: request.localUserId } : undefined,
            deps.authEnabled?.() === false,
          )
        : await deps.planning.discard(id, body.planningRevision);
    if (!ended) {
      reply.code(409);
      const session = await deps.eventStore.getSession(id);
      if (
        body.action === 'implement' &&
        session?.planning === 'active' &&
        session.planningRevision === body.planningRevision &&
        openPlanDecisions(session.planningPlan) > 0
      ) {
        return { error: OPEN_DECISIONS_ERROR, code: 'openDecisions' };
      }
      if (body.planningRevision !== undefined && session?.planning === 'active') {
        return {
          error: 'The plan was updated. Please review the current plan.',
          code: 'stalePlan',
          planningRevision: session.planningRevision,
        };
      }
      return { error: 'this session is not in planning mode', code: 'notPlanning' };
    }
    const planning: SessionPlanning = action === 'implement' ? 'implemented' : 'discarded';
    return { planning };
  });
}
