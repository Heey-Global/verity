import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { initializeManagedDeployment, readManagedDeployment } from './managed-deployment.js';
import { UNKNOWN_POSTGRES_STATE } from './postgres-image.js';
import {
  offeredPostgresUpgrade,
  readPostgresUpgrade,
  writePostgresUpgrade,
} from './postgres-major-upgrade.js';
import { createPostgresUpgradeHooks } from './postgres-upgrade-cutover.js';
import { failUpdate, readUpdateJournal, type UpdateJournal } from './update-journal.js';
import {
  acceptPostgresUpgrade,
  parsePostgresUpgradeRequest,
  type UpdaterPostgresOptions,
} from './updater-postgres.js';
import { UPDATER_CONTROL_ROUTES } from './updater-status.js';

const SERVER = `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`;
const PG19 = `postgres:19-alpine@sha256:${'2'.repeat(64)}`;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(overrides: Partial<UpdaterPostgresOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'verity-updater-postgres-'));
  roots.push(root);
  const managedRoot = join(root, 'managed');
  await mkdir(managedRoot, { mode: 0o700 });
  await chmod(managedRoot, 0o700);
  await initializeManagedDeployment({
    root: managedRoot,
    deploymentId: 'managed-1',
    spec: {
      image: SERVER,
      environment: [{ name: 'DATABASE_URL', source: { kind: 'env', name: 'DATABASE_URL' } }],
      mounts: [
        { source: { kind: 'volume', name: 'verity-data' }, target: '/srv/verity', readOnly: false },
        {
          source: { kind: 'volume', name: 'verity-agent-gateway-control' },
          target: '/run/verity-agent-gateway',
          readOnly: false,
        },
        {
          source: { kind: 'bind', path: '/var/run/docker.sock' },
          target: '/var/run/docker.sock',
          readOnly: false,
        },
      ],
      user: { uid: 1000, gid: 1000, supplementaryGids: [1101] },
      restart: 'unless-stopped',
      network: 'verity-net',
      platform: { os: 'linux', architecture: 'amd64' },
      security: { noNewPrivileges: true, readOnlyRootFilesystem: false, capAdd: ['CHOWN'] },
    },
  });
  const accepted: UpdateJournal[] = [];
  const options: UpdaterPostgresOptions = {
    managedRoot,
    postgres: async () => ({
      ...UNKNOWN_POSTGRES_STATE,
      running: `postgres:18-alpine@sha256:${'1'.repeat(64)}`,
      runningMajor: 18,
      upgradeTo: 19,
    }),
    postgresUpgradeImage: async () => ({ image: PG19 }),
    onOperationAccepted: (journal) => {
      accepted.push(journal);
    },
    now: () => 0,
    ...overrides,
  };
  return { managedRoot, options, accepted };
}

