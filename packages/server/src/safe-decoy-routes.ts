import {
  deviceSignedApprovalSchema,
  pickSafeDecoyName,
  secretContractIdSchema,
} from '@verity/secret-contracts';
import {
  SafeDecoyNotDueError,
  SafeSecretChangedError,
  type EventStore,
  type SafeSecretChangeRecorder,
} from '@verity/store';
import { SafeApprovalRefusedError } from '@verity/vault';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

import type { SafeApprovalDeviceClient } from './safe-approval-device-routes.js';
import type { SafeStorageClient } from './secret-access.js';
import { viewerId } from './view-state-routes.js';

/** Who a trap secret was created by: Verity itself, not a person. */
const SAFE_DECOY_CREATOR = 'verity';
/** How often projects without a trap get one; also right after a secret is added. */
const DECOY_SWEEP_MS = 10 * 60_000;
/** How long a project waits after a failed setup, which can leave a canary behind. */
const DECOY_RETRY_AFTER_FAILURE_MS = 24 * 60 * 60_000;

const params = z.object({ id: secretContractIdSchema }).strict();
const turnOffBody = z.object({ approval: deviceSignedApprovalSchema }).strict();

export interface SafeDecoyDeps {
  store: Pick<EventStore, 'getProject' | 'hasProjectPermission' | 'safeSecrets' | 'safeDecoys'>;
  safe: Pick<SafeStorageClient, 'decoy' | 'decoyAvailable' | 'protection'>;
  approvalDevices?: SafeApprovalDeviceClient | undefined;
  /**
   * Names in the project's default Doppler config, which a bare name also reaches: a trap
   * must not shadow one. Empty without a default binding; undefined when they cannot be
   * read, as by Verity itself, without a person's Doppler access.
   */
  dopplerNames(
    projectId: string,
    personId: string | undefined,
  ): Promise<readonly string[] | undefined>;
  /** The audit record of a secret change, by Verity or a person. */
  record(userId: string, action: 'created' | 'deleted'): SafeSecretChangeRecorder;
}

/**
 * Sets up the trap secret of each project (ADR 0038): once a project keeps secrets of its
 * own and the Safe has an approval device, which a stop needs to be lifted again. The
 * trap is listed to agents like every other secret; a hijacked agent that grabs every
 * secret it sees trips it, and the project's secrets stop.
 */
export function createSafeDecoyKeeper(deps: SafeDecoyDeps, now: () => number = Date.now) {
  const running = new Map<string, Promise<boolean>>();
  // Each failed attempt may leave a canary in the Safe that no stored secret names, and
  // only a device can remove one; so a project that failed waits before the next.
  const failedAt = new Map<string, number>();
  const ready = async () =>
    deps.safe.decoy !== undefined &&
    deps.approvalDevices !== undefined &&
    (await deps.safe.decoyAvailable?.()) === true &&
    (await deps.approvalDevices.list()).devices.length > 0;

  const create = async (projectId: string, personId: string | undefined) => {
    const current = await deps.store.safeDecoys.get(projectId);
    if (current?.turnedOff != null || current?.secretId != null) return false;
    if ((await deps.store.safeSecrets.list(projectId)).length === 0) return false;
    const doppler = await deps.dopplerNames(projectId, personId);
    if (doppler === undefined) return false;
    const available = await deps.store.safeSecrets.listAvailable(projectId);
    const name = pickSafeDecoyName([...available.map((secret) => secret.name), ...doppler]);
    if (name === undefined) return false;
    const owner = { kind: 'project', projectId } as const;
    const decoy = await deps.safe.decoy!({
      projectId,
      name,
      ownerKey: await deps.store.safeSecrets.ownerKey(owner),
    });
    const audit = deps.record(SAFE_DECOY_CREATOR, 'created');
    await deps.store.safeSecrets.create({
      id: decoy.secretId,
      projectId,
      name,
      usage: 'code',
      owner,
      createdBy: SAFE_DECOY_CREATOR,
      ownerKey: decoy.ownerKey,
      sealed: decoy.sealed,
      record: async (tx, created) => {
        await deps.store.safeDecoys.recordCreated(tx, projectId, created.id);
        await audit(tx, created);
      },
    });
    return true;
  };

  /** Sets up the project's trap if it is due; never throws. */
  const ensure = (projectId: string, personId?: string): Promise<boolean> => {
    const pending = running.get(projectId);
    if (pending !== undefined) return pending;
    const failed = failedAt.get(projectId);
    if (failed !== undefined && now() - failed < DECOY_RETRY_AFTER_FAILURE_MS)
      return Promise.resolve(false);
    const step = (async () => {
      // Settles only after `running` holds it, so `finally` cannot run before the entry exists.
      await Promise.resolve();
      try {
        return (await ready()) && (await create(projectId, personId));
      } catch (error) {
        failedAt.set(projectId, now());
        // Turned off or set up meanwhile: the store rolled this one back.
        if (!(error instanceof SafeDecoyNotDueError))
          console.error('verity-server: could not set up a trap secret', error);
        return false;
      } finally {
        running.delete(projectId);
      }
    })();
    running.set(projectId, step);
    return step;
  };

  const sweep = async () => {
    try {
      if (!(await ready())) return;
      for (const projectId of await deps.store.safeDecoys.projectsWithoutDecoy())
        await ensure(projectId);
    } catch (error) {
      console.error('verity-server: could not look for projects without a trap secret', error);
    }
  };

  return { ensure, sweep };
}

