import type { FastifyInstance } from 'fastify';
import { join } from 'node:path';
import {
  PostgresUpgradePreparation,
  BackupUnavailableError,
  NotOfferedError,
  PreparationInProgressError,
} from './postgres-upgrade-preparation.js';
import { z } from 'zod';
import type { ServerUpdateRouteDeps } from './server-update-routes.js';
import { UNSETTLED_PHASES } from './self-update/postgres-major-upgrade.js';
import { UpdaterRequestError } from './self-update/updater-status.js';
import type { PostgresUpgradeView } from './self-update/updater-postgres.js';

/**
 * The device's view of the control-plane database (ADR 0008 D14): which PostgreSQL runs,
 * whether the installed release maintains it, and the guided major upgrade.
 *
 * Image references stay on the Server. A device needs versions and a decision, and the
 * Updater re-checks every condition of the offer when the request reaches it.
 */
const upgradeRequestBody = z
  .object({
    idempotencyKey: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
    toMajor: z.number().int().min(10).max(999),
    /** Go on without the pre-update snapshot; recorded as an unbacked upgrade. */
    withoutBackup: z.boolean().optional(),
  })
  .strict();

/** The record beside the Server's data, so it outlives the upgrade's own restart. */
const PREPARATION_FILE = 'postgres-upgrade-preparation.json';

/** The copy runs as the Alpine image's `postgres` user; the Updater refuses anything else. */
const ALPINE_IMAGE = /^[^@]*postgres:[^@]*alpine/;

export function registerServerPostgresRoutes(
  app: FastifyInstance,
  deps: Pick<
    ServerUpdateRouteDeps,
    'authRegistry' | 'serverUpdateController' | 'backup' | 'dataRoot'
  >,
): void {
  const preparation = new PostgresUpgradePreparation({
    file: deps.dataRoot === undefined ? undefined : join(deps.dataRoot, PREPARATION_FILE),
    // Looked up per request, like the controller, never held from registration.
    backup:
      deps.backup === undefined
        ? undefined
        : {
            takesPreUpdateSnapshots: async () =>
              (await deps.backup?.service?.takesPreUpdateSnapshots()) ?? false,
            capturePreUpdate: async (signal) => {
              const service = deps.backup?.service;
              if (service === undefined) throw new Error('backups are not available');
              await service.capturePreUpdate(signal);
            },
          },
    handOver: async (input) => {
      const controller = deps.serverUpdateController;
      if (controller?.requestPostgresUpgrade === undefined)
        throw new Error('deployment is not managed');
      return controller.requestPostgresUpgrade(input);
    },
    classify: (error) =>
      !(error instanceof UpdaterRequestError && error.status === 409)
        ? 'updater-unavailable'
        : error.code === 'operation-in-progress'
          ? 'updater-busy'
          : 'upgrade-refused',
    onError: (error) => app.log.warn({ err: error }, 'PostgreSQL upgrade preparation failed'),
    offered: async (toMajor) => {
      const controller = deps.serverUpdateController;
      if (controller?.readPostgres === undefined) return false;
      return (await controller.readPostgres()).upgradeTo === toMajor;
    },
  });

  app.get('/server/postgres', async (_request, reply) => {
    const controller = deps.serverUpdateController;
    if (controller?.readPostgres === undefined)
      return reply.code(503).send({ error: 'deployment is not managed' });
    // Reading the token can fail while the Updater restarts; that is "unavailable", not 500.
    const state = await controller.readPostgres().catch(() => null);
    if (state === null) return reply.code(503).send({ error: 'database status is unavailable' });
    let upgrade: PostgresUpgradeView | null | undefined;
    try {
      upgrade = await controller.readPostgresUpgrade?.();
    } catch {
      // A record the Updater cannot read blocks every operation until it is settled;
      // offering an upgrade on top of it would be a dead button.
      return reply.code(503).send({ error: 'upgrade status is unavailable' });
    }
    const unsettled = upgrade != null && UNSETTLED_PHASES.has(upgrade.phase);
    // The record route ships after the request route, so an Updater that answers it
    // can also perform the upgrade.
    const offered =
      state.upgradeTo !== null &&
      upgrade !== undefined &&
      !unsettled &&
      controller.requestPostgresUpgrade !== undefined &&
      state.running !== null &&
      ALPINE_IMAGE.test(state.running);
    return {
      running:
        state.runningMajor === null
          ? null
          : { major: state.runningMajor, version: state.runningVersion },
      maintainedVersion: state.bundledVersion,
      upToDate: state.upToDate,
      support: state.support,
      offer: offered ? { toMajor: state.upgradeTo } : null,
      upgrade: upgrade ?? null,
      // Whether starting the offer takes a snapshot first; the device warns when not.
      backup: await preparation.takesBackup(),
      preparation: await preparation.status(upgrade).catch((error: unknown) => {
        app.log.warn({ err: error }, 'PostgreSQL upgrade preparation is unreadable');
        return null;
      }),
    };
  });

  // Like installing a Server update: a paired device only, and only the offered major.
  app.post('/server/postgres/upgrade', async (request, reply) => {
    const controller = deps.serverUpdateController;
    if (controller?.requestPostgresUpgrade === undefined)
      return reply.code(503).send({ error: 'deployment is not managed' });
    const registry = deps.authRegistry;
    if (registry === undefined || !registry.isEnabled())
      return reply.code(403).send({ error: 'upgrades require a paired device' });
    const parsed = upgradeRequestBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid upgrade request' });
    try {
      const accepted = await preparation.request(parsed.data);
      if (
        accepted.preparation?.backup === 'skipped' ||
        accepted.preparation?.backup === 'unavailable'
      )
        request.log.warn(
          { updateId: accepted.operation?.updateId, backup: accepted.preparation.backup },
          'PostgreSQL major upgrade started without a pre-update backup',
        );
      return reply.code(202).send(accepted);
    } catch (error) {
      if (error instanceof PreparationInProgressError)
        return reply.code(409).send({ error: 'operation-in-progress' });
      if (error instanceof BackupUnavailableError)
        return reply.code(409).send({ error: 'backup-unavailable' });
      if (error instanceof NotOfferedError) return reply.code(409).send({ error: 'not-offered' });
      // `not-offered` and `operation-in-progress` are closed codes with no internal detail.
      if (error instanceof UpdaterRequestError && error.status === 409)
        return reply.code(409).send({ error: error.code });
      return reply.code(503).send({ error: 'updater is unavailable' });
    }
  });
}