describe('the PostgreSQL upgrade request', () => {
  it('is a control route behind the same token as the others', () => {
    expect(UPDATER_CONTROL_ROUTES).toContain('POST /v1/postgres/upgrade');
  });

  it('accepts only an idempotency key and a target major', () => {
    expect(parsePostgresUpgradeRequest('{"idempotencyKey":"k1","toMajor":19}')).toEqual({
      idempotencyKey: 'k1',
      toMajor: 19,
    });
    for (const body of [
      null,
      'not json',
      '{"idempotencyKey":"k1"}',
      '{"idempotencyKey":"k1","toMajor":"19"}',
      '{"idempotencyKey":"k1","toMajor":19,"image":"postgres:19"}',
    ])
      expect(parsePostgresUpgradeRequest(body)).toBeNull();
  });

  it('journals a cutover to the installed Server with the upgrade bound to it', async () => {
    const { managedRoot, options, accepted } = await fixture();
    const { operation } = await acceptPostgresUpgrade(options, {
      idempotencyKey: 'k1',
      toMajor: 19,
    });
    const journal = (await readUpdateJournal(managedRoot))!;
    const deployment = await readManagedDeployment(managedRoot);
    expect(deployment.managed && deployment.spec.image).toBe(SERVER);
    // Same digest on both sides: only the database moves, which is what lets a
    // rollback after activation keep the new major.
    expect(journal).toMatchObject({ previousDigest: SERVER, targetDigest: SERVER });
    expect(operation.updateId).toBe(journal.updateId);
    expect(await readPostgresUpgrade(managedRoot)).toMatchObject({
      updateId: journal.updateId,
      fromMajor: 18,
      toMajor: 19,
      toImage: PG19,
      phase: 'requested',
    });
    expect(accepted).toEqual([]); // started by the route after answering, not here
  });

  it('answers a repeated request with the same operation', async () => {
    const { options } = await fixture();
    const first = await acceptPostgresUpgrade(options, { idempotencyKey: 'k1', toMajor: 19 });
    const again = await acceptPostgresUpgrade(options, { idempotencyKey: 'k1', toMajor: 19 });
    expect(again.operation.updateId).toBe(first.operation.updateId);
  });

  it('refuses a major the installed release does not offer to the running one', async () => {
    const { options } = await fixture();
    await expect(
      acceptPostgresUpgrade(options, { idempotencyKey: 'k1', toMajor: 20 }),
    ).rejects.toMatchObject({ status: 409, code: 'not-offered' });
    const refused = await fixture({ postgresUpgradeImage: async () => ({ refused: 'no' }) });
    await expect(
      acceptPostgresUpgrade(refused.options, { idempotencyKey: 'k1', toMajor: 19 }),
    ).rejects.toMatchObject({ status: 409, code: 'not-offered' });
    // A cluster a Debian image created belongs to a user the Alpine copy cannot act as.
    const debian = await fixture({
      postgres: async () => ({
        ...UNKNOWN_POSTGRES_STATE,
        running: `postgres:18@sha256:${'1'.repeat(64)}`,
        runningMajor: 18,
        upgradeTo: 19,
      }),
    });
    await expect(
      acceptPostgresUpgrade(debian.options, { idempotencyKey: 'k1', toMajor: 19 }),
    ).rejects.toMatchObject({ code: 'not-offered' });
    const unknown = await fixture({ postgres: async () => UNKNOWN_POSTGRES_STATE });
    await expect(
      acceptPostgresUpgrade(unknown.options, { idempotencyKey: 'k1', toMajor: 19 }),
    ).rejects.toMatchObject({ code: 'not-offered' });
  });

  it('never offers an upgrade from before the PostgreSQL 18 data layout', async () => {
    expect(await offeredPostgresUpgrade({}, SERVER, 17, 18)).toEqual({
      refused: 'PostgreSQL 17 predates the layout the upgrade needs',
    });
  });

  it('offers only Alpine targets, whose shell the copy relies on', async () => {
    const debian = `postgres:19@sha256:${'2'.repeat(64)}`;
    const docker = {
      inspectImageLabels: async () => ({
        'org.verity.postgres-support': Buffer.from(
          JSON.stringify({
            schemaVersion: 1,
            newInstallMajor: 19,
            majors: [
              {
                major: 18,
                image: `postgres:18-alpine@sha256:${'1'.repeat(64)}`,
                support: 'ending',
              },
              { major: 19, image: debian, support: 'supported' },
            ],
            upgrades: [{ from: 18, to: 19 }],
          }),
        ).toString('base64'),
      }),
    };
    expect(await offeredPostgresUpgrade(docker, SERVER, 18, 19)).toEqual({
      refused: `${debian} is not an Alpine image the upgrade can run in`,
    });
  });

  it('judges the offer again under the lease', async () => {
    let calls = 0;
    const { options } = await fixture({
      // The first answer is read before the lease; by the time it is held, the host
      // has moved on, as after an upgrade that finished in between.
      postgres: async () => ({
        ...UNKNOWN_POSTGRES_STATE,
        running: `postgres:18-alpine@sha256:${'1'.repeat(64)}`,
        runningMajor: (calls += 1) === 1 ? 18 : 19,
        upgradeTo: 19,
      }),
    });
    await expect(
      acceptPostgresUpgrade(options, { idempotencyKey: 'k1', toMajor: 19 }),
    ).rejects.toMatchObject({ code: 'not-offered' });
  });

  it('shares the single operation slot with Server updates', async () => {
    const { options } = await fixture();
    await acceptPostgresUpgrade(options, { idempotencyKey: 'k1', toMajor: 19 });
    await expect(
      acceptPostgresUpgrade(options, { idempotencyKey: 'k2', toMajor: 19 }),
    ).rejects.toMatchObject({ status: 409, code: 'operation-in-progress' });
  });

  it('refuses a new upgrade while an earlier one left the volume unsettled', async () => {
    const { managedRoot, options } = await fixture();
    await acceptPostgresUpgrade(options, { idempotencyKey: 'k1', toMajor: 19 });
    await failUpdate(managedRoot, 'requested', 'test');
    const record = (await readPostgresUpgrade(managedRoot))!;
    await writePostgresUpgrade(managedRoot, { ...record, phase: 'switched' });
    await expect(
      acceptPostgresUpgrade(options, { idempotencyKey: 'k2', toMajor: 19 }),
    ).rejects.toMatchObject({ code: 'operation-in-progress' });
  });
});

