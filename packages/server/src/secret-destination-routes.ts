import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { secretContractIdSchema, secretDestinationSchema } from '@verity/secret-contracts';
import {
  SafeSecretManageRequiredError,
  SafeSecretProjectGoneError,
  SecretDestinationLimitError,
  SecretDestinationTargetGoneError,
  type EventStore,
  type SecretDestinationChangeRecorder,
  type SecretDestinationTarget,
} from '@verity/store';
import { z } from 'zod';

import { createPostgresSecretAuditLog, type SecretAuditLog } from './secret-audit-log.js';
import { viewerId } from './view-state-routes.js';
import { placeholderSecretKey, type SecretPlaceholderLeases } from './secret-placeholder-leases.js';

const secretParams = z
  .object({ id: z.string().min(1).max(200), secretId: secretContractIdSchema })
  .strict();
/** Typed input is trimmed and lowercased first; the schema then refuses the rest. */
const destinationBody = z
  .object({
    destination: z
      .string()
      .max(300)
      .transform((value) => value.trim().toLowerCase())
      .pipe(secretDestinationSchema),
  })
  .strict();

/**
 * Records a destination change in the secret's project chain, in the change's own
 * transaction. `reference` is how agents name the secret: a built-in secret's name or a
 * Doppler reference; `secretId` is set exactly for a built-in secret.
 */
export function recordSecretDestinationChange(
  audit: Pick<SecretAuditLog, 'append'> | undefined,
  userId: string,
  secret: { projectId: string; reference: string; secretId?: string },
): SecretDestinationChangeRecorder {
  const actorHash = createHash('sha256').update(userId).digest('hex');
  return async (tx, change) => {
    await (audit ?? createPostgresSecretAuditLog(tx)).append(
      {
        projectId: secret.projectId,
        kind: 'secret_changed',
        aliases: [],
        providerBindings: [],
        change: {
          action: change.action,
          reference: secret.reference,
          ...(secret.secretId === undefined ? {} : { secretId: secret.secretId }),
          destination: change.destination,
        },
        actorHash,
        recordedAt: new Date().toISOString(),
      },
      tx,
    );
  };
}

export interface SecretDestinationRouteContext {
  store: Pick<EventStore, 'safeSecrets' | 'secretDestinations'>;
  /** Tests inject a log; production records through the change's transaction. */
  audit?: Pick<SecretAuditLog, 'append'>;
  /** Live placeholders, renewed at once when a secret loses a destination (ADR 0036). */
  placeholderLeases?: Pick<SecretPlaceholderLeases, 'refresh'> | undefined;
}

function refuse(reply: FastifyReply, status: number, code: string, error: string) {
  return reply.code(status).send({ error, code });
}

/**
 * Destinations of built-in secrets (ADR 0036): the HTTPS hosts a secret may reach.
 * Members with Manage in the secret's own project add and remove them
 * (paired-route-policy.ts); the store checks Manage again in the change's transaction.
 * A shared secret's destinations are managed where the secret lives.
 */
export function installSecretDestinations(
  app: FastifyInstance,
  ctx: SecretDestinationRouteContext,
) {
  const change =
    (kind: 'add' | 'remove') => async (request: FastifyRequest, reply: FastifyReply) => {
      const params = secretParams.safeParse({
        id: (request.params as { id?: unknown }).id,
        secretId: (request.params as { secretId?: unknown }).secretId,
      });
      if (!params.success) return reply.code(400).send({ error: 'invalid secret' });
      // Removal names the host in the path: relays may drop a DELETE body.
      const input = destinationBody.safeParse(
        kind === 'add'
          ? request.body
          : { destination: (request.params as { destination?: unknown }).destination },
      );
      if (!input.success)
        return refuse(
          reply,
          400,
          'invalid_destination',
          'Enter a host name such as api.example.com, or *.example.com for every host below it.',
        );
      const projectId = params.data.id;
      const userId = viewerId(request);
      // Only the project's own secrets: a shared one is managed in its home project.
      const secret = await ctx.store.safeSecrets.get(projectId, params.data.secretId);
      if (secret === undefined) return reply.code(404).send({ error: 'secret not found' });
      const target: SecretDestinationTarget = {
        kind: 'builtin',
        projectId,
        secretId: secret.id,
      };
      const record = recordSecretDestinationChange(ctx.audit, userId, {
        projectId,
        reference: secret.name,
        secretId: secret.id,
      });
      try {
        if (kind === 'add')
          await ctx.store.secretDestinations.add({
            target,
            destination: input.data.destination,
            addedBy: userId,
            record,
          });
        else
          await ctx.store.secretDestinations.remove({
            target,
            destination: input.data.destination,
            removedBy: userId,
            record,
          });
      } catch (error) {
        if (error instanceof SafeSecretManageRequiredError)
          return refuse(reply, 403, 'secret_manage_required', error.message);
        if (error instanceof SecretDestinationLimitError)
          return refuse(reply, 409, 'destination_limit', error.message);
        if (
          error instanceof SecretDestinationTargetGoneError ||
          error instanceof SafeSecretProjectGoneError
        )
          return reply.code(404).send({ error: 'secret not found' });
        throw error;
      }
      // The renewal carries the remaining destinations, so the Safe narrows each live
      // placeholder now, or revokes it when none remain. It never fails the change.
      if (kind === 'remove')
        await ctx.placeholderLeases?.refresh(placeholderSecretKey(target)).catch(() => undefined);
      const destinations = await ctx.store.secretDestinations.ofBuiltin([secret.id]);
      return { destinations: destinations.get(secret.id) ?? [] };
    };

  app.post('/projects/:id/safe-secrets/:secretId/destinations', change('add'));
  app.delete('/projects/:id/safe-secrets/:secretId/destinations/:destination', change('remove'));
}
