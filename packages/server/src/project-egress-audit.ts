import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ProjectEgressError,
  type ProjectEgressAuditWriter,
  type ProjectEgressStore,
} from '@verity/store';
import { z } from 'zod';

import { auditEventView } from './audit-routes.js';
import {
  decodeAuditCursor,
  type AuditEventInput,
  type AuditInitiator,
  type AuditLog,
} from './audit-log.js';
import type { ServerLifecycle } from './server-context.js';
import { runtimeServerVersion } from './runtime-version.js';

export function createProjectEgressAuditWriter(log: AuditLog): ProjectEgressAuditWriter {
  const server = { release: runtimeServerVersion(), generation: null };
  return async (tx, projectId, changes) => {
    const project = await tx
      .selectFrom('projects')
      .select(['name', 'owner', 'repo'])
      .where('id', '=', projectId)
      .executeTakeFirstOrThrow();
    for (const change of changes) {
      const initiator: AuditInitiator =
        change.userId !== null
          ? { kind: 'user', userId: change.userId }
          : {
              kind: 'system',
              trigger: change.kind === 'expired' ? 'network_expiry' : 'sandbox_network',
            };
      const base = {
        projectId,
        projectLabel: project.name ?? `${project.owner}/${project.repo}`,
        streamId: `project-network:${projectId}`,
        operationId: randomUUID(),
        initiator,
        server,
      };
      const occurredAt = new Date(change.recordedAt).toISOString();
      let input: AuditEventInput;
      switch (change.kind) {
        case 'host_blocked':
        case 'host_unblocked':
        case 'lookup_blocked':
          input = {
            ...base,
            kind: `network.${change.kind}`,
            payload: { ...change.target, occurredAt },
          };
          break;
        case 'allowed':
          input = {
            ...base,
            kind: 'network.allowed',
            payload: {
              ...change.target,
              occurredAt,
              expiresAt: change.expiresAt ?? null,
              ...(change.duration === undefined ? {} : { duration: change.duration }),
            },
          };
          break;
        case 'expired':
          input = {
            ...base,
            kind: 'network.expired',
            payload: { ...change.target, occurredAt, expiresAt: change.expiresAt ?? null },
          };
          break;
        default:
          input = {
            ...base,
            kind: `network.${change.kind}`,
            payload: { ...change.target, occurredAt },
          };
      }
      await log.append(input, tx);
    }
  };
}

export function pollProjectEgressAudit(
  lifecycle: ServerLifecycle,
  store: ProjectEgressStore,
  onError: (error: unknown) => void,
): void {
  let pending: Promise<void> | undefined;
  lifecycle.every(
    30_000,
    () => {
      pending ??= store
        .flushAuditOutbox()
        .catch(onError)
        .finally(() => {
          pending = undefined;
        });
    },
    { startWhenReady: true },
  );
  lifecycle.onClose(() => pending);
}

const paramsSchema = z.object({ id: z.string().min(1).max(200) });
const querySchema = z
  .object({
    before: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();

export function registerProjectEgressActivity(
  app: FastifyInstance,
  store: ProjectEgressStore,
  log: AuditLog,
): void {
  app.get('/projects/:id/egress/activity', async (request: FastifyRequest, reply) => {
    const params = paramsSchema.safeParse(request.params);
    const query = querySchema.safeParse(request.query);
    if (
      !params.success ||
      !query.success ||
      (query.data.before !== undefined && !decodeAuditCursor(query.data.before))
    ) {
      return reply.code(400).send({ error: 'invalid network activity query' });
    }
    const projectId = params.data.id;
    const userId = request.localUserId;
    if (!userId) return reply.code(403).send({ error: 'forbidden' });
    try {
      // Authorize first. Flushing then runs in its own transaction: a failure there
      // must not abort the read or hide the activity.
      await store.withReadAccess(projectId, userId, () => Promise.resolve());
      await store.flushAuditOutbox(projectId).catch((err: unknown) => {
        request.log.warn({ err }, 'Could not record pending network audit events');
      });
      const page = await store.withReadAccess(projectId, userId, (tx) =>
        log.listEvents({ ...query.data, domain: 'network', projectId }, tx),
      );
      void reply.header('cache-control', 'no-store');
      return {
        events: await Promise.all(page.events.map((event) => auditEventView(event, userId))),
        nextBefore: page.nextBefore,
        oldestRecordedAt: null,
      };
    } catch (error) {
      if (error instanceof ProjectEgressError && error.code === 'forbidden')
        return reply.code(403).send({ error: 'forbidden' });
      throw error;
    }
  });
}
