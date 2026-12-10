import type { EventStore, ProjectPermission } from '@verity/store';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

const params = z.object({ id: z.string().min(1) });
const body = z.object({ action: z.enum(['push', 'start-empty']) });

/**
 * The decision a project waits for after its GitHub repository was deleted and
 * recreated empty: upload the previous history, or start the new repository
 * empty and keep that history on this server only (see replaced-checkout.ts).
 */
export function registerProjectReplacedRepositoryRoutes(
  app: FastifyInstance,
  deps: {
    store: EventStore;
    syncProjectCheckout: ((projectId: string) => Promise<void>) | undefined;
  },
): void {
  const { store } = deps;
  // Without accounts every request is the operator's, as for the project list.
  const allowed = async (request: FastifyRequest, projectId: string, right: ProjectPermission) => {
    const userId = request.localUserId ?? null;
    return (
      userId === null ||
      (await store.isActiveAdministrator(userId)) ||
      (await store.hasProjectPermission(userId, projectId, right))
    );
  };
  app.get('/projects/:id/replaced-repository', async (request, reply) => {
    const { id } = params.parse(request.params);
    if (!(await allowed(request, id, 'read')))
      return reply.code(403).send({ error: 'Project access required' });
    const project = await store.getProject(id);
    if (project === undefined) return reply.code(404).send({ error: `project ${id} not found` });
    const replacement = await store.githubRepositories.checkoutReplacement(id);
    return {
      repository: `${project.owner}/${project.repo}`,
      awaitingDecision: replacement?.awaitingDecision === true && replacement.decision === null,
    };
  });
  app.post('/projects/:id/replaced-repository', async (request, reply) => {
    const { id } = params.parse(request.params);
    const parsed = body.safeParse(request.body);
    if (!parsed.success)
      return reply.code(400).send({ error: 'action must be push or start-empty' });
    if (!(await allowed(request, id, 'manage')))
      return reply.code(403).send({ error: 'Permission to manage the project required' });
    if (deps.syncProjectCheckout === undefined)
      return reply.code(503).send({ error: 'repository checkouts are not managed by this server' });
    const decision = parsed.data.action === 'push' ? 'push' : 'start_empty';
    if (!(await store.githubRepositories.decideCheckoutReplacement(id, decision)))
      return reply.code(409).send({ error: 'no decision is pending for this repository' });
    try {
      await deps.syncProjectCheckout(id);
    } catch (error) {
      request.log.warn(
        { projectId: id, err: error },
        'verity: settling a recreated repository failed',
      );
      return reply.code(502).send({
        error: 'The decision was saved, but updating the repository failed. Check the server log.',
      });
    }
    return { ok: true };
  });
}