function refused(reply: FastifyReply, error: unknown) {
  if (
    (error instanceof SafeApprovalRefusedError &&
      !['unavailable', 'damaged', 'busy'].includes(error.reason)) ||
    error instanceof SafeSecretChangedError
  )
    return reply
      .code(409)
      .send({ error: 'Open the trap again before turning it off.', code: 'secret_changed' });
  return reply.code(503).send({ error: 'The Secret Safe is unavailable. Try again.' });
}

/**
 * The project's trap for people with Manage: whether it is on, and turning it off and on
 * again. Turning it off is signed on a device, like every change that takes protection
 * away, and removes the trap secret with it.
 */
export function installSafeDecoys(app: FastifyInstance, deps: SafeDecoyDeps) {
  const keeper = createSafeDecoyKeeper(deps);
  let sweeping: NodeJS.Timeout | undefined;
  let last: Promise<void> = Promise.resolve();
  const sweep = () => {
    last = last.then(keeper.sweep);
  };
  app.addHook('onReady', (done) => {
    sweep();
    sweeping = setInterval(sweep, DECOY_SWEEP_MS);
    sweeping.unref();
    done();
  });
  app.addHook('onClose', async () => {
    clearInterval(sweeping);
    await last;
  });
  // A project's first secret: its trap follows right away rather than with the next sweep.
  app.addHook('onResponse', (request, reply, done) => {
    if (
      request.method === 'POST' &&
      request.routeOptions.url === '/projects/:id/safe-secrets' &&
      reply.statusCode === 201
    ) {
      const parsed = params.safeParse(request.params);
      if (parsed.success) void keeper.ensure(parsed.data.id, viewerId(request));
    }
    done();
  });

  const authorize = async (input: unknown, userId: string, reply: FastifyReply) => {
    const parsed = params.safeParse(input);
    if (!parsed.success) {
      void reply.code(400).send({ error: 'Invalid project ID.' });
      return undefined;
    }
    const { id } = parsed.data;
    if ((await deps.store.getProject(id)) === undefined) {
      void reply.code(404).send({ error: 'Project not found.' });
      return undefined;
    }
    if (!(await deps.store.hasProjectPermission(userId, id, 'manage'))) {
      void reply.code(403).send({ error: 'Project Manage permission is required.' });
      return undefined;
    }
    return id;
  };

  const view = async (projectId: string) => {
    const decoy = await deps.store.safeDecoys.get(projectId);
    if (decoy?.turnedOff != null) return { state: 'off' as const, turnedOff: decoy.turnedOff };
    const secret =
      decoy?.secretId == null
        ? undefined
        : await deps.store.safeSecrets.get(projectId, decoy.secretId);
    return secret === undefined
      ? { state: 'none' as const }
      : { state: 'on' as const, secretId: secret.id, name: secret.name, version: secret.version };
  };

  app.get('/projects/:id/safe-secrets/decoy', async (request, reply) => {
    const personId = viewerId(request);
    const projectId = await authorize(request.params, personId, reply);
    if (projectId === undefined) return reply;
    reply.header('cache-control', 'no-store');
    const current = await view(projectId);
    if (current.state !== 'none') return current;
    // Opening the page is a chance to set up a trap Verity could not set up alone.
    return (await keeper.ensure(projectId, personId)) ? await view(projectId) : current;
  });

  app.post('/projects/:id/safe-secrets/decoy', async (request, reply) => {
    const personId = viewerId(request);
    const projectId = await authorize(request.params, personId, reply);
    if (projectId === undefined) return reply;
    await deps.store.safeDecoys.turnOn(projectId);
    await keeper.ensure(projectId, personId);
    return await view(projectId);
  });

  app.delete('/projects/:id/safe-secrets/decoy', async (request, reply) => {
    const personId = viewerId(request);
    const projectId = await authorize(request.params, personId, reply);
    if (projectId === undefined) return reply;
    const body = turnOffBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Invalid signed approval.' });
    const { statement } = body.data.approval;
    const decoy = await deps.store.safeDecoys.get(projectId);
    const secret =
      decoy?.secretId == null
        ? undefined
        : await deps.store.safeSecrets.get(projectId, decoy.secretId);
    if (
      secret === undefined ||
      statement.kind !== 'protection' ||
      statement.protection !== 'none' ||
      statement.projectId !== projectId ||
      statement.secretId !== secret.id
    )
      return refused(reply, new SafeSecretChangedError());
    try {
      // After a lost reply the canary may already be gone in the Safe; a second signed
      // "none" would be refused there, and the secret is no trap anymore either way.
      const { protection } = await deps.safe.protection!({ projectId, secretId: secret.id });
      if (protection === 'none') {
        // No canary to remove, so the Safe cannot check this signature: after a lost reply
        // or a reset Safe. The leftover is no trap anymore and goes, but the trap counts as
        // off only with a signature the Safe checked; Verity sets up a new one instead.
        await deps.store.safeSecrets.delete({
          projectId,
          id: secret.id,
          expectedVersion: secret.version,
          managedBy: personId,
          record: deps.record(personId, 'deleted'),
        });
        return refused(reply, new SafeSecretChangedError());
      }
      await deps.safe.protection!({ projectId, secretId: secret.id, approval: body.data.approval });
      const audit = deps.record(personId, 'deleted');
      await deps.store.safeSecrets.delete({
        projectId,
        id: secret.id,
        expectedVersion: secret.version,
        managedBy: personId,
        record: async (tx, deleted) => {
          await deps.store.safeDecoys.turnOff(tx, projectId, personId);
          await audit(tx, deleted);
        },
      });
    } catch (error) {
      return refused(reply, error);
    }
    return await view(projectId);
  });
}
