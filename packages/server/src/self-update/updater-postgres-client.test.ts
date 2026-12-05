import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writePostgresUpgrade, type PostgresUpgradeRecord } from './postgres-major-upgrade.js';
import { parsePostgresUpgradeView, readUpdaterPostgresUpgrade } from './updater-postgres-client.js';
import {
  startUpdaterStatusServer,
  UpdaterRequestError,
  type UpdaterStatusServer,
} from './updater-status.js';

const servers: UpdaterStatusServer[] = [];
afterEach(async () => Promise.all(servers.splice(0).map((server) => server.close())));

const record: PostgresUpgradeRecord = {
  format: 1,
  updateId: '0b6f1d6e-7f3a-4c55-9a51-2f1a3c4d5e6f',
  fromMajor: 18,
  toMajor: 19,
  fromImage: `postgres:18-alpine@sha256:${'1'.repeat(64)}`,
  toImage: `postgres:19-alpine@sha256:${'2'.repeat(64)}`,
  phase: 'reverted',
  updatedAt: '2026-12-05T08:00:00.000Z',
  failure: `postgres:19-alpine@sha256:${'2'.repeat(64)} exited 3: the copy does not match`,
};

async function serve() {
  const root = await mkdtemp(join(tmpdir(), 'verity-pg-upgrade-'));
  const socketPath = join(root, 'control', 'updater.sock');
  const token = 'a'.repeat(32);
  servers.push(await startUpdaterStatusServer({ socketPath, token, managedRoot: root }));
  return { root, call: { socketPath, token } };
}

describe('the latest PostgreSQL major upgrade, as the Server reads it', () => {
  it('reports no upgrade when none was ever requested', async () => {
    const { call } = await serve();
    await expect(readUpdaterPostgresUpgrade(call)).resolves.toBeNull();
  });

  it('carries phase and reason to the device, but never an image reference', async () => {
    const { root, call } = await serve();
    await writePostgresUpgrade(root, record);
    const view = await readUpdaterPostgresUpgrade(call);
    expect(view).toEqual({
      updateId: record.updateId,
      fromMajor: 18,
      toMajor: 19,
      phase: 'reverted',
      failure: 'postgres:19-alpine exited 3: the copy does not match',
      updatedAt: record.updatedAt,
    });
    // A device needs versions and a decision; digests stay between Server and Updater.
    expect(JSON.stringify(view)).not.toContain('sha256');
  });

  it('does not read a damaged record as "no upgrade"', async () => {
    const { root, call } = await serve();
    await writeFile(join(root, 'postgres-upgrade.json'), '{"format":1');
    await expect(readUpdaterPostgresUpgrade(call)).rejects.toBeInstanceOf(UpdaterRequestError);
  });

  it('refuses a view that widened to include the images', () => {
    const { updateId, fromMajor, toMajor, phase, failure, updatedAt } = record;
    const view = { updateId, fromMajor, toMajor, phase, failure, updatedAt };
    expect(parsePostgresUpgradeView(view)).toEqual(view);
    expect(parsePostgresUpgradeView({ ...view, toImage: record.toImage })).toBeNull();
    expect(parsePostgresUpgradeView({ ...view, phase: 'finished' })).toBeNull();
    expect(parsePostgresUpgradeView({ ...view, toMajor: 21 })).toBeNull();
  });
});