describe('the cutover hooks', () => {
  it('act only on the operation the record is bound to, and only without a Server change', async () => {
    const { managedRoot } = await fixture();
    const updateId = '0b5e7d2c-8f43-4a8e-9c1d-2f6a7b8c9d0e';
    await writePostgresUpgrade(managedRoot, {
      format: 1,
      updateId,
      fromMajor: 18,
      toMajor: 19,
      fromImage: null,
      toImage: PG19,
      phase: 'requested',
      updatedAt: new Date(0).toISOString(),
      failure: null,
    });
    const calls: string[] = [];
    const hooks = (journal: { updateId: string; previousDigest: string; targetDigest: string }) =>
      createPostgresUpgradeHooks({
        docker: {} as never,
        managedRoot,
        journal,
        deploymentId: 'managed-1',
        network: 'verity-net',
        platform: 'linux/amd64',
        user: '1000:1000',
        run: async (options) => {
          calls.push(`run:${options.record.updateId}:${String(options.generation)}`);
        },
        release: async () => {
          calls.push('release');
        },
        revert: async () => {
          calls.push('revert');
        },
      });
    const other = `ghcr.io/heey-global/verity/verity-server@sha256:${'b'.repeat(64)}`;
    let reads = 0;
    const url = async () => {
      reads += 1;
      return 'postgres://verity:x@postgres:5432/verity';
    };
    expect(
      await hooks({ updateId, previousDigest: SERVER, targetDigest: other }).handoff(url, 2),
    ).toBe(false);
    expect(
      await hooks({
        updateId: '11111111-1111-4111-8111-111111111111',
        previousDigest: SERVER,
        targetDigest: SERVER,
      }).handoff(url, 2),
    ).toBe(false);
    // An ordinary update never asks for the database URL.
    expect(reads).toBe(0);
    const bound = hooks({ updateId, previousDigest: SERVER, targetDigest: SERVER });
    expect(await bound.handoff(url, 2)).toBe(true);
    expect(await bound.activate(url, 2)).toBe(true);
    expect(await bound.rollback(url, 1)).toBe(true);
    expect(calls).toEqual([`run:${updateId}:2`, 'release', 'revert']);

    // A damaged record must not hold the Server rollback down; the volume is left alone.
    await writeFile(join(managedRoot, 'postgres-upgrade.json'), `{"updateId":"${updateId}"`);
    calls.length = 0;
    expect(await bound.rollback(url, 1)).toBe(true);
    expect(calls).toEqual([]);
    await expect(bound.handoff(url, 2)).rejects.toThrow(/damaged/);
  });
});
