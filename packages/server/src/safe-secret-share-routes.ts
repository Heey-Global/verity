import type { FastifyInstance, FastifyReply } from 'fastify';
import { secretContractIdSchema } from '@verity/secret-contracts';
import {
  DuplicateSafeSecretError,
  SafeSecretChangedError,
  SafeSecretManageRequiredError,
  SafeSecretProjectGoneError,
  SafeSecretShareRefusedError,
  type Database,
  type EventStore,
  type SafeSecretChangeRecorder,
} from '@verity/store';
import type { Kysely } from 'kysely';
import { z } from 'zod';

import { revokeSharedSecretGrants } from './brokered-http-grants.js';
import { recordSafeSecretChange, type SafeSecretRouteContext } from './safe-secret-routes.js';
import { lockSecretAuditChains } from './secret-audit-log.js';
import { viewerId } from './view-state-routes.js';

const projectId = z.string().min(1).max(200);
const shareParams = z
  .object({ id: projectId, secretId: secretContractIdSchema, targetId: projectId })
  .strict();
const sharedParams = z.object({ id: projectId, secretId: secretContractIdSchema }).strict();

function refuse(reply: FastifyReply, status: number, code: string, error: string) {
  return reply.code(status).send({ error, code });
}

/** Both projects' audit chains record a share and its end, each naming the other. */
function recordShare(
  ctx: Pick<SafeSecretRouteContext, 'audit'> | undefined,
  userId: string,
  action: 'shared' | 'unshared',
  targetProjectId: string,
): SafeSecretChangeRecorder {
  return async (tx, secret) => {
    // Both chains in ID order, as every path recording in several chains takes them.
    await lockSecretAuditChains(tx, [secret.projectId, targetProjectId]);
    await recordSafeSecretChange(ctx?.audit, userId, {
      action,
      sharedProjectId: targetProjectId,
    })(tx, secret);
    await recordSafeSecretChange(ctx?.audit, userId, {
      action,
      sharedProjectId: secret.projectId,
    })(tx, { ...secret, projectId: targetProjectId });
  };
}

/**
 * Runs in member removal's transaction: the person's "Only me" secrets of the project are
 * deleted, and those shared into it from other projects stop being available there, with
 * their records and approvals ending as when a manager ends the share.
 */
export function memberSecretCleanup(
  store: Pick<EventStore, 'safeSecrets'>,
  audit: SafeSecretRouteContext['audit'] | undefined,
) {
  return async (tx: Kysely<Database>, projectId: string, userId: string, actorId: string) => {
    // Records go to the home projects' chains too; take every chain lock up front, in
    // order, so concurrent removals from two projects cannot wait on each other.
    const homes = await store.safeSecrets.sharedOwnedByPersonFrom(tx, projectId, userId);
    await lockSecretAuditChains(tx, [projectId, ...homes]);
    await store.safeSecrets.deleteOwnedByPerson(
      tx,
      projectId,
      userId,
      recordSafeSecretChange(audit, actorId, { action: 'deleted' }),
    );
    await store.safeSecrets.unshareOwnedByPerson(tx, projectId, userId, async (tx, secret) => {
      await recordShare(audit && { audit }, actorId, 'unshared', projectId)(tx, secret);
      await revokeSharedSecretGrants(tx, projectId, secret);
    });
  };
}

/**
 * "Use in other projects" (ADR 0035). Sharing needs Manage in the secret's project and in
 * the target, which the store checks again under both project locks; the name must be
 * free in the target, including its default Doppler binding as the person reads it.
 * Either side's managers can end a share, which ends the approvals given for it there.
 */
