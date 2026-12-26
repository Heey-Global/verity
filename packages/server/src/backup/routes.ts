import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { BackupLockBusyError } from './repository-lock.js';
import type { BackupService } from './service.js';
import { BackupSetupExpiredError } from './setup.js';
import { RemoteSwitchError } from './remote/copies.js';
import {
  recoveryKeyProofSchema,
  recoveryKeyTransportPublicKeySchema,
  sealedRecoveryKeySchema,
} from '@verity/secret-contracts';

type BackupApi = Pick<
  BackupService,
  | 'status'
  | 'startManual'
  | 'beginSetup'
  | 'confirmSetup'
  | 'cancelSetup'
  | 'beginKeyReplacement'
  | 'confirmKeyReplacement'
  | 'cancelKeyReplacement'
  | 'setPolicy'
  | 'startProbe'
  | 'createProbeKey'
  | 'startSealedProbe'
  | 'setRemoteEnabled'
  | 'setLocalHistory'
  | 'retryRemote'
  | 'probeStatus'
  | 'cancelProbe'
>;
export interface BackupRouteDependencies {
  userId: (request: FastifyRequest) => string | null;
  isAdministrator: (userId: string) => Promise<boolean>;
  service?: BackupApi | undefined;
  unavailableReason?: () => 'installer-required' | 'runtime-unavailable';
}
// Apps from before ADR 0041 return the key itself; later ones prove they hold it.
const confirmation = z.union([
  z.object({ id: z.string().uuid(), recoveryKey: z.string().min(1).max(4096) }).strict(),
  z.object({ id: z.string().uuid(), proof: recoveryKeyProofSchema }).strict(),
]);
const confirmed = (body: z.infer<typeof confirmation>) =>
  'proof' in body ? { proof: body.proof } : body.recoveryKey;
const sealTo = recoveryKeyTransportPublicKeySchema.optional();
const setupRequest = z.object({ sealTo }).optional();
const policy = z
  .object({
    paused: z.boolean().optional(),
    intervalMs: z.number().int().min(3600000).max(86400000).optional(),
  })
  .strict()
  .refine((value) => value.paused !== undefined || value.intervalMs !== undefined);
const probeRequest = z.union([
  z.object({ recoveryKey: z.string().min(1).max(4096) }).strict(),
  z.object({ keyId: z.string().uuid(), sealed: sealedRecoveryKeySchema }).strict(),
]);
const location = z.union([
  z.object({ remote: z.boolean() }).strict(),
  z.object({ localHistory: z.boolean() }).strict(),
]);
const probeId = z.object({ id: z.string().uuid() }).strict();

