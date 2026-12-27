import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { AuthTokenRegistry } from './auth.js';
import {
  UNKNOWN_POSTGRES_STATE,
  type ControlPlanePostgresState,
} from './self-update/postgres-image.js';
import type { UpdateOperation } from './self-update/update-operation.js';
import type { PostgresUpgradeView } from './self-update/updater-postgres.js';
import { UpdaterRequestError } from './self-update/updater-status.js';
import { PreUpdateFailure } from './backup/diagnostics.js';
import type { PreUpdateBackup } from './postgres-upgrade-preparation.js';
import { registerServerPostgresRoutes } from './server-postgres-routes.js';
import type { ServerDeps } from './server-deps.js';
import type { ServerUpdateController, ServerUpdateRouteDeps } from './server-update-routes.js';

const SERVER = `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`;
const on18: ControlPlanePostgresState = {
  ...UNKNOWN_POSTGRES_STATE,
  running: `postgres:18-alpine@sha256:${'1'.repeat(64)}`,
  bundled: `postgres:18-alpine@sha256:${'1'.repeat(64)}`,
  upToDate: true,
  runningMajor: 18,
  runningVersion: '18.7',
  bundledVersion: '18.7',
  support: 'supported',
  newInstallMajor: 19,
  upgradeTo: 19,
};
const reverted: PostgresUpgradeView = {
  updateId: '0b6f1d6e-7f3a-4c55-9a51-2f1a3c4d5e6f',
  fromMajor: 18,
  toMajor: 19,
  phase: 'reverted',
  failure: 'the copy does not match the original',
  updatedAt: '2026-12-05T08:00:00.000Z',
};
const operation: UpdateOperation = {
  updateId: reverted.updateId,
  state: 'preparing',
  phase: 'requested',
  step: 1,
  totalSteps: 16,
  generation: 3,
  previousDigest: SERVER,
  targetDigest: SERVER,
  failureCode: null,
  startedAt: '2026-12-05T08:00:00.000Z',
  updatedAt: '2026-12-05T08:00:00.000Z',
};

const apps: FastifyInstance[] = [];
afterEach(async () => Promise.all(apps.splice(0).map((app) => app.close())));

type Overrides = { [K in keyof ServerUpdateController]?: ServerUpdateController[K] | undefined };

function routes(
  controller: Overrides | undefined,
  paired = true,
  extra: { backup?: PreUpdateBackup; dataRoot?: string } = {},
) {
  const app = Fastify();
  apps.push(app);
  registerServerPostgresRoutes(app, {
    ...(extra.backup === undefined ? {} : { backup: { service: extra.backup } }),
    ...(extra.dataRoot === undefined ? {} : { dataRoot: extra.dataRoot }),
    authRegistry: { isEnabled: () => paired } as unknown as AuthTokenRegistry,
    serverUpdateController:
      controller === undefined
        ? undefined
        : ({
            readOperation: async () => null,
            requestUpdate: async () => operation,
            readPostgres: async () => on18,
            readPostgresUpgrade: async () => null,
            requestPostgresUpgrade: async () => operation,
            ...controller,
          } as ServerUpdateController),
  });
  return app;
}

const status = async (app: FastifyInstance) =>
  app.inject({ method: 'GET', url: '/server/postgres' });

describe('GET /server/postgres', () => {
  it('reports versions and the offered major, without image references', async () => {
    const response = await status(routes({}));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      running: { major: 18, version: '18.7' },
      maintainedVersion: '18.7',
      upToDate: true,
      support: 'supported',
      offer: { toMajor: 19 },
      upgrade: null,
      backup: false,
      preparation: null,
    });
    expect(response.body).not.toContain('sha256');
  });

  it('keeps the latest upgrade, so a device can say why it was put back', async () => {
    const body = (await status(routes({ readPostgresUpgrade: async () => reverted }))).json<{
      upgrade: PostgresUpgradeView;
      offer: unknown;
    }>();
    expect(body.upgrade).toEqual(reverted);
    // A put-back upgrade is settled; trying again is a fresh request.
    expect(body.offer).toEqual({ toMajor: 19 });
  });

  // Each of these would turn the Upgrade button into a request the Updater refuses.
  it.each([
    ['an Updater that predates the upgrade route', { readPostgresUpgrade: async () => undefined }],
    [
      'an upgrade still in progress',
      { readPostgresUpgrade: async () => ({ ...reverted, phase: 'switched' as const }) },
    ],
    [
      'a Debian-based database image',
      { readPostgres: async () => ({ ...on18, running: `postgres:18@sha256:${'1'.repeat(64)}` }) },
    ],
    [
      'a release that offers no upgrade',
      { readPostgres: async () => ({ ...on18, upgradeTo: null }) },
    ],
    ['a Server without the request', { requestPostgresUpgrade: undefined }],
  ])('offers nothing for %s', async (_case, controller) => {
    const body = (await status(routes(controller))).json<{ offer: unknown }>();
    expect(body.offer).toBeNull();
  });

  it('answers unavailable rather than "no upgrade" when the record cannot be read', async () => {
    const response = await status(
      routes({
        readPostgresUpgrade: () => Promise.reject(new UpdaterRequestError(503, 'unavailable')),
      }),
    );
    expect(response.statusCode).toBe(503);
  });

  it('answers unavailable while the Updater cannot be reached', async () => {
    expect(
      (await status(routes({ readPostgres: () => Promise.reject(new Error('no token')) })))
        .statusCode,
    ).toBe(503);
    expect((await status(routes(undefined))).statusCode).toBe(503);
  });
});

