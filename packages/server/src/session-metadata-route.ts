import {
  BackendTerminationUnconfirmedError,
  SessionBusyError,
  type Conductor,
} from '@verity/session';
import type { EventStore } from '@verity/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { sessionParams } from './session-route-schemas.js';
import { viewerId } from './view-state-routes.js';

const patchSessionBody = z.object({
  name: z
    .string()
    .transform((value) => value.trim())
    .refine((value) => value.length >= 1 && value.length <= 80, 'name must be 1–80 characters')
    .nullable()
    .optional(),
  model: z.string().min(1).optional(),
  /** Which of the asking person's accounts runs their turns with this model;
   *  `null` for their default. */
  account: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u)
    .nullable()
    .optional(),
  favorite: z.boolean().optional(),
});

export interface SessionMetadataRouteDeps {
  store: Pick<
    EventStore,
    | 'getSession'
    | 'renameSession'
    | 'viewState'
    | 'getSessionBackendStates'
    | 'setSessionModel'
    | 'deleteSessionBackendStates'
  >;
  runBackendHandoff: Conductor['runBackendHandoff'];
  closeSession: Conductor['closeSession'];
  isModelAllowed: (model: string | undefined) => boolean;
  projectModelError: string;
  /** The project's agent rule; answers the reason when it rejects `model`. */
  projectAgentRejection?: (model: string, projectId: string) => Promise<string | undefined>;
  /**
   * Records `model` as `viewer`'s own choice in a shared session and answers
   * true; their turns then run on it without a session-wide handoff. False keeps
   * the session-wide switch.
   */
  choosePersonModel?: (
    session: { sessionId: string; projectId: string | null },
    viewer: string,
    model: string,
  ) => Promise<boolean>;
  /** Why `viewer` may not choose `model` as their own; checked before anything is
   *  recorded, so a choice their accounts cannot serve is never stored. */
  personModelRefusal?: (
    session: { projectId: string | null },
    viewer: string,
    model: string,
  ) => Promise<string | undefined>;
  /** Why `viewer` may not run `model` on `account`, checked before anything is
   *  applied, and the write that records the choice once everything else took. */
  sessionAccount?: {
    /** The model `viewer` chose for themselves in this session, if any. */
    model: (sessionId: string, viewer: string) => Promise<string | null>;
    refusal: (viewer: string, model: string, account: string) => Promise<string | undefined>;
    choose: (
      sessionId: string,
      viewer: string,
      model: string,
      account: string | null,
    ) => Promise<void>;
  };
}

