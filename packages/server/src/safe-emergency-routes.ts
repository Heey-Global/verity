import { deviceSignedApprovalSchema, secretContractIdSchema } from '@verity/secret-contracts';
import type { EventStore } from '@verity/store';
import {
  accessSafeEmergency,
  assertSafeEmergencyCapability,
  SafeApprovalRefusedError,
} from '@verity/vault';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

import { viewerId } from './view-state-routes.js';

export function createSafeEmergencyClient(socketPath: string) {
  return async (request: Parameters<typeof accessSafeEmergency>[1]) => {
    await assertSafeEmergencyCapability(socketPath);
    return accessSafeEmergency(socketPath, request);
  };
}

export type SafeEmergencyClient = ReturnType<typeof createSafeEmergencyClient>;

const params = z.object({ id: secretContractIdSchema }).strict();
const resumeBody = z.object({ approval: deviceSignedApprovalSchema }).strict();

function refuse(reply: FastifyReply, error: unknown) {
  if (
    error instanceof SafeApprovalRefusedError &&
    !['unavailable', 'damaged', 'busy'].includes(error.reason)
  ) {
    return reply
      .code(409)
      .send({ error: 'The Secret Safe refused this operation.', reason: error.reason });
  }
  return reply.code(503).send({ error: 'The Secret Safe emergency stop service is unavailable.' });
}

export function installSafeEmergencyRoutes(
  app: FastifyInstance,
  ctx: {
    emergency: SafeEmergencyClient;
    store: Pick<EventStore, 'getProject' | 'hasProjectPermission'>;
  },
) {
  const authorize = async (input: unknown, userId: string, reply: FastifyReply) => {
    const parsed = params.safeParse(input);
    if (!parsed.success) {
      void reply.code(400).send({ error: 'Invalid project ID.' });
      return undefined;
    }
    const { id } = parsed.data;
    if ((await ctx.store.getProject(id)) === undefined) {
      void reply.code(404).send({ error: 'Project not found.' });
      return undefined;
    }
    if (!(await ctx.store.hasProjectPermission(userId, id, 'manage'))) {
      void reply.code(403).send({ error: 'Project Manage permission is required.' });
      return undefined;
    }
    return id;
  };

  app.get('/projects/:id/safe-secrets/emergency-stop', async (request, reply) => {
    const projectId = await authorize(request.params, viewerId(request), reply);
    if (projectId === undefined) return reply;
    reply.header('cache-control', 'no-store');
    return await ctx.emergency({ action: 'status', projectId }).then(
      ({ state }) => state,
      (error: unknown) => refuse(reply, error),
    );
  });
  app.post('/projects/:id/safe-secrets/emergency-stop', async (request, reply) => {
    const personId = viewerId(request);
    const projectId = await authorize(request.params, personId, reply);
    if (projectId === undefined) return reply;
    return await ctx.emergency({ action: 'stop', projectId, personId }).then(
      ({ state }) => state,
      (error: unknown) => refuse(reply, error),
    );
  });
  app.post('/projects/:id/safe-secrets/emergency-stop/resume', async (request, reply) => {
    const projectId = await authorize(request.params, viewerId(request), reply);
    if (projectId === undefined) return reply;
    const parsed = resumeBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid signed approval.' });
    return await ctx
      .emergency({ action: 'resume', projectId, approval: parsed.data.approval })
      .then(
        ({ state }) => state,
        (error: unknown) => refuse(reply, error),
      );
  });
}