describe('POST /server/postgres/upgrade', () => {
  const upgrade = (app: FastifyInstance, payload: unknown) =>
    app.inject({ method: 'POST', url: '/server/postgres/upgrade', payload: payload as object });
  const body = { idempotencyKey: 'pg-upgrade-1', toMajor: 19 };

  it('hands the request to the Updater and returns its operation', async () => {
    const requestPostgresUpgrade = vi.fn(async () => operation);
    const response = await upgrade(routes({ requestPostgresUpgrade }), body);
    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({
      operation,
      // Backups are not set up here: the upgrade goes ahead, recorded as unbacked.
      preparation: { state: 'handed-over', backup: 'unavailable', updateId: operation.updateId },
    });
    expect(requestPostgresUpgrade).toHaveBeenCalledWith(body);
  });

  it('needs a paired device even when the bearer gate is off', async () => {
    const requestPostgresUpgrade = vi.fn(async () => operation);
    expect((await upgrade(routes({ requestPostgresUpgrade }, false), body)).statusCode).toBe(403);
    expect(requestPostgresUpgrade).not.toHaveBeenCalled();
  });

  it('refuses a malformed request before it reaches the Updater', async () => {
    const requestPostgresUpgrade = vi.fn(async () => operation);
    const app = routes({ requestPostgresUpgrade });
    expect((await upgrade(app, { ...body, toMajor: '19' })).statusCode).toBe(400);
    expect((await upgrade(app, { ...body, image: 'postgres:19' })).statusCode).toBe(400);
    expect(requestPostgresUpgrade).not.toHaveBeenCalled();
  });

  it("relays the Updater's refusal code", async () => {
    const app = routes({
      requestPostgresUpgrade: () => Promise.reject(new UpdaterRequestError(409, 'not-offered')),
    });
    const response = await upgrade(app, body);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'not-offered' });
  });

  it('answers unavailable for anything else the Updater does', async () => {
    const app = routes({
      requestPostgresUpgrade: () => Promise.reject(new Error('socket closed')),
    });
    expect((await upgrade(app, body)).statusCode).toBe(503);
    expect((await upgrade(routes(undefined), body)).statusCode).toBe(503);
  });
});

