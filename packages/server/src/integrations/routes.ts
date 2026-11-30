import { createHash, timingSafeEqual } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  integrationImportCodes,
  type IntegrationEvent,
  type IntegrationStore,
} from '@verity/store';
import { z } from 'zod';
import { conditionalJsonRoute } from '../conditional-json.js';
import {
  BINDINGS_WAIT_HEADER,
  createBindingsWaits,
  MAX_BINDINGS_WAIT_SECONDS,
} from './matrix-wait.js';
import { affectedChatDay, orphanMessage, projectChatHistory } from './knowledge-projection.js';
import {
  currentMatrixBody,
  ensureProjectKnowledge,
  KNOWLEDGE_MATRIX_DIR,
} from '../knowledge-folder.js';
import { ingestKnowledgeBytes, removeKnowledgeExtraction } from '../knowledge-file-ingest.js';
import type { ImageTextJob } from '../knowledge-image-text.js';
import { acquireKnowledgeMutationLock } from '../knowledge-mutation-lock.js';

const MAX_MATRIX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

function hasNoControls(value: string): boolean {
  return [...value].every((character) => {
    const code = character.charCodeAt(0);
    return code > 31 && code !== 127;
  });
}
const identifier = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => hasNoControls(value) && !/\s/u.test(value));
const displayName = z.string().min(1).max(160).refine(hasNoControls);
export const importDiagnosticSchema = z
  .object({
    sourceId: identifier,
    eventId: identifier,
    occurredAt: z.iso.datetime({ offset: true }),
    lastAttemptAt: z.iso.datetime({ offset: true }),
    attempts: z.number().int().min(1).max(2147483647),
    httpStatus: z.number().int().min(100).max(599).nullable(),
    code: z.enum(integrationImportCodes),
  })
  .strict();
const account = z
  .object({
    id: identifier,
    endpoint: z.url().startsWith('https://'),
    displayName,
    status: z.enum(['online', 'offline', 'error']),
    lastError: z.string().max(500).nullable().optional(),
    importDiagnostics: z.array(importDiagnosticSchema).max(20).optional(),
    importFailureCount: z.number().int().min(0).max(2147483647).optional(),
  })
  .strict();
const source = z
  .object({
    accountId: identifier,
    sourceId: identifier,
    displayName,
    inviter: identifier.nullable().optional(),
  })
  .strict();
const event = z
  .object({
    accountId: identifier,
    sourceId: identifier,
    eventId: identifier,
    targetEventId: identifier.nullable(),
    kind: z.enum(['message', 'edit', 'redaction']),
    sender: identifier,
    occurredAt: z.iso.datetime({ offset: true }),
    body: z.string().max(16_384).nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.kind === 'message' && (value.body === null || value.targetEventId !== null)) {
      ctx.addIssue({ code: 'custom', message: 'Invalid message event' });
    }
    if (value.kind !== 'message' && value.targetEventId === null) {
      ctx.addIssue({ code: 'custom', message: 'Change requires target event' });
    }
    if (value.kind === 'redaction' && value.body !== null) {
      ctx.addIssue({ code: 'custom', message: 'Redaction must not contain text' });
    }
  });
const attachment = z
  .object({
    event: event.refine((value) => value.kind === 'message', 'Attachment requires a message'),
    fileName: z.string().min(1).max(500),
    data: z.string().max(Math.ceil(MAX_MATRIX_ATTACHMENT_BYTES / 3) * 4),
  })
  .strict();

function attachmentPath(input: IntegrationEvent, activatedAt: Date, fileName: string): string {
  const room = createHash('sha256')
    .update(`${input.accountId}\0${input.sourceId}\0${activatedAt.toISOString()}`)
    .digest('hex')
    .slice(0, 24);
  const eventId = createHash('sha256').update(input.eventId).digest('hex').slice(0, 24);
  const leaf = fileName.replace(/\\/gu, '/').split('/').at(-1) ?? '';
  const safeName =
    Array.from(leaf.normalize('NFC').replace(/[^\p{L}\p{N}._ -]/gu, '_'))
      .slice(0, 50)
      .join('')
      .replace(/^\.+/u, '') || 'file';
  return `${KNOWLEDGE_MATRIX_DIR}/${room}/attachments/${eventId}-${safeName}`;
}

