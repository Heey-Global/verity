import { allocation } from './checkout-allocation.js';
import { legacyAdministratorId, viewerId } from './view-state-routes.js';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { worktreeExists } from '@verity/session';
import type { EventStore, ProjectRecord } from '@verity/store';
import type { WorktreeProvisioner } from './worktree.js';

export const VERITY_CONTROL_SESSION_NAME = 'Verity Control';

/**
 * The one session that may exist without a project: Verity Control outside
 * advanced mode, which runs on the instance itself (`Concierge` is its former
 * name). Every other session belongs to a project.
 */
export function isVerityControlSession(session: {
  name: string | null;
  projectId: string | null;
}): boolean {
  return (
    session.projectId === null &&
    (session.name === VERITY_CONTROL_SESSION_NAME || session.name === 'Concierge')
  );
}

export interface VerityControlSessionRouteDeps {
  eventStore: EventStore;
  defaultModel: string;
  worktrees: WorktreeProvisioner;
  makeBranch: (name: string) => string;
  deleteSessionEverywhere: (id: string) => Promise<boolean>;
  advancedModeEnabled: () => Promise<boolean>;
  ensureControlProject: () => Promise<ProjectRecord>;
  /** The model `viewer`'s new Control session starts with. */
  resolveModel?: (projectId: string | null, viewer: string) => Promise<string | undefined>;
}

export function registerVerityControlSessionRoute(
  app: FastifyInstance,
  deps: VerityControlSessionRouteDeps,
): void {
  const existingControlSession = async (viewer: string): Promise<string | undefined> => {
    const sessions = await deps.eventStore.listSessions();
    const newestFirst = [...sessions].reverse();
    for (const session of newestFirst) {
      if (!isVerityControlSession(session)) continue;
      const creator = await deps.eventStore.sessionPeople.creator(session.sessionId);
      if ((creator ?? legacyAdministratorId) !== viewer) continue;
      if (await worktreeExists(session.worktree)) {
        if (session.name !== VERITY_CONTROL_SESSION_NAME) {
          await deps.eventStore.renameSession(session.sessionId, VERITY_CONTROL_SESSION_NAME);
        }
        return session.sessionId;
      }
    }
    return undefined;
  };

  const createControlSession = async (model: string, userId?: string | null): Promise<string> => {
    const sessionId = randomUUID();
    const reserve = allocation(deps.eventStore, sessionId, () => null);
    const worktree = await deps.worktrees.add(deps.makeBranch('verity-control'), reserve);
    try {
      await deps.eventStore.createSession({
        sessionId,
        worktree,
        model,
        ...(userId ? { createdByUserId: userId } : {}),
      });
      await deps.eventStore.renameSession(sessionId, VERITY_CONTROL_SESSION_NAME);
      return sessionId;
    } catch (error) {
      await deps.deleteSessionEverywhere(sessionId).catch(() => false);
      await deps.worktrees.remove(worktree).catch(() => undefined);
      await reserve.failed(worktree);
      throw error;
    }
  };

  app.post(
    '/verity-control/session',
    async (request, reply): Promise<{ sessionId: string } | { error: string }> => {
      if (await deps.advancedModeEnabled()) {
        const project = await deps.ensureControlProject();
        const model = deps.resolveModel
          ? await deps.resolveModel(project.id, viewerId(request))
          : deps.defaultModel;
        if (model === undefined) {
          reply.code(400);
          return {
            error:
              "No allowed model is available for this project. Connect an allowed agent or choose an available default in the project's Agents settings.",
          };
        }
        const sessionId = randomUUID();
        const reserve = allocation(deps.eventStore, sessionId, () => project.id);
        const worktree = await deps.worktrees.add(deps.makeBranch('verity-control'), reserve);
        try {
          await deps.eventStore.createSession({
            sessionId,
            worktree,
            model,
            projectId: project.id,
            ...(request.localUserId ? { createdByUserId: request.localUserId } : {}),
          });
          reply.code(201);
          return { sessionId };
        } catch (error) {
          await deps.deleteSessionEverywhere(sessionId).catch(() => false);
          await deps.worktrees.remove(worktree).catch(() => undefined);
          await reserve.failed(worktree);
          throw error;
        }
      }
      const existing = await existingControlSession(viewerId(request));
      if (existing !== undefined) return { sessionId: existing };
      const model = deps.resolveModel
        ? await deps.resolveModel(null, viewerId(request))
        : deps.defaultModel;
      if (model === undefined)
        return reply.code(400).send({ error: 'No model is available for Verity Control.' });
      const sessionId = await createControlSession(model, request.localUserId);
      reply.code(201);
      return { sessionId };
    },
  );
}