describe('the pre-update backup', () => {
  // The Server hands its whole dependency object to these routes. A rename on either
  // side would leave them without the backup service or the data root, silently: every
  // upgrade would then go ahead unbacked and its record would not survive the restart.
  it('is fed by the Server dependencies under the same names', () => {
    expectTypeOf<NonNullable<ServerDeps['backup']>>().toMatchTypeOf<
      NonNullable<ServerUpdateRouteDeps['backup']>
    >();
    expectTypeOf<ServerDeps['dataRoot']>().toEqualTypeOf<ServerUpdateRouteDeps['dataRoot']>();
  });

  const upgrade = (app: FastifyInstance, payload: object) =>
    app.inject({ method: 'POST', url: '/server/postgres/upgrade', payload });
  const body = { idempotencyKey: 'pg-upgrade-1', toMajor: 19 };
  const preparationOf = async (app: FastifyInstance) =>
    (await status(app)).json<{ backup: boolean; preparation: Record<string, unknown> | null }>();

  /** A backup service whose snapshot finishes when the test says so. */
  function backupService(enabled = true) {
    let finish!: (error?: Error) => void;
    const capturePreUpdate = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = (error) => (error ? reject(error) : resolve());
        }),
    );
    return {
      service: { takesPreUpdateSnapshots: async () => enabled, capturePreUpdate },
      finish: (error?: Error) => finish(error),
    };
  }

  it('takes the snapshot before the Updater hears of the upgrade', async () => {
    const backup = backupService();
    const requestPostgresUpgrade = vi.fn(async () => operation);
    const app = routes({ requestPostgresUpgrade }, true, { backup: backup.service });
    expect((await preparationOf(app)).backup).toBe(true);
    const accepted = await upgrade(app, body);
    expect(accepted.statusCode).toBe(202);
    expect(accepted.json()).toMatchObject({
      operation: null,
      preparation: { state: 'backing-up', backup: null },
    });
    // A repeated tap joins the snapshot already running instead of starting another.
    expect((await upgrade(app, body)).json()).toMatchObject({ operation: null });
    expect(backup.service.capturePreUpdate).toHaveBeenCalledOnce();
    expect(requestPostgresUpgrade).not.toHaveBeenCalled();
    backup.finish();
    await vi.waitFor(async () =>
      expect((await preparationOf(app)).preparation).toMatchObject({
        state: 'handed-over',
        backup: 'captured',
        updateId: operation.updateId,
      }),
    );
    expect(requestPostgresUpgrade).toHaveBeenCalledWith(body);
  });

  it('stops on a failed snapshot and goes on only when asked to, recorded as unbacked', async () => {
    const backup = backupService();
    const requestPostgresUpgrade = vi.fn(async () => operation);
    const app = routes({ requestPostgresUpgrade }, true, { backup: backup.service });
    await upgrade(app, body);
    backup.finish(Object.assign(new Error('/run/verity-backups is full'), { code: '25P03' }));
    await vi.waitFor(async () =>
      expect((await preparationOf(app)).preparation).toMatchObject({
        state: 'failed',
        failure: 'backup-failed',
        diagnostic: { stage: 'preparation', reason: 'database-disconnected' },
      }),
    );
    // The reason is a closed code; the destination's own error stays on the Server.
    expect((await status(app)).body).not.toContain('verity-backups');
    expect(requestPostgresUpgrade).not.toHaveBeenCalled();
    const unbacked = await upgrade(app, { ...body, withoutBackup: true });
    expect(unbacked.statusCode).toBe(202);
    expect(unbacked.json()).toMatchObject({
      operation,
      preparation: { state: 'handed-over', backup: 'skipped' },
    });
    expect(backup.service.capturePreUpdate).toHaveBeenCalledOnce();
  });

  it('persists a partial Git diagnostic across restart without starting the upgrade', async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), 'pg-preparation-'));
    try {
      const backup = backupService();
      const requestPostgresUpgrade = vi.fn(async () => operation);
      const app = routes({ requestPostgresUpgrade }, true, { backup: backup.service, dataRoot });
      await upgrade(app, body);
      const diagnostic = {
        stage: 'publication',
        reason: 'incomplete',
        gitReason: 'timeout',
      } as const;
      backup.finish(new PreUpdateFailure(diagnostic, new Error('/private/repository')));
      const after = routes({ requestPostgresUpgrade }, true, { backup: backup.service, dataRoot });
      await vi.waitFor(async () =>
        expect((await preparationOf(after)).preparation).toMatchObject({
          state: 'failed',
          failure: 'backup-failed',
          diagnostic,
        }),
      );
      expect((await status(after)).body).not.toContain('/private/repository');
      const file = join(dataRoot, 'postgres-upgrade-preparation.json');
      expect(
        (JSON.parse(await readFile(file, 'utf8')) as { diagnostic: unknown }).diagnostic,
      ).toEqual({
        stage: 'publication',
        reason: 'incomplete',
      });
      await writeFile(file + '.git-check', 'broken');
      const fallback = routes({ requestPostgresUpgrade }, true, {
        backup: backup.service,
        dataRoot,
      });
      expect((await preparationOf(fallback)).preparation?.diagnostic).toEqual({
        stage: 'publication',
        reason: 'incomplete',
      });
      expect(requestPostgresUpgrade).not.toHaveBeenCalled();
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it('uses a backup service that appears after the routes were registered', async () => {
    const holder: { service?: PreUpdateBackup } = {};
    const app = Fastify();
    apps.push(app);
    registerServerPostgresRoutes(app, {
      backup: holder,
      authRegistry: { isEnabled: () => true } as unknown as AuthTokenRegistry,
      serverUpdateController: {
        readOperation: async () => null,
        requestUpdate: async () => operation,
        readPostgres: async () => on18,
        readPostgresUpgrade: async () => null,
        requestPostgresUpgrade: async () => operation,
      },
    });
    expect((await preparationOf(app)).backup).toBe(false);
    holder.service = backupService().service;
    expect((await preparationOf(app)).backup).toBe(true);
  });

  it('goes on without a backup the moment its failure is reported', async () => {
    const backup = backupService();
    const requestPostgresUpgrade = vi.fn(async () => operation);
    const app = routes({ requestPostgresUpgrade }, true, { backup: backup.service });
    await upgrade(app, body);
    backup.finish(new Error('destination full'));
    await vi.waitFor(async () =>
      expect((await preparationOf(app)).preparation).toMatchObject({ failure: 'backup-failed' }),
    );
    // No settling time in between: the outcome and the released request go together.
    expect((await upgrade(app, { ...body, withoutBackup: true })).json()).toMatchObject({
      operation,
    });
  });

  it('keeps a newer request prepared when an older attempt finishes late', async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), 'pg-preparation-'));
    try {
      let finishFirst!: (error: Error) => void;
      const capturePreUpdate = vi
        .fn<() => Promise<void>>()
        .mockImplementationOnce(() => new Promise((_resolve, reject) => (finishFirst = reject)))
        // The newer request's snapshot is still running when the older attempt ends.
        .mockImplementation(() => new Promise(() => undefined));
      const app = routes({}, true, {
        backup: { takesPreUpdateSnapshots: async () => true, capturePreUpdate },
        dataRoot,
      });
      await upgrade(app, body);
      finishFirst(new Error('destination full'));
      // The failure is visible at once; its record is still being written to disk.
      await vi.waitFor(async () =>
        expect((await preparationOf(app)).preparation).toMatchObject({ failure: 'backup-failed' }),
      );
      await upgrade(app, { ...body, idempotencyKey: 'pg-upgrade-2' });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await preparationOf(app)).preparation).toMatchObject({
        idempotencyKey: 'pg-upgrade-2',
        state: 'backing-up',
      });
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it('refuses a second upgrade while one is being backed up', async () => {
    const backup = backupService();
    const app = routes({}, true, { backup: backup.service });
    await upgrade(app, body);
    const second = await upgrade(app, { ...body, idempotencyKey: 'pg-upgrade-2' });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ error: 'operation-in-progress' });
    backup.finish();
  });

  it('records a refusal that arrives after the snapshot', async () => {
    const backup = backupService();
    const requestPostgresUpgrade = vi
      .fn<() => Promise<UpdateOperation>>()
      .mockRejectedValueOnce(new UpdaterRequestError(409, 'not-offered'))
      .mockResolvedValue(operation);
    const app = routes({ requestPostgresUpgrade }, true, { backup: backup.service });
    await upgrade(app, body);
    backup.finish();
    await vi.waitFor(async () =>
      expect((await preparationOf(app)).preparation).toMatchObject({
        state: 'failed',
        backup: 'captured',
        failure: 'upgrade-refused',
      }),
    );
    // Going on after that is still backed: the snapshot was taken, only the hand-over failed.
    expect((await upgrade(app, { ...body, withoutBackup: true })).json()).toMatchObject({
      preparation: { state: 'handed-over', backup: 'captured' },
    });
  });

  it('starts nothing when it cannot tell whether a backup would be taken', async () => {
    const requestPostgresUpgrade = vi.fn(async () => operation);
    const capturePreUpdate = vi.fn(async () => undefined);
    const app = routes({ requestPostgresUpgrade }, true, {
      backup: {
        takesPreUpdateSnapshots: () => Promise.reject(new Error('state unreadable')),
        capturePreUpdate,
      },
    });
    expect((await upgrade(app, body)).statusCode).toBe(503);
    expect(capturePreUpdate).not.toHaveBeenCalled();
    expect(requestPostgresUpgrade).not.toHaveBeenCalled();
  });

  it('takes no snapshot for a major the release does not offer', async () => {
    const backup = backupService();
    const app = routes({ readPostgres: async () => ({ ...on18, upgradeTo: null }) }, true, {
      backup: backup.service,
    });
    const response = await upgrade(app, body);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'not-offered' });
    expect(backup.service.capturePreUpdate).not.toHaveBeenCalled();
  });

  it('refuses to go on unbacked when the device promised a backup', async () => {
    const requestPostgresUpgrade = vi.fn(async () => operation);
    const app = routes({ requestPostgresUpgrade }, true, { backup: backupService(false).service });
    const response = await upgrade(app, { ...body, withoutBackup: false });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'backup-unavailable' });
    expect(requestPostgresUpgrade).not.toHaveBeenCalled();
  });

  it('calls a backup stopped by the Server shutting down interrupted, not failed', async () => {
    const backup = backupService();
    const app = routes({}, true, { backup: backup.service });
    await upgrade(app, body);
    backup.finish(new DOMException('This operation was aborted', 'AbortError'));
    await vi.waitFor(async () =>
      expect((await preparationOf(app)).preparation).toMatchObject({
        state: 'failed',
        failure: 'backup-interrupted',
      }),
    );
  });

  it('takes no snapshot while backups are paused or not set up', async () => {
    const backup = backupService(false);
    const requestPostgresUpgrade = vi.fn(async () => operation);
    const app = routes({ requestPostgresUpgrade }, true, { backup: backup.service });
    expect((await preparationOf(app)).backup).toBe(false);
    expect((await upgrade(app, body)).json()).toMatchObject({
      operation,
      preparation: { backup: 'unavailable' },
    });
    expect(backup.service.capturePreUpdate).not.toHaveBeenCalled();
  });

  it('tells a busy Updater from one that refused the upgrade', async () => {
    const backup = backupService();
    const app = routes(
      {
        requestPostgresUpgrade: () =>
          Promise.reject(new UpdaterRequestError(409, 'operation-in-progress')),
      },
      true,
      { backup: backup.service },
    );
    await upgrade(app, body);
    backup.finish();
    await vi.waitFor(async () =>
      expect((await preparationOf(app)).preparation).toMatchObject({
        state: 'failed',
        failure: 'updater-busy',
      }),
    );
  });

  it('records a retry without backup as unbacked once the earlier snapshot is old', async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), 'pg-preparation-'));
    try {
      await writeFile(
        join(dataRoot, 'postgres-upgrade-preparation.json'),
        JSON.stringify({
          format: 1,
          idempotencyKey: body.idempotencyKey,
          toMajor: 19,
          state: 'failed',
          backup: 'captured',
          failure: 'updater-busy',
          updateId: null,
          updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
        }),
      );
      const app = routes({}, true, { backup: backupService().service, dataRoot });
      expect((await upgrade(app, { ...body, withoutBackup: true })).json()).toMatchObject({
        preparation: { state: 'handed-over', backup: 'skipped' },
      });
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it("measures a snapshot's age from the snapshot, not from the last retry", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
      const backup = backupService();
      const requestPostgresUpgrade = vi
        .fn<() => Promise<UpdateOperation>>()
        .mockRejectedValueOnce(new UpdaterRequestError(409, 'operation-in-progress'))
        .mockRejectedValueOnce(new UpdaterRequestError(409, 'operation-in-progress'))
        .mockResolvedValue(operation);
      const app = routes({ requestPostgresUpgrade }, true, { backup: backup.service });
      await upgrade(app, body);
      backup.finish();
      await vi.waitFor(async () =>
        expect((await preparationOf(app)).preparation).toMatchObject({ failure: 'updater-busy' }),
      );
      // A retry within the hour fails again, which must not restart the hour.
      vi.setSystemTime(new Date('2026-12-05T10:40:00Z'));
      expect((await upgrade(app, { ...body, withoutBackup: true })).statusCode).toBe(409);
      vi.setSystemTime(new Date('2026-12-05T11:10:00Z'));
      expect((await upgrade(app, { ...body, withoutBackup: true })).json()).toMatchObject({
        preparation: { state: 'handed-over', backup: 'skipped' },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers with a started upgrade even when its record cannot be written', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pg-preparation-'));
    try {
      // A file where the data directory should be: every write of the record fails.
      const dataRoot = join(root, 'not-a-directory');
      await writeFile(dataRoot, '');
      const requestPostgresUpgrade = vi.fn(async () => operation);
      const app = routes({ requestPostgresUpgrade }, true, { dataRoot });
      const response = await upgrade(app, body);
      expect(response.statusCode).toBe(202);
      expect(response.json()).toMatchObject({ operation, preparation: { state: 'handed-over' } });
      expect((await preparationOf(app)).preparation).toMatchObject({ state: 'handed-over' });
      // With backups on, the snapshot still runs and hands over.
      const backup = backupService();
      const backed = routes({ requestPostgresUpgrade }, true, { backup: backup.service, dataRoot });
      const started = await upgrade(backed, { ...body, idempotencyKey: 'pg-upgrade-2' });
      expect(started.statusCode).toBe(202);
      expect(started.json()).toMatchObject({ preparation: { state: 'backing-up' } });
      backup.finish();
      await vi.waitFor(async () =>
        expect((await preparationOf(backed)).preparation).toMatchObject({
          state: 'handed-over',
          backup: 'captured',
        }),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('hands the Updater only the fields it accepts', async () => {
    const backup = backupService();
    const requestPostgresUpgrade = vi.fn(async () => operation);
    const app = routes({ requestPostgresUpgrade }, true, { backup: backup.service });
    await upgrade(app, { ...body, withoutBackup: false });
    backup.finish();
    await vi.waitFor(() => expect(requestPostgresUpgrade).toHaveBeenCalledWith(body));
  });

  it("settles a hand-over a Server restart cut off by the Updater's own record", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), 'pg-preparation-'));
    try {
      await writeFile(
        join(dataRoot, 'postgres-upgrade-preparation.json'),
        JSON.stringify({
          format: 1,
          idempotencyKey: body.idempotencyKey,
          toMajor: 19,
          state: 'handing-over',
          backup: 'captured',
          failure: null,
          updateId: null,
          updatedAt: '2026-12-05T07:59:00.000Z',
        }),
      );
      // The Updater wrote its record after that: it took the request.
      const taken = routes({ readPostgresUpgrade: async () => reverted }, true, { dataRoot });
      expect((await preparationOf(taken)).preparation).toMatchObject({
        state: 'handed-over',
        backup: 'captured',
        updateId: reverted.updateId,
      });
      // Asked again with the same key, it hands over at once instead of taking a second
      // snapshot of a database the Updater may already be quiescing.
      const backup = backupService();
      const requestPostgresUpgrade = vi.fn(async () => operation);
      const retried = routes({ requestPostgresUpgrade }, true, {
        backup: backup.service,
        dataRoot,
      });
      expect((await upgrade(retried, body)).json()).toMatchObject({
        operation,
        // Its snapshot is hours old by now: the upgrade no longer counts as backed.
        preparation: { state: 'handed-over', backup: 'skipped' },
      });
      expect(backup.service.capturePreUpdate).not.toHaveBeenCalled();
      // A device that promised its user a backup is not handed an unbacked one.
      await writeFile(
        join(dataRoot, 'postgres-upgrade-preparation.json'),
        JSON.stringify({
          format: 1,
          idempotencyKey: 'pg-upgrade-3',
          toMajor: 19,
          state: 'handing-over',
          backup: 'captured',
          failure: null,
          updateId: null,
          updatedAt: '2026-12-05T07:59:00.000Z',
        }),
      );
      const promised = routes({ requestPostgresUpgrade }, true, { dataRoot });
      const refused = await upgrade(promised, {
        ...body,
        idempotencyKey: 'pg-upgrade-3',
        withoutBackup: false,
      });
      expect(refused.json()).toEqual({ error: 'backup-unavailable' });
      await writeFile(
        join(dataRoot, 'postgres-upgrade-preparation.json'),
        JSON.stringify({
          format: 1,
          idempotencyKey: body.idempotencyKey,
          toMajor: 19,
          state: 'handing-over',
          backup: 'captured',
          failure: null,
          updateId: null,
          updatedAt: '2026-12-05T07:59:00.000Z',
        }),
      );
      // No record since: the request never arrived, and nothing changed.
      const lost = routes({}, true, { dataRoot });
      expect((await preparationOf(lost)).preparation).toMatchObject({
        state: 'failed',
        failure: 'updater-unavailable',
      });
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });

  it('ends a snapshot that a Server restart cut off', async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), 'pg-preparation-'));
    try {
      const backup = backupService();
      const before = routes({}, true, { backup: backup.service, dataRoot });
      await upgrade(before, body);
      // A new Server process on the same data: nobody is taking that snapshot any more.
      const after = routes({}, true, { backup: backupService().service, dataRoot });
      expect((await preparationOf(after)).preparation).toMatchObject({
        idempotencyKey: body.idempotencyKey,
        state: 'failed',
        failure: 'backup-interrupted',
      });
      // Wait for the old process's asynchronous final write before removing its directory.
      backup.finish(new Error('stopped'));
      await vi.waitFor(async () => {
        const file = join(dataRoot, 'postgres-upgrade-preparation.json');
        expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
          failure: 'backup-failed',
        });
      });
    } finally {
      await rm(dataRoot, { recursive: true, force: true });
    }
  });
});