function authorized(request: FastifyRequest, token: string | undefined): boolean {
  if (!token || token.length < 32) return false;
  const candidate = request.headers.authorization;
  if (!candidate?.startsWith('Bearer ')) return false;
  const left = createHash('sha256').update(candidate.slice(7)).digest();
  const right = createHash('sha256').update(token).digest();
  return timingSafeEqual(left, right);
}

export function registerIntegrationRoutes(
  app: FastifyInstance,
  deps: {
    store: IntegrationStore;
    dataRoot?: string;
    connectorToken?: string | (() => Promise<string | undefined>);
    onMatrixConfigured?: () => Promise<void>;
    /** Queue background text extraction for a stored attachment; ignores non-images. */
    extractImageText?: (job: ImageTextJob) => void;
    /** A chat day of a project changed in its Sources (Wiki maintenance occasion). */
    onChatDay?: (projectId: string, path: string, room: string) => Promise<void>;
  },
): void {
  const { store } = deps;
  void app.register((instance, _options, done) => {
    instance.setErrorHandler((error, _request, reply) => {
      if (error instanceof z.ZodError)
        return reply
          .code(400)
          .send({ error: 'Invalid integration request', code: 'invalid_request' });
      throw error;
    });

    // These routes inherit paired-device auth from the server-wide gate.
    instance.get('/integrations', async () => ({
      accounts: await store.listAccounts(),
      sources: await store.listSources(),
    }));
    instance.get('/integrations/matrix/config', async () => {
      return { config: await store.matrixConfigSummary() };
    });
    instance.put('/integrations/matrix/config', async (request, reply) => {
      const input = z
        .object({
          endpoint: z.url().startsWith('https://'),
          username: identifier,
          password: z.string().min(1).max(1024),
        })
        .strict()
        .parse(request.body);
      try {
        await store.saveMatrixConfig(input);
        void Promise.resolve()
          .then(() => deps.onMatrixConfigured?.())
          .catch((error: unknown) => request.log.warn({ error }, 'Matrix activation will retry'));
      } catch (error) {
        return reply
          .code(409)
          .send({ error: error instanceof Error ? error.message : 'Cannot save Matrix account' });
      }
      return { config: await store.matrixConfigSummary() };
    });
    instance.get('/projects/:id/integrations', async (request) => {
      const { id } = z.object({ id: identifier }).parse(request.params);
      return { sources: await store.listSources(id) };
    });
    instance.post('/integrations/sources/bind', async (request, reply) => {
      const input = source
        .pick({ accountId: true, sourceId: true })
        .extend({ projectId: identifier })
        .strict()
        .parse(request.body);
      try {
        const bound = await store.setSourceBinding(
          input.accountId,
          input.sourceId,
          input.projectId,
        );
        if (!bound) return reply.code(404).send({ error: 'Room invitation not found' });
        return { source: bound };
      } catch (error) {
        return reply
          .code(409)
          .send({ error: error instanceof Error ? error.message : 'Cannot connect room' });
      }
    });
    instance.post('/integrations/sources/pause', async (request) => {
      const input = source
        .pick({ accountId: true, sourceId: true })
        .extend({ paused: z.boolean() })
        .strict()
        .parse(request.body);
      await store.setSourcePaused(input.accountId, input.sourceId, input.paused);
      return { ok: true };
    });
    instance.post('/integrations/sources/disconnect', async (request, reply) => {
      const input = source.pick({ accountId: true, sourceId: true }).strict().parse(request.body);
      const deleted = await store.deleteSource(input.accountId, input.sourceId);
      if (!deleted) return reply.code(404).send({ error: 'Room not found' });
      return { ok: true };
    });

    // The worker credential can only report its account, discover rooms, read its
    // bindings, submit events, and dispatch already-approved outbound jobs. It cannot
    // choose a project, approve messages, enqueue sends, or access Knowledge.
    const workerOnly = async (request: FastifyRequest, reply: import('fastify').FastifyReply) => {
      const token =
        typeof deps.connectorToken === 'function'
          ? await deps.connectorToken()
          : deps.connectorToken;
      if (!authorized(request, token)) {
        return reply
          .code(401)
          .send({ error: 'Unauthorized connector', code: 'unauthorized_connector' });
      }
    };
    const dispatchIdentity = z.object({ accountId: identifier.startsWith('@') }).strict();
    const leaseIdentity = dispatchIdentity
      .extend({ invocationId: z.uuid(), leaseId: z.uuid() })
      .strict();
    instance.post(
      '/internal/integrations/matrix/outbound/claim',
      { preHandler: workerOnly },
      async (request) => {
        const { accountId } = dispatchIdentity.parse(request.body);
        return { job: await store.outbound.claim(accountId) };
      },
    );
    instance.post(
      '/internal/integrations/matrix/outbound/check',
      { preHandler: workerOnly },
      async (request) => {
        const { accountId, invocationId, leaseId } = leaseIdentity.parse(request.body);
        return { allowed: await store.outbound.checkLease(accountId, invocationId, leaseId) };
      },
    );
    instance.post(
      '/internal/integrations/matrix/outbound/result',
      { preHandler: workerOnly },
      async (request, reply) => {
        const { accountId, invocationId, leaseId, ...result } = leaseIdentity
          .extend({
            eventId: identifier.startsWith('$').optional(),
            error: z
              .enum([
                'send_failed',
                'room_not_joined',
                'encryption_unavailable',
                'send_outcome_unknown',
              ])
              .optional(),
            retryAfterMs: z.number().int().min(10_000).max(86_400_000).optional(),
          })
          .strict()
          .refine(
            (value) =>
              Boolean(value.eventId) !== Boolean(value.error) &&
              !(value.eventId && value.retryAfterMs !== undefined),
          )
          .parse(request.body);
        if (!(await store.outbound.finish(accountId, invocationId, leaseId, result))) {
          return reply.code(409).send({ error: 'Matrix claim is no longer current' });
        }
        return { ok: true };
      },
    );
    instance.get('/internal/integrations/matrix/config', { preHandler: workerOnly }, async () => ({
      config: await store.matrixConfigForWorker(),
    }));
    // An unchanged list answers 304 without a body. With `wait`, the read is
    // held until the connector has something to do (see createBindingsWaits);
    // without it, the read answers at once as older connectors expect.
    const waits = createBindingsWaits(store);
    instance.addHook('preClose', (done) => {
      waits.close();
      done();
    });
    instance.get(
      '/internal/integrations/matrix/bindings',
      { ...conditionalJsonRoute, preHandler: workerOnly },
      async (request, reply) => {
        const { accountId, wait } = z
          .object({
            accountId: identifier,
            wait: z.coerce.number().int().min(1).max(MAX_BINDINGS_WAIT_SECONDS).optional(),
          })
          .strict()
          .parse(request.query);
        // Only what the connector reads: ingestion times and diagnostics change on
        // every pass and would turn each revalidation into a full answer.
        const read = async () => ({
          sources: (await store.listSources(undefined, true))
            .filter((item) => item.accountId === accountId)
            .map(({ sourceId, status, projectId, activatedAt }) => ({
              sourceId,
              status,
              projectId,
              activatedAt,
            })),
        });
        if (wait === undefined) return read();
        reply.header(BINDINGS_WAIT_HEADER, String(wait));
        return waits.read(request, accountId, wait, read);
      },
    );
    instance.post(
      '/internal/integrations/matrix/account',
      { preHandler: workerOnly },
      async (request) => {
        const input = account.parse(request.body);
        const { importDiagnostics, importFailureCount, ...accountInput } = input;
        await store.upsertAccount({ ...accountInput, provider: 'matrix' });
        if (importDiagnostics !== undefined)
          await store.replaceImportDiagnostics(input.id, importDiagnostics, importFailureCount);
        return { ok: true };
      },
    );
    instance.post(
      '/internal/integrations/matrix/source',
      { preHandler: workerOnly },
      async (request) => {
        const input = source.parse(request.body);
        await store.discoverSource(input);
        await store.rediscoverSource(input.accountId, input.sourceId);
        return { ok: true };
      },
    );
    instance.post(
      '/internal/integrations/matrix/source/left',
      { preHandler: workerOnly },
      async (request) => {
        const input = source.pick({ accountId: true, sourceId: true }).strict().parse(request.body);
        await store.markSourceLeft(input.accountId, input.sourceId);
        return { ok: true };
      },
    );
    instance.post(
      '/internal/integrations/matrix/event',
      { preHandler: workerOnly, bodyLimit: 32_768 },
      async (request, reply) => {
        const parsed = event.parse(request.body);
        if (!deps.dataRoot)
          return reply.code(503).send({
            error: 'Knowledge storage unavailable',
            code: 'knowledge_storage_unavailable',
          });
        const input: IntegrationEvent = { ...parsed, occurredAt: new Date(parsed.occurredAt) };
        let target = input.targetEventId
          ? await store.getEvent(input.accountId, input.sourceId, input.targetEventId)
          : null;
        // Reject non-message targets, but retain redactions to prevent late content resurrection.
        if (input.kind === 'edit' && target !== null && target.kind !== 'message') {
          // Older workers may not report retry sidecars; access logs alone hide the failed event.
          request.log.warn(
            {
              code: 'target_message_not_found',
              accountId: input.accountId,
              sourceId: input.sourceId,
              eventId: input.eventId,
              targetEventId: input.targetEventId,
              kind: input.kind,
              targetState: 'non_message',
            },
            'Matrix event import rejected',
          );
          return reply
            .code(422)
            .send({ error: 'Target message not found', code: 'target_message_not_found' });
        }
        let result: { projectId: string; inserted: boolean };
        try {
          result = await store.ingestEvent(input);
        } catch (error) {
          return reply.code(409).send({
            error: 'Room unavailable',
            code:
              error instanceof Error && error.message === 'Event predates activation'
                ? 'event_predates_activation'
                : 'source_unavailable',
          });
        }
        // Re-read after ingestion so missing history can be projected from retained edits.
        if (input.kind !== 'message' && input.targetEventId) {
          target =
            (await store.getEvent(input.accountId, input.sourceId, input.targetEventId)) ??
            (await orphanMessage(store, input.accountId, input.sourceId, input.targetEventId));
        }
        const day = affectedChatDay(input, target);
        if (day) {
          const binding = (await store.listSources(result.projectId, true)).find(
            (item) => item.accountId === input.accountId && item.sourceId === input.sourceId,
          );
          if (!binding?.activatedAt)
            return reply
              .code(409)
              .send({ error: 'Room binding changed', code: 'source_binding_changed' });
          const days = await projectChatHistory(store, deps.dataRoot, {
            accountId: input.accountId,
            sourceId: input.sourceId,
            projectId: result.projectId,
            displayName: binding.displayName,
            activatedAt: binding.activatedAt,
            day,
            originalId: input.targetEventId ?? input.eventId,
          });
          for (const path of days)
            await deps.onChatDay?.(result.projectId, path, binding.displayName);
          if (input.kind === 'redaction' && target?.body) {
            const prefix = `Attachment: ${KNOWLEDGE_MATRIX_DIR}/`;
            const marker = createHash('sha256').update(target.eventId).digest('hex').slice(0, 24);
            const relative = currentMatrixBody(target.body).startsWith(prefix)
              ? currentMatrixBody(target.body).slice('Attachment: '.length)
              : '';
            const expectedPrefix = `${KNOWLEDGE_MATRIX_DIR}/${createHash('sha256')
              .update(`${input.accountId}\0${input.sourceId}\0${binding.activatedAt.toISOString()}`)
              .digest('hex')
              .slice(0, 24)}/attachments/${marker}-`;
            if (
              relative.startsWith(expectedPrefix) &&
              !relative.slice(expectedPrefix.length).includes('/')
            ) {
              const root = await ensureProjectKnowledge(deps.dataRoot, result.projectId);
              const release = await acquireKnowledgeMutationLock(root);
              try {
                await unlink(join(root, relative)).catch((error: unknown) => {
                  if ((error as { code?: string }).code !== 'ENOENT') throw error;
                });
                await removeKnowledgeExtraction(root, relative);
              } finally {
                release();
              }
            }
          }
          await store.markProjected(input.accountId, input.sourceId);
        }
        return { accepted: result.inserted };
      },
    );
    instance.post(
      '/internal/integrations/matrix/attachment',
      { preHandler: workerOnly, bodyLimit: 70_000_000 },
      async (request, reply) => {
        const payload = attachment.parse(request.body);
        if (!deps.dataRoot)
          return reply.code(503).send({
            error: 'Knowledge storage unavailable',
            code: 'knowledge_storage_unavailable',
          });
        if (payload.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(payload.data)) {
          return reply
            .code(400)
            .send({ error: 'Invalid attachment encoding', code: 'invalid_attachment_encoding' });
        }
        const bytes = Buffer.from(payload.data, 'base64');
        if (bytes.length === 0)
          return reply
            .code(400)
            .send({ error: 'Empty Matrix attachment', code: 'empty_attachment' });
        if (bytes.length > MAX_MATRIX_ATTACHMENT_BYTES) {
          return reply.code(413).send({
            error: 'Matrix attachment exceeds 50 MiB limit',
            code: 'attachment_too_large',
          });
        }
        const input: IntegrationEvent = {
          ...payload.event,
          occurredAt: new Date(payload.event.occurredAt),
        };
        const binding = (await store.listSources()).find(
          (item) => item.accountId === input.accountId && item.sourceId === input.sourceId,
        );
        if (!binding?.projectId || !binding.activatedAt) {
          return reply
            .code(409)
            .send({ error: 'Room binding changed', code: 'source_binding_changed' });
        }
        const relative = attachmentPath(input, binding.activatedAt, payload.fileName);
        input.body = `Attachment: ${relative}`;
        let result: { projectId: string; inserted: boolean };
        try {
          result = await store.ingestEvent(input);
        } catch (error) {
          return reply.code(409).send({
            error: 'Room unavailable',
            code:
              error instanceof Error && error.message === 'Event predates activation'
                ? 'event_predates_activation'
                : 'source_unavailable',
          });
        }
        if (result.projectId !== binding.projectId) {
          return reply
            .code(409)
            .send({ error: 'Room binding changed', code: 'source_binding_changed' });
        }
        const root = await ensureProjectKnowledge(deps.dataRoot, result.projectId);
        const release = await acquireKnowledgeMutationLock(root);
        try {
          const changes = await store.listChangesForTargets(input.accountId, input.sourceId, [
            input.eventId,
          ]);
          if (!changes.some((change) => change.kind === 'redaction')) {
            const stored = await ingestKnowledgeBytes(root, relative, bytes);
            deps.extractImageText?.({
              projectId: result.projectId,
              root,
              relativePath: stored,
              bytes,
            });
          }
        } finally {
          release();
        }
        // The event is persisted before the file write; a failed write stays in the
        // connector outbox and is retried until the original and projection exist.
        const days = await projectChatHistory(store, deps.dataRoot, {
          accountId: input.accountId,
          sourceId: input.sourceId,
          projectId: result.projectId,
          displayName: binding.displayName,
          activatedAt: binding.activatedAt,
          day: input.occurredAt.toISOString().slice(0, 10),
          originalId: input.eventId,
        });
        for (const path of days)
          await deps.onChatDay?.(result.projectId, path, binding.displayName);
        await store.markProjected(input.accountId, input.sourceId);
        return { accepted: result.inserted, path: relative };
      },
    );
    done();
  });
}