export function installSafeSecretShares(app: FastifyInstance, ctx: SafeSecretRouteContext) {
  const unshare = async (
    reply: FastifyReply,
    input: { secretId: string; targetProjectId: string; managedIn: string; userId: string },
  ) => {
    try {
      const ended = await ctx.store.safeSecrets.unshare({
        id: input.secretId,
        targetProjectId: input.targetProjectId,
        managedIn: input.managedIn,
        managedBy: input.userId,
        record: recordShare(ctx, input.userId, 'unshared', input.targetProjectId),
        revoke: (tx, secret) => revokeSharedSecretGrants(tx, input.targetProjectId, secret),
      });
      if (!ended) return reply.code(404).send({ error: 'share not found' });
    } catch (error) {
      if (error instanceof SafeSecretManageRequiredError)
        return refuse(reply, 403, 'secret_manage_required', error.message);
      throw error;
    }
    return reply.code(204).send();
  };

  app.put('/projects/:id/safe-secrets/:secretId/shares/:targetId', async (request, reply) => {
    const params = shareParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid share' });
    const { id: homeId, secretId, targetId } = params.data;
    const userId = viewerId(request);
    // Nothing about the target is read before the caller is known to manage it.
    const managesTarget =
      (await ctx.store.isActiveAdministrator(userId)) ||
      (await ctx.store.hasProjectPermission(userId, targetId, 'manage'));
    if (!managesTarget)
      return refuse(reply, 403, 'secret_manage_required', 'Sharing needs Manage in both projects.');
    const secret = await ctx.store.safeSecrets.get(homeId, secretId);
    if (secret === undefined) return reply.code(404).send({ error: 'secret not found' });
    if ((await ctx.store.getProject(targetId)) === undefined)
      return reply.code(404).send({ error: 'project not found' });
    if (secret.owner.kind === 'person' && secret.owner.personId !== userId)
      return refuse(
        reply,
        403,
        'secret_owner_only',
        new SafeSecretShareRefusedError('owner_only').message,
      );
    // As when adding: names the person cannot read in the target's default binding are
    // not checked, and the built-in secret then wins for the bare name.
    const dopplerNames =
      homeId === targetId ? undefined : await ctx.defaultDopplerNames(targetId, userId);
    if (dopplerNames?.includes(secret.name) === true)
      return refuse(
        reply,
        409,
        'secret_name_in_doppler',
        `That project's default Doppler config already has ${secret.name}.`,
      );
    try {
      const sharedWith = await ctx.store.safeSecrets.share({
        projectId: homeId,
        id: secretId,
        targetProjectId: targetId,
        sharedBy: userId,
        record: recordShare(ctx, userId, 'shared', targetId),
        revoke: (tx, shared) => revokeSharedSecretGrants(tx, targetId, shared),
      });
      return { sharedWith };
    } catch (error) {
      if (error instanceof SafeSecretShareRefusedError) {
        if (error.reason === 'same_project') return reply.code(400).send({ error: error.message });
        if (error.reason === 'owner_only')
          return refuse(reply, 403, 'secret_owner_only', error.message);
        return refuse(reply, 409, 'secret_share_limit', error.message);
      }
      if (error instanceof DuplicateSafeSecretError)
        return refuse(
          reply,
          409,
          'secret_name_taken',
          `A secret named ${secret.name} already exists in that project.`,
        );
      if (error instanceof SafeSecretManageRequiredError)
        return refuse(
          reply,
          403,
          'secret_manage_required',
          'Sharing needs Manage in both projects.',
        );
      if (error instanceof SafeSecretChangedError)
        return reply.code(404).send({ error: 'secret not found' });
      if (error instanceof SafeSecretProjectGoneError)
        return reply.code(404).send({ error: 'project not found' });
      throw error;
    }
  });

  app.delete('/projects/:id/safe-secrets/:secretId/shares/:targetId', async (request, reply) => {
    const params = shareParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid share' });
    const { id, secretId, targetId } = params.data;
    if ((await ctx.store.safeSecrets.get(id, secretId)) === undefined)
      return reply.code(404).send({ error: 'secret not found' });
    return unshare(reply, {
      secretId,
      targetProjectId: targetId,
      managedIn: id,
      userId: viewerId(request),
    });
  });

  // The target's managers remove a secret shared into their project.
  app.delete('/projects/:id/shared-safe-secrets/:secretId', async (request, reply) => {
    const params = sharedParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid share' });
    const { id, secretId } = params.data;
    return unshare(reply, {
      secretId,
      targetProjectId: id,
      managedIn: id,
      userId: viewerId(request),
    });
  });
}