export function registerBackupRoutes(app: FastifyInstance, deps: BackupRouteDependencies): void {
  void app.register((app, _options, done) => {
    app.addHook('preHandler', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const userId = deps.userId(request);
      if (!userId) return reply.code(404).send({ error: 'not found' });
      if (!(await deps.isAdministrator(userId)))
        return reply.code(403).send({ error: 'administrator required' });
      if (request.routeOptions.url !== '/api/backups/status' && !deps.service)
        return reply.code(503).send({ error: 'backups unavailable' });
    });
    const execute = async <T>(
      reply: FastifyReply,
      action: () => Promise<T>,
    ): Promise<T | { error: string }> => {
      try {
        return await action();
      } catch (error) {
        // An expired offer is the one failure a client must handle differently: retrying
        // cannot work, a new key is needed.
        if (error instanceof BackupSetupExpiredError) {
          reply.code(410);
          return { error: 'backup key offer expired' };
        }
        reply.code(409);
        return { error: 'backup operation failed' };
      }
    };
    app.get('/api/backups/status', async (_request, reply) => {
      if (!deps.service)
        return { available: false, reason: deps.unavailableReason?.() ?? 'installer-required' };
      return execute(reply, async () => ({ available: true, ...(await deps.service!.status()) }));
    });
    app.post('/api/backups/start', { bodyLimit: 1024 }, async (request, reply) => {
      if (!z.object({}).strict().safeParse(request.body).success)
        return reply.code(400).send({ error: 'invalid backup request' });
      try {
        const result = await deps.service!.startManual();
        if (typeof result === 'number') {
          reply.code(202);
          return { startedAt: result };
        }
        reply.code(result === 'space' ? 507 : result === 'busy' ? 409 : 400);
        return { error: result };
      } catch (error) {
        if (error instanceof BackupLockBusyError) return reply.code(409).send({ error: 'busy' });
        return reply.code(503).send({ error: 'backup start unavailable' });
      }
    });
    app.post('/api/backups/setup', { bodyLimit: 16384 }, async (request, reply) => {
      const body = setupRequest.safeParse(request.body ?? undefined);
      if (!body.success) return reply.code(400).send({ error: 'invalid backup setup' });
      return execute(reply, () => deps.service!.beginSetup(body.data?.sealTo));
    });
    app.post('/api/backups/setup/confirm', { bodyLimit: 16384 }, async (request, reply) => {
      const body = confirmation.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: 'invalid backup confirmation' });
      return execute(reply, async () => {
        await deps.service!.confirmSetup(body.data.id, confirmed(body.data));
        return { ok: true };
      });
    });
    app.post('/api/backups/setup/cancel', { bodyLimit: 16384 }, async (_request, reply) =>
      execute(reply, async () => {
        await deps.service!.cancelSetup();
        return { ok: true };
      }),
    );
    app.post('/api/backups/key-replacement', { bodyLimit: 16384 }, async (request, reply) => {
      const body = z
        .object({ reason: z.enum(['lost', 'exposed']), sealTo })
        .strict()
        .safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: 'invalid replacement request' });
      return execute(reply, () =>
        deps.service!.beginKeyReplacement(body.data.reason, body.data.sealTo),
      );
    });
    app.post(
      '/api/backups/key-replacement/confirm',
      { bodyLimit: 16384 },
      async (request, reply) => {
        const body = confirmation.safeParse(request.body);
        request.body = undefined;
        if (!body.success) return reply.code(400).send({ error: 'invalid backup confirmation' });
        return execute(reply, async () => {
          try {
            await deps.service!.confirmKeyReplacement(body.data.id, confirmed(body.data));
          } finally {
            if ('recoveryKey' in body.data) body.data.recoveryKey = '';
          }
          return { ok: true };
        });
      },
    );
    app.post('/api/backups/key-replacement/cancel', { bodyLimit: 16384 }, async (_request, reply) =>
      execute(reply, async () => {
        await deps.service!.cancelKeyReplacement();
        return { ok: true };
      }),
    );
    app.patch('/api/backups/policy', { bodyLimit: 16384 }, async (request, reply) => {
      const body = policy.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: 'invalid backup policy' });
      return execute(reply, async () => {
        await deps.service!.setPolicy({
          ...(body.data.paused !== undefined ? { paused: body.data.paused } : {}),
          ...(body.data.intervalMs !== undefined ? { intervalMs: body.data.intervalMs } : {}),
        });
        return { ok: true };
      });
    });
    app.patch('/api/backups/locations', { bodyLimit: 1024 }, async (request, reply) => {
      const body = location.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: 'invalid backup location' });
      try {
        if ('remote' in body.data) await deps.service!.setRemoteEnabled(body.data.remote);
        else await deps.service!.setLocalHistory(body.data.localHistory);
        return { ok: true };
      } catch (error) {
        return reply
          .code(409)
          .send({ error: error instanceof RemoteSwitchError ? error.code : 'local-error' });
      }
    });
    app.post('/api/backups/remote/retry', { bodyLimit: 1024 }, (_request, reply) => {
      deps.service!.retryRemote();
      return reply.code(202).send({ ok: true });
    });
    app.post('/api/backups/probes/key', { bodyLimit: 1024 }, async (_request, reply) =>
      execute(reply, () => Promise.resolve().then(() => deps.service!.createProbeKey())),
    );
    app.post('/api/backups/probes', { bodyLimit: 16384 }, async (request, reply) => {
      const body = probeRequest.safeParse(request.body);
      // Do not retain the submitted secret in the request object after dispatch.
      request.body = undefined;
      if (!body.success) return reply.code(400).send({ error: 'invalid probe request' });
      return execute(reply, async () => {
        const pending =
          'sealed' in body.data
            ? deps.service!.startSealedProbe(body.data.keyId, body.data.sealed)
            : deps.service!.startProbe(body.data.recoveryKey);
        if ('recoveryKey' in body.data) body.data.recoveryKey = '';
        const job = await pending;
        reply.code(202);
        return job;
      });
    });
    app.get('/api/backups/probes/:id', async (request, reply) => {
      const params = probeId.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: 'invalid probe id' });
      const job = deps.service!.probeStatus(params.data.id);
      return job ?? reply.code(404).send({ error: 'probe not found' });
    });
    app.post('/api/backups/probes/:id/cancel', { bodyLimit: 16384 }, async (request, reply) => {
      const params = probeId.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: 'invalid probe id' });
      if (!deps.service!.probeStatus(params.data.id))
        return reply.code(404).send({ error: 'probe not found' });
      return execute(reply, () => deps.service!.cancelProbe(params.data.id));
    });
    done();
  });
}
