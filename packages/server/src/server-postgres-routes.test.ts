import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthTokenRegistry } from './auth.js';
import {
  UNKNOWN_POSTGRES_STATE,
  type ControlPlanePostgresState,
} from './self-update/postgres-image.js';
import type { UpdateOperation } from './self-update/update-operation.js';
import type { PostgresUpgradeView } from './self-update/updater-postgres.js';
import { UpdaterRequestError } from './self-update/updater-status.js';
import { registerServerPostgresRoutes } from './server-postgres-routes.js';
import type { ServerUpdateController } from './server-update-routes.js';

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

function routes(controller: Overrides | undefined, paired = true) {
  const app = Fastify();
  apps.push(app);
  registerServerPostgresRoutes(app, {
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
    expect(response.json()).toEqual({ operation });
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
