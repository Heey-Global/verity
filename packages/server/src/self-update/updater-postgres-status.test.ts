import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UNKNOWN_POSTGRES_STATE, type ControlPlanePostgresState } from './postgres-image.js';
import { startUpdaterStatusServer, type UpdaterStatusServer } from './updater-status.js';
import { readUpdaterPostgres } from './updater-postgres-client.js';

const servers: UpdaterStatusServer[] = [];
afterEach(async () => Promise.all(servers.splice(0).map((server) => server.close())));

/**
 * The PostgreSQL delta (ADR 0008 D14).
 *
 * Advisory reporting, so the client's whole contract is that it never turns a
 * fact it could not learn into a failure of whatever asked. A missing socket, a
 * route an older Updater does not know, and a payload that makes no sense all
 * have to arrive as the same all-null answer.
 */
describe('the reported control-plane PostgreSQL state', () => {
  const unknown = UNKNOWN_POSTGRES_STATE;

  it('answers unknown rather than throwing when the Updater is not there', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-updater-absent-'));
    await expect(
      readUpdaterPostgres({ socketPath: join(root, 'nothing.sock'), token: 'a'.repeat(32) }),
    ).resolves.toEqual(unknown);
  });

  it('answers unknown for a source that fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-updater-failing-'));
    const socketPath = join(root, 'control', 'updater.sock');
    const token = 'a'.repeat(32);
    servers.push(
      await startUpdaterStatusServer({
        socketPath,
        token,
        managedRoot: root,
        postgres: () => Promise.reject(new Error('no docker socket')),
      }),
    );
    await expect(readUpdaterPostgres({ socketPath, token })).resolves.toEqual(unknown);
  });

  const serve = async (postgres: () => Promise<unknown>) => {
    const root = await mkdtemp(join(tmpdir(), 'verity-updater-pg-'));
    const socketPath = join(root, 'control', 'updater.sock');
    const token = 'a'.repeat(32);
    servers.push(
      await startUpdaterStatusServer({
        socketPath,
        token,
        managedRoot: root,
        postgres: postgres as () => Promise<ControlPlanePostgresState>,
      }),
    );
    return { socketPath, token };
  };

  it('reports the maintained pin for the running major and the offered upgrade', async () => {
    const state: ControlPlanePostgresState = {
      running: `postgres:18-alpine@sha256:${'a'.repeat(64)}`,
      bundled: `postgres:18-alpine@sha256:${'b'.repeat(64)}`,
      upToDate: false,
      blocked: null,
      runningMajor: 18,
      runningVersion: '18.6',
      bundledVersion: '18.7',
      support: 'supported',
      newInstallMajor: 19,
      upgradeTo: 19,
    };
    await expect(readUpdaterPostgres(await serve(async () => state))).resolves.toEqual(state);
  });

  it('reports the operator block for a major the release does not maintain', async () => {
    const state: ControlPlanePostgresState = {
      ...UNKNOWN_POSTGRES_STATE,
      running: `postgres:17-alpine@sha256:${'a'.repeat(64)}`,
      bundled: `postgres:19-alpine@sha256:${'b'.repeat(64)}`,
      upToDate: false,
      blocked: 'major-version-change',
      runningMajor: 17,
      support: 'unsupported',
      newInstallMajor: 19,
    };
    await expect(readUpdaterPostgres(await serve(async () => state))).resolves.toEqual(state);
  });

  it('reads an Updater from before the support catalog, with the newer fields unknown', async () => {
    // Server and Updater run different versions for the length of every self-update.
    const legacy = {
      running: `postgres:18-alpine@sha256:${'a'.repeat(64)}`,
      bundled: `postgres:19-alpine@sha256:${'b'.repeat(64)}`,
      upToDate: false,
      blocked: 'major-version-change',
    };
    await expect(readUpdaterPostgres(await serve(async () => legacy))).resolves.toEqual({
      ...UNKNOWN_POSTGRES_STATE,
      ...legacy,
    });
  });

  // The Server shows these to an operator deciding whether to touch a database, so a
  // payload that contradicts itself is worse than none: it lands as "unknown".
  it.each([
    ['an unknown field', { ...UNKNOWN_POSTGRES_STATE, extra: 1 }],
    ['a skipped major', { ...UNKNOWN_POSTGRES_STATE, runningMajor: 18, upgradeTo: 20 }],
    ['an unknown support value', { ...UNKNOWN_POSTGRES_STATE, support: 'forever' }],
    ['a version that is not one', { ...UNKNOWN_POSTGRES_STATE, runningVersion: '18.6; drop' }],
    [
      'up to date on different digests',
      {
        ...UNKNOWN_POSTGRES_STATE,
        running: `postgres:18-alpine@sha256:${'a'.repeat(64)}`,
        bundled: `postgres:18-alpine@sha256:${'b'.repeat(64)}`,
        upToDate: true,
      },
    ],
  ])('answers unknown for %s', async (_name, payload) => {
    await expect(readUpdaterPostgres(await serve(async () => payload))).resolves.toEqual(
      UNKNOWN_POSTGRES_STATE,
    );
  });
});
