import type { EventStore } from '@verity/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const orderBody = z.object({
  projectId: z.string().min(1).nullable(),
  ids: z.array(z.string().min(1)).max(10000),
});

/**
 * Orders a project's sessions. An administrator keeps the central order every
 * person starts from; a member who may read the project keeps an order of
 * their own (ADR 0023 §1). Sessions outside a project are an administrator's.
 */
export function registerSessionOrderRoute(
  app: FastifyInstance,
  deps: {
    store: Pick<
      EventStore,
      'reorderSessions' | 'viewState' | 'isActiveAdministrator' | 'hasProjectPermission'
    >;
  },
): void {
  app.patch('/sessions/order', async (request, reply) => {
    const parsed = orderBody.safeParse(request.body);
    if (!parsed.success || new Set(parsed.data.ids).size !== parsed.data.ids.length) {
      return reply.code(400).send({ error: 'Invalid session order' });
    }
    const { projectId, ids } = parsed.data;
    const userId = request.localUserId;
    if (userId != null && !(await deps.store.isActiveAdministrator(userId))) {
      if (projectId === null) return reply.code(403).send({ error: 'administrator required' });
      // A project the member cannot read answers as missing, as its reads do.
      if (!(await deps.store.hasProjectPermission(userId, projectId, 'read')))
        return reply.code(404).send({ error: 'Project not found' });
      await deps.store.viewState.setSessionOrder(userId, projectId, ids);
      return { ids };
    }
    try {
      return { ids: await deps.store.reorderSessions(projectId, ids) };
    } catch (error) {
      if (error instanceof Error && error.message === 'Project not found')
        return reply.code(404).send({ error: error.message });
      if (error instanceof Error && error.message === 'Session belongs to another project')
        return reply.code(409).send({ error: error.message });
      throw error;
    }
  });
}