/** Registers atomic session rename, favorite and backend/model handoff updates. */
export function registerSessionMetadataRoute(
  app: FastifyInstance,
  deps: SessionMetadataRouteDeps,
): void {
  app.patch('/sessions/:id', async (request, reply): Promise<unknown> => {
    const { id } = sessionParams.parse(request.params);
    const { name, model, favorite, account } = patchSessionBody.parse(request.body);
    const current =
      model !== undefined || account !== undefined ? await deps.store.getSession(id) : undefined;

    if ((model !== undefined || account !== undefined) && !current) {
      reply.code(404);
      return { error: `session ${id} not found` };
    }

    if (
      model !== undefined &&
      !deps.isModelAllowed(model) &&
      current !== undefined &&
      current.projectId !== null
    ) {
      reply.code(400);
      return { error: deps.projectModelError };
    }

    const modelUnchanged = model !== undefined && current?.model === model;

    // A session already on an agent the project later excluded keeps running; only
    // a switch has to land on an allowed agent.
    if (
      model !== undefined &&
      !modelUnchanged &&
      current?.projectId != null &&
      deps.projectAgentRejection !== undefined
    ) {
      const rejection = await deps.projectAgentRejection(model, current.projectId);
      if (rejection !== undefined) {
        reply.code(400);
        return { error: rejection };
      }
    }

    if (model !== undefined && current !== undefined && deps.personModelRefusal !== undefined) {
      const refusal = await deps.personModelRefusal(current, viewerId(request), model);
      if (refusal !== undefined) {
        reply.code(400);
        return { error: refusal };
      }
    }

    // An account without a model goes with the asking person's own model, not
    // the session's: in a shared session they may run another one.
    const accountModel =
      model ??
      (account !== undefined
        ? await deps.sessionAccount?.model(id, viewerId(request))
        : undefined) ??
      current?.model;
    if (account !== undefined && deps.sessionAccount === undefined) {
      reply.code(400);
      return { error: 'choosing an account is not available here' };
    }
    if (typeof account === 'string' && accountModel !== undefined) {
      const refusal = await deps.sessionAccount!.refusal(viewerId(request), accountModel, account);
      if (refusal !== undefined) {
        reply.code(400);
        return { error: refusal };
      }
    }

    // A rename is independent metadata and must land before a handoff that may
    // answer 409/503. Those responses explicitly tell the client it was applied.
    if (name !== undefined) {
      const renamed = await deps.store.renameSession(id, name);
      if (!renamed) {
        reply.code(404);
        return { error: `session ${id} not found` };
      }
    }

    // A star is the asking person's own (ADR 0023 §1), as on its own route.
    if (favorite !== undefined) {
      const marked = await deps.store.viewState.setSessionFavorite(viewerId(request), id, favorite);
      if (!marked) {
        reply.code(404);
        return { error: `session ${id} not found` };
      }
    }

    const personal =
      model !== undefined &&
      current !== undefined &&
      deps.choosePersonModel !== undefined &&
      (await deps.choosePersonModel(current, viewerId(request), model));

    if (model !== undefined && !modelUnchanged && !personal) {
      let switched: boolean;
      try {
        switched = await deps.runBackendHandoff(id, async () => {
          // Repeat the no-op check under the fence: another serialized patch may
          // have completed the same switch after the initial read.
          const live = await deps.store.getSession(id);
          if (live === undefined) return false;
          if (live.model === model) return true;
          const previousBackendStates = await deps.store.getSessionBackendStates(id);
          const updated = await deps.store.setSessionModel(id, model);
          if (!updated) return false;
          try {
            await deps.store.deleteSessionBackendStates(id);
          } catch (error) {
            // Keep model and resume handles all-or-nothing if cleanup fails.
            try {
              await deps.store.setSessionModel(id, live.model);
            } catch (rollbackError) {
              throw new AggregateError(
                [error, rollbackError],
                'failed to clear backend state and roll back the session model',
                { cause: rollbackError },
              );
            }
            throw error;
          }
          deps.closeSession?.(id);
          for (const state of previousBackendStates) deps.closeSession?.(state.backendSessionId);
          return true;
        });
      } catch (error) {
        if (error instanceof BackendTerminationUnconfirmedError) {
          reply.code(503).header('retry-after', '5');
          return {
            error:
              `session ${id} still has an unterminated backend — retry the model switch` +
              (name !== undefined ? ' (the rename in this request was applied)' : '') +
              (favorite !== undefined ? ' (the favorite change in this request was applied)' : ''),
          };
        }
        if (error instanceof SessionBusyError) {
          reply.code(409).header('retry-after', '5');
          return {
            error:
              `session ${id} is busy with another operation — retry the model switch` +
              (name !== undefined ? ' (the rename in this request was applied)' : '') +
              (favorite !== undefined ? ' (the favorite change in this request was applied)' : ''),
          };
        }
        throw error;
      }
      if (!switched) {
        reply.code(404);
        return { error: `session ${id} not found` };
      }
    }

    if (account !== undefined && accountModel !== undefined)
      await deps.sessionAccount!.choose(id, viewerId(request), accountModel, account);

    return {
      sessionId: id,
      ...(name !== undefined ? { name } : {}),
      ...(account !== undefined ? { account } : {}),
      ...(favorite !== undefined ? { favorite } : {}),
      ...(model !== undefined ? { model, deferred: false } : {}),
    };
  });
}
