import { hasFreshRepairEvidence } from './qa-coordinator.js';
import type { EventStore, ProjectPermission } from '@verity/store';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

export function registerRepairRoutes(app: FastifyInstance, store: EventStore): void {
  const params = z.object({ id: z.string().min(1) });
  const allowed = async (
    request: FastifyRequest,
    projectId: string,
    permission: ProjectPermission,
  ) => {
    const userId = request.localUserId;
    return (
      userId != null &&
      ((await store.isActiveAdministrator(userId)) ||
        (await store.hasProjectPermission(userId, projectId, permission)))
    );
  };
  app.get('/projects/:id/repairs', async (request, reply) => {
    const { id } = params.parse(request.params);
    if (!(await allowed(request, id, 'read')))
      return reply.code(403).send({ error: 'Project access required' });
    return {
      qaEnabled: (await store.repairs.qa()).enabled,
      mandate: (await store.repairs.mandate(id)) ?? null,
      incidents: await store.repairs.incidents(id),
    };
  });
  // Switching a project's QA off or changing its mode is project management.
  app.put('/projects/:id/repairs', async (request, reply) => {
    const { id } = params.parse(request.params);
    if (!(await allowed(request, id, 'manage')))
      return reply.code(403).send({ error: 'Project management permission required' });
    const { mode } = z
      .object({ mode: z.enum(['off', 'monitor', 'automatic', 'paused']) })
      .strict()
      .parse(request.body);
    if (mode !== 'off' && !(await store.repairs.qa()).enabled)
      return reply.code(409).send({ error: 'Enable QA in system settings first' });
    const project = await store.getProject(id);
    if (!project || !['github', 'forgejo'].includes(project.kind ?? 'github'))
      return reply.code(409).send({ error: 'A code forge project is required' });
    await store.repairs.configure(id, request.localUserId!, mode);
    return { mandate: await store.repairs.mandate(id) };
  });
  app.post('/projects/:id/repairs/approval', async (request, reply) => {
    const { id } = params.parse(request.params);
    if (!(await allowed(request, id, 'code')))
      return reply.code(403).send({ error: 'Permission to work with code required' });
    const { proposalId, allow } = z
      .object({ proposalId: z.string(), allow: z.boolean() })
      .strict()
      .parse(request.body);
    const project = await store.getProject(id);
    if (!project || !['github', 'forgejo'].includes(project.kind ?? 'github'))
      return reply.code(409).send({ error: 'QA requires a coding project connected to a forge' });
    if (!(await store.repairs.qaApprove(proposalId, id, request.localUserId!, allow)))
      return reply
        .code(409)
        .send({ error: 'This request is no longer current. Refresh QA activity.' });
    return { accepted: true };
  });
  // A project QA's cards concern only its project, for people who may act there.
  // Members without Code see no card rather than an error: the route answers every
  // reader of the session, and a refusal would surface in each one they open.
  app.get('/sessions/:id/qa-approvals', async (request) => {
    const { id } = params.parse(request.params);
    const role = await store.repairs.projectQA.roleForSession(id);
    if (!role) return { proposals: [] };
    if (!(await allowed(request, role.project_id, 'code'))) return { proposals: [] };
    return {
      proposals: (await store.repairs.qaProposals()).filter(
        (p) => p.project_id === role.project_id,
      ),
    };
  });
  app.post('/projects/:id/repairs/retry', async (request, reply) => {
    const { id } = params.parse(request.params);
    if (!(await allowed(request, id, 'code')))
      return reply.code(403).send({ error: 'Permission to work with code required' });
    const { incidentId } = z.object({ incidentId: z.string() }).strict().parse(request.body);
    const incident = (await store.repairs.incidents(id)).find((row) => row.id === incidentId);
    if (
      !incident ||
      incident.owner_session_id ||
      (await store.repairs.sessionOrigin(id, incident.resource)) ||
      !hasFreshRepairEvidence(incident) ||
      !(await store.repairs.qa()).enabled ||
      (await store.repairs.budgetUsed(id, incident.resource)) >=
        (await store.repairs.projectQA.roundsAllowed(incident.id))
    )
      return reply
        .code(409)
        .send({ error: 'Incident cannot be retried; inspect the assigned session' });
    if (!(await store.repairs.retry(incidentId)))
      return reply.code(409).send({ error: 'Incident did not transition to retry' });
    return { accepted: true };
  });
}

export function registerQASettingsRoutes(
  app: FastifyInstance,
  store: EventStore,
  cancel: (id: string) => Promise<boolean>,
): void {
  const status = async () => {
    const state = await store.repairs.qa();
    return {
      enabled: state.enabled,
      health: state.health,
      brakeAt: await store.repairs.projectQA.brake(),
    };
  };
  app.get('/settings/qa', async (request, reply) => {
    if (!request.localUserId || !(await store.isActiveAdministrator(request.localUserId)))
      return reply.code(403).send({ error: 'Administrator access required' });
    return status();
  });
  app.put('/settings/qa', async (request, reply) => {
    if (!request.localUserId || !(await store.isActiveAdministrator(request.localUserId)))
      return reply.code(403).send({ error: 'Administrator access required' });
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(request.body);
    await store.repairs.configureQA(enabled, request.localUserId);
    if (enabled) await store.repairs.seedQAMonitoring(request.localUserId);
    // Switching QA off stops every project's running review.
    if (!enabled)
      for (const mandate of await store.repairs.mandates()) {
        const role = await store.repairs.projectQA.role(mandate.project_id);
        if (role?.session_id && role.active_dispatch) await cancel(role.session_id);
      }
    return status();
  });
}
