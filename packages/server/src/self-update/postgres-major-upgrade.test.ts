import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { ContainerSpec } from '../docker.js';
import {
  POSTGRES_UPGRADE_FILE,
  POSTGRES_UPGRADE_SCRIPTS,
  assertPostgresUpgradeSettled,
  postgresUpgradeFor,
  pullRequestedPostgresUpgrade,
  readPostgresUpgrade,
  releasePostgresMajorUpgrade,
  revertPostgresMajorUpgrade,
  runPostgresMajorUpgrade,
  writePostgresUpgrade,
  type PostgresMajorUpgradeOptions,
  type PostgresUpgradeDocker,
  type PostgresUpgradeRecord,
} from './postgres-major-upgrade.js';

const OLD = `postgres:18-alpine@sha256:${'1'.repeat(64)}`;
const NEW = `postgres:19-alpine@sha256:${'2'.repeat(64)}`;
const UPDATE_ID = '0b5e7d2c-8f43-4a8e-9c1d-2f6a7b8c9d0e';
const NETWORK = 'verity-net';
const VOLUME = 'verity_verity-db';
const majorOf = (image: string): number => (image === NEW ? 19 : 18);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Under the worktree, not /tmp: the prepare script demands real free space. */
const REPO = fileURLToPath(new URL('../../../../', import.meta.url));

function temporary(): string {
  mkdirSync(join(REPO, '.cache'), { recursive: true });
  const root = mkdtempSync(join(REPO, '.cache', 'pg-upgrade-'));
  roots.push(root);
  return root;
}

interface Container {
  id: string;
  spec: Partial<ContainerSpec> & { name: string };
  image: string;
  running: boolean;
  env: string[];
  exitCode?: number;
  output?: string;
}

/**
 * Docker with one serving PostgreSQL. Volume scripts run for real against `volume`;
 * a staging server "initialises" its `PGDATA` there; clients answer from `answers`.
 */
function host(
  options: {
    fingerprints?: { old: string; new: string };
    servedMajorAfterSwitch?: number;
    failTransfer?: boolean;
    targetPulled?: boolean;
    oldBrokenAfterSwitch?: boolean;
    oldNeverServes?: boolean;
    failRevertMove?: boolean;
  } = {},
) {
  const volume = temporary();
  const state = temporary();
  mkdirSync(join(volume, '18', 'docker'), { recursive: true });
  writeFileSync(join(volume, '18', 'docker', 'PG_VERSION'), '18\n');
  writeFileSync(
    join(volume, '18', 'docker', 'pg_hba.conf'),
    'host all all 10.0.0.0/8 scram-sha-256\n',
  );
  const containers = new Map<string, Container>();
  const replaced: Array<{ image: string; env: Record<string, string> }> = [];
  const steps: string[] = [];
  let next = 0;
  const postgres: Container = {
    id: 'pg',
    spec: { name: 'verity-postgres-1', labels: { 'com.docker.compose.service': 'postgres' } },
    image: OLD,
    running: true,
    env: ['PGDATA=/var/lib/postgresql/18/docker', 'PG_MAJOR=18'],
  };
  containers.set(postgres.id, postgres);
  const fingerprints = options.fingerprints ?? {
    old: `fingerprint:3:${'a'.repeat(32)}`,
    new: `fingerprint:3:${'a'.repeat(32)}`,
  };

  const run = (container: Container): void => {
    const name = container.spec.name;
    const env = Object.fromEntries(
      (container.spec.env ?? []).map((entry) => [
        entry.split('=')[0],
        entry.slice(entry.indexOf('=') + 1),
      ]),
    );
    const role = /verity-managed-postgres-(.+)-g\d+$/.exec(name)?.[1] ?? name;
    steps.push(role);
    container.exitCode = 0;
    container.output = '';
    if (role === 'upgrade-revert' && options.failRevertMove === true) {
      container.exitCode = 1;
      container.output = 'mv: permission denied';
    } else if (
      container.spec.entrypoint?.[0] === 'sh' &&
      container.spec.volumeMounts?.length === 1
    ) {
      const script = String(container.spec.command?.[0]).replaceAll(
        POSTGRES_UPGRADE_SCRIPTS.root,
        volume,
      );
      try {
        container.output = execFileSync('sh', ['-c', script], {
          env: { PATH: process.env.PATH, ...env },
          encoding: 'utf8',
        });
      } catch (error) {
        container.exitCode = (error as { status: number }).status;
        container.output = String((error as { stdout: string }).stdout);
      }
    } else if (role === 'upgrade') {
      // The staging server initialises its cluster where PGDATA says.
      const pgdata = String(env.PGDATA).replace(POSTGRES_UPGRADE_SCRIPTS.root, volume);
      mkdirSync(pgdata, { recursive: true });
      writeFileSync(join(pgdata, 'PG_VERSION'), '19\n');
    } else if (role === 'upgrade-transfer') {
      if (options.failTransfer === true) {
        container.exitCode = 3;
        container.output =
          "psql:<stdin>:12: ERROR:  syntax error\nLINE 1: ALTER ROLE verity_backup WITH LOGIN PASSWORD 'SCRAM-SHA-256$4096:c2FsdA==$a2V5:c2VydmVy';";
      } else container.output = 'transferred';
    } else if (role === 'upgrade-check-old') container.output = fingerprints.old;
    else if (role === 'upgrade-check-new') container.output = fingerprints.new;
    else if (role === 'version') {
      const major =
        postgres.image === NEW ? (options.servedMajorAfterSwitch ?? 19) : majorOf(postgres.image);
      container.output = `${String(major)}0001`;
    } else if (role === 'proof') {
      if (
        postgres.image === OLD &&
        (options.oldNeverServes === true ||
          (options.oldBrokenAfterSwitch === true && replaced.length > 0))
      ) {
        container.exitCode = 2;
        container.output = 'psql: error: connection refused';
      } else container.output = '1';
    }
  };

  const docker: PostgresUpgradeDocker = {
    listContainers: async () =>
      [...containers.values()].map((item) => ({
        id: item.id,
        names: [item.spec.name],
        labels: item.spec.labels ?? {},
      })) as never,
    inspectContainer: async (id) => {
      const item = containers.get(id);
      if (item === undefined)
        throw Object.assign(new Error('gone'), { kind: 'container_not_found' });
      return {
        id,
        running: item.running,
        image: item.image,
        labels: item.spec.labels ?? {},
        env: item.env,
        networks: { [NETWORK]: { ipAddress: '10.0.0.2' } },
        mounts:
          item === postgres
            ? [{ type: 'volume', name: VOLUME, destination: '/var/lib/postgresql' }]
            : [],
      };
    },
    createContainer: async (spec) => {
      if (spec.image === NEW && options.targetPulled === false)
        throw new Error(`No such image: ${NEW}`);
      const id = `c${String(++next)}`;
      containers.set(id, { id, spec, image: spec.image, running: false, env: spec.env ?? [] });
      return { id } as never;
    },
    startContainer: async (id) => {
      const item = containers.get(id)!;
      item.running = true;
      run(item);
    },
    waitContainer: async (id) => containers.get(id)!.exitCode ?? 0,
    containerLogs: async (id) => containers.get(id)?.output ?? '',
    stopContainer: async (id) => {
      const item = containers.get(id);
      if (item !== undefined) item.running = false;
    },
    removeContainer: async (id) => {
      containers.delete(id);
    },
    imageExists: async (image) => image !== NEW || options.targetPulled !== false,
    inspectImageEnv: async (image) => [
      `PGDATA=/var/lib/postgresql/${String(majorOf(image))}/docker`,
      `PG_MAJOR=${String(majorOf(image))}`,
    ],
    inspectImageLabels: async () => ({}),
    replaceContainerImage: async (id, image, _labels, config) => {
      replaced.push({ image, env: config?.env ?? {} });
      const item = containers.get(id)!;
      item.image = image;
      item.env = Object.entries(config?.env ?? {}).map(([key, value]) => `${key}=${value}`);
      return id;
    },
  };

  const record: PostgresUpgradeRecord = {
    format: 1,
    updateId: UPDATE_ID,
    fromMajor: 18,
    toMajor: 19,
    fromImage: null,
    toImage: NEW,
    phase: 'requested',
    updatedAt: new Date(0).toISOString(),
    failure: null,
  };
  const options_ = async (): Promise<PostgresMajorUpgradeOptions> => ({
    docker,
    root: state,
    record: (await readPostgresUpgrade(state))!,
    serverImage: `ghcr.io/heey-global/verity/verity-server@sha256:${'3'.repeat(64)}`,
    deploymentId: 'managed-1',
    network: NETWORK,
    platform: 'linux/amd64',
    user: '1000:1000',
    databaseUrl: 'postgres://verity:secret@postgres:5432/verity',
    generation: 7,
    proofTimeoutMs: 0,
    sleep: async () => undefined,
  });
  return {
    volume,
    state,
    record,
    docker,
    postgres,
    replaced,
    steps,
    containers,
    options: options_,
  };
}

const listing = (volume: string): string[] =>
  execFileSync('ls', ['-A', volume], { encoding: 'utf8' }).split('\n').filter(Boolean).sort();

describe('a guided PostgreSQL major upgrade', () => {
  it('builds the new cluster beside the old one and switches the container onto it', async () => {
    const h = host();
    await writePostgresUpgrade(h.state, h.record);
    await runPostgresMajorUpgrade(await h.options());

    const record = await readPostgresUpgrade(h.state);
    expect(record).toMatchObject({ phase: 'switched', fromImage: OLD, failure: null });
    // The old cluster is untouched and still in place until the Server is activated.
    expect(listing(h.volume)).toEqual(['18', '19']);
    expect(readFileSync(join(h.volume, '19', 'docker', 'PG_VERSION'), 'utf8')).toBe('19\n');
    // Host access rules are files, not dump content; the entrypoint's defaults must not
    // replace them.
    expect(readFileSync(join(h.volume, '19', 'docker', 'pg_hba.conf'), 'utf8')).toBe(
      'host all all 10.0.0.0/8 scram-sha-256\n',
    );
    // PGDATA and PG_MAJOR come from the TARGET image, never inherited from the old
    // container: an inherited 18 path would have 19 initialise an empty cluster there.
    expect(h.replaced).toEqual([
      { image: NEW, env: { PGDATA: '/var/lib/postgresql/19/docker', PG_MAJOR: '19' } },
    ]);
    expect(h.steps.filter((step) => step.startsWith('upgrade'))).toEqual([
      'upgrade-prepare',
      'upgrade',
      'upgrade-transfer',
      'upgrade-check-old',
      'upgrade-check-new',
      'upgrade-switch',
    ]);
    // Nothing of the operation is left running beside the database.
    expect([...h.containers.keys()]).toEqual(['pg']);
  });

  it('initialises a passwordless staging server without asking for SCRAM', async () => {
    const h = host();
    const created: Array<{ name: string; env: string[] }> = [];
    const create = h.docker.createContainer.bind(h.docker);
    h.docker.createContainer = async (spec) => {
      created.push({ name: spec.name, env: spec.env ?? [] });
      return create(spec);
    };
    await writePostgresUpgrade(h.state, h.record);
    await runPostgresMajorUpgrade({
      ...(await h.options()),
      databaseUrl: 'postgres://verity@postgres:5432/verity',
    });
    const staging = created.find((item) => item.name === 'verity-managed-postgres-upgrade-g7')!;
    expect(staging.env).toContain('POSTGRES_HOST_AUTH_METHOD=trust');
    // initdb refuses SCRAM without a superuser password, so the server would never start.
    expect(staging.env.some((entry) => entry.includes('scram'))).toBe(false);
  });

  it('stages under PGDATA in a dot-directory the major detection does not see', async () => {
    const h = host();
    const created: Array<{ name: string; env: string[] }> = [];
    const create = h.docker.createContainer.bind(h.docker);
    h.docker.createContainer = async (spec) => {
      created.push({ name: spec.name, env: spec.env ?? [] });
      return create(spec);
    };
    await writePostgresUpgrade(h.state, h.record);
    await runPostgresMajorUpgrade(await h.options());
    // Read back from what the staging server was told, not restated.
    const detection = readFileSync(join(REPO, 'deploy/bin/verity-postgres-image'), 'utf8');
    expect(detection).toContain('/var/lib/postgresql/*/docker/PG_VERSION');
    expect(
      execFileSync('sh', ['-c', `cd ${h.volume} && echo */docker`], { encoding: 'utf8' }).trim(),
    ).toBe('18/docker 19/docker');
    expect(
      created.find((item) => item.name === 'verity-managed-postgres-upgrade-g7')?.env,
    ).toContain('PGDATA=/var/lib/postgresql/.verity-upgrade-19/docker');
  });

  it('puts back whatever reference the old container ran on', async () => {
    const h = host({ servedMajorAfterSwitch: 18 });
    h.postgres.image = 'docker.io/library/postgres:18-alpine';
    await writePostgresUpgrade(h.state, h.record);
    await expect(runPostgresMajorUpgrade(await h.options())).rejects.toThrow(/after the switch/);
    expect(h.replaced.map((entry) => entry.image)).toEqual([
      NEW,
      'docker.io/library/postgres:18-alpine',
    ]);
  });

  it('refuses a copy whose fingerprint differs and leaves the old major serving', async () => {
    const h = host({
      fingerprints: {
        old: `fingerprint:3:${'a'.repeat(32)}`,
        new: `fingerprint:2:${'b'.repeat(32)}`,
      },
    });
    await writePostgresUpgrade(h.state, h.record);
    await expect(runPostgresMajorUpgrade(await h.options())).rejects.toThrow(/does not match/);
    expect(await readPostgresUpgrade(h.state)).toMatchObject({
      phase: 'reverted',
      failure: expect.stringMatching(/does not match/) as unknown,
    });
    expect(h.replaced).toEqual([]);
    expect(h.postgres.image).toBe(OLD);
    expect(listing(h.volume)).toEqual(['18']);
  });

  it('discards a failed import without touching the old cluster', async () => {
    const h = host({ failTransfer: true });
    await writePostgresUpgrade(h.state, h.record);
    const failure = await runPostgresMajorUpgrade(await h.options()).catch((error: Error) => error);
    expect(String(failure)).toMatch(/exited 3/);
    // The role verifier psql echoes back never reaches the error, log or record.
    expect(String(failure)).not.toContain('c2FsdA');
    expect(JSON.stringify(await readPostgresUpgrade(h.state))).not.toContain('c2FsdA');
    expect(listing(h.volume)).toEqual(['18']);
    expect(readFileSync(join(h.volume, '18', 'docker', 'PG_VERSION'), 'utf8')).toBe('18\n');
  });

  it('puts the old major back when the switched server is not the new one', async () => {
    const h = host({ servedMajorAfterSwitch: 18 });
    await writePostgresUpgrade(h.state, h.record);
    await expect(runPostgresMajorUpgrade(await h.options())).rejects.toThrow(/after the switch/);
    expect(h.replaced.map((entry) => entry.image)).toEqual([NEW, OLD]);
    expect(h.replaced[1]!.env).toEqual({ PGDATA: '/var/lib/postgresql/18/docker', PG_MAJOR: '18' });
    expect(listing(h.volume)).toEqual(['.verity-failed-19-0b5e7d2c', '18']);
    expect((await readPostgresUpgrade(h.state))?.phase).toBe('reverted');
  });

  it('resumes an interrupted switch by proving it, not by switching twice', async () => {
    const h = host();
    await writePostgresUpgrade(h.state, h.record);
    await runPostgresMajorUpgrade(await h.options());
    await writePostgresUpgrade(h.state, {
      ...(await readPostgresUpgrade(h.state))!,
      phase: 'switching',
    });
    await runPostgresMajorUpgrade(await h.options());
    expect(h.replaced).toHaveLength(1);
    expect((await readPostgresUpgrade(h.state))?.phase).toBe('switched');
  });

  it('keeps the new major once released and retains the old cluster beside it', async () => {
    const h = host();
    await writePostgresUpgrade(h.state, h.record);
    await runPostgresMajorUpgrade(await h.options());
    await releasePostgresMajorUpgrade(await h.options());
    expect(listing(h.volume)).toEqual(['.verity-previous-18-0b5e7d2c', '19']);
    expect((await readPostgresUpgrade(h.state))?.phase).toBe('released');
    // A rollback after release has nothing to undo: the Server may have written to 19.
    await revertPostgresMajorUpgrade(await h.options());
    expect(h.replaced).toHaveLength(1);
    expect(listing(h.volume)).toEqual(['.verity-previous-18-0b5e7d2c', '19']);
  });

  it('keeps an upgrade that cannot be proven at activation able to be put back', async () => {
    const h = host();
    await writePostgresUpgrade(h.state, h.record);
    await runPostgresMajorUpgrade(await h.options());
    const serving = h.postgres.image;
    h.postgres.image = OLD; // the proof of the target now fails
    await expect(releasePostgresMajorUpgrade(await h.options())).rejects.toThrow(/not 19/);
    expect((await readPostgresUpgrade(h.state))?.phase).toBe('switched');
    expect(listing(h.volume)).toEqual(['18', '19']);
    h.postgres.image = serving;
  });

  it('keeps an upgrade whose release was interrupted after the old cluster moved', async () => {
    const h = host();
    await writePostgresUpgrade(h.state, h.record);
    await runPostgresMajorUpgrade(await h.options());
    await releasePostgresMajorUpgrade(await h.options());
    // As if the Updater died after RELEASE ran but before `released` was written.
    await writePostgresUpgrade(h.state, {
      ...(await readPostgresUpgrade(h.state))!,
      phase: 'releasing',
    });
    // The cutover's rollback finishes the release instead of looking for 18/.
    await revertPostgresMajorUpgrade(await h.options());
    expect(h.postgres.image).toBe(NEW);
    expect((await readPostgresUpgrade(h.state))?.phase).toBe('released');
    expect(listing(h.volume)).toEqual(['.verity-previous-18-0b5e7d2c', '19']);
  });

  it('rolls back without the target image when it was never pulled', async () => {
    const h = host({ targetPulled: false });
    await writePostgresUpgrade(h.state, h.record);
    await expect(runPostgresMajorUpgrade(await h.options())).rejects.toThrow(/was not pulled/);
    expect((await readPostgresUpgrade(h.state))?.phase).toBe('reverted');
    expect(h.postgres.image).toBe(OLD);
  });

  it('removes a staging server an interrupted handoff left under another generation', async () => {
    const h = host();
    await writePostgresUpgrade(h.state, { ...h.record, phase: 'staging', fromImage: OLD });
    await h.docker.createContainer({
      image: NEW,
      name: 'verity-managed-postgres-upgrade-g9',
      labels: {
        'verity.managed-deployment-id': 'managed-1',
        'verity.managed-role': 'postgres-upgrade',
        'verity.update-id': UPDATE_ID,
      },
    });
    // The rollback runs under the old generation, not the one that named the server.
    await revertPostgresMajorUpgrade({ ...(await h.options()), generation: 6 });
    expect([...h.containers.keys()]).toEqual(['pg']);
    expect((await readPostgresUpgrade(h.state))?.phase).toBe('reverted');
  });

  it('rolls back an untouched upgrade even when Docker does not answer', async () => {
    const h = host();
    await writePostgresUpgrade(h.state, h.record);
    h.docker.listContainers = async () => {
      throw new Error('Docker is not answering');
    };
    await revertPostgresMajorUpgrade(await h.options());
    expect(await readPostgresUpgrade(h.state)).toMatchObject({ phase: 'reverted' });
  });

  it('fails a resumed handoff whose upgrade was already put back', async () => {
    const h = host({ failTransfer: true });
    await writePostgresUpgrade(h.state, h.record);
    await expect(runPostgresMajorUpgrade(await h.options())).rejects.toThrow(/exited 3/);
    await expect(runPostgresMajorUpgrade(await h.options())).rejects.toThrow(
      /upgrade was put back: .*exited 3/,
    );
  });

  it('switches the new major back in when the old one starts but does not serve', async () => {
    const h = host({ oldBrokenAfterSwitch: true });
    await writePostgresUpgrade(h.state, h.record);
    await runPostgresMajorUpgrade(await h.options());
    await revertPostgresMajorUpgrade(await h.options());
    expect(h.replaced.map((entry) => entry.image)).toEqual([NEW, OLD, NEW]);
    // The new cluster was not moved aside before the old major had proven itself.
    expect(listing(h.volume)).toEqual(['.verity-previous-18-0b5e7d2c', '19']);
    expect((await readPostgresUpgrade(h.state))?.phase).toBe('released');
  });

  it('never starts the new major on a cluster the switch did not put in place', async () => {
    const h = host({ oldNeverServes: true });
    // Interrupted after `switching` was recorded but before the staged cluster moved.
    mkdirSync(join(h.volume, '.verity-upgrade-19', 'docker'), { recursive: true });
    writeFileSync(join(h.volume, '.verity-upgrade-19', 'docker', 'PG_VERSION'), '19\n');
    await writePostgresUpgrade(h.state, { ...h.record, phase: 'switching', fromImage: OLD });
    await expect(revertPostgresMajorUpgrade(await h.options())).rejects.toThrow();
    expect(h.replaced).toEqual([]);
    expect(listing(h.volume)).toEqual(['.verity-upgrade-19', '18']);
  });

  it('keeps a proven put-back when only moving the new cluster aside fails', async () => {
    const h = host({ failRevertMove: true });
    await writePostgresUpgrade(h.state, h.record);
    await runPostgresMajorUpgrade(await h.options());
    await revertPostgresMajorUpgrade(await h.options());
    expect(h.replaced.map((entry) => entry.image)).toEqual([NEW, OLD]);
    expect(h.postgres.image).toBe(OLD);
    // Not settled while 19/ is still in place: other operations are refused in
    // preparation until an operator settles the volume.
    expect((await readPostgresUpgrade(h.state))?.phase).toBe('reverting');
    expect(listing(h.volume)).toEqual(['18', '19']);
  });

  it('retries a put-back that failed for a passing reason instead of keeping the new major', async () => {
    const h = host();
    await writePostgresUpgrade(h.state, h.record);
    await runPostgresMajorUpgrade(await h.options());
    const list = h.docker.listContainers!.bind(h.docker);
    let calls = 0;
    // Only the first call fails: Docker is fine again by the time a fallback could act.
    h.docker.listContainers = async () => {
      calls += 1;
      if (calls === 1) throw new Error('Docker is briefly unavailable');
      return list();
    };
    await expect(revertPostgresMajorUpgrade(await h.options())).rejects.toThrow(/briefly/);
    expect(h.postgres.image).toBe(NEW);
    expect((await readPostgresUpgrade(h.state))?.phase).toBe('reverting');
    expect(listing(h.volume)).toEqual(['18', '19']);
    h.docker.listContainers = list;
    await revertPostgresMajorUpgrade(await h.options());
    expect(h.postgres.image).toBe(OLD);
    expect((await readPostgresUpgrade(h.state))?.phase).toBe('reverted');
  });

  it('keeps the proven new major when the old cluster cannot be put back', async () => {
    const h = host();
    await writePostgresUpgrade(h.state, h.record);
    await runPostgresMajorUpgrade(await h.options());
    execFileSync('mv', [join(h.volume, '18'), join(h.volume, '.elsewhere')]);
    // The rollback must still be able to bring the Server back, so it does not throw.
    await revertPostgresMajorUpgrade(await h.options());
    // Never the old image on a missing cluster, which would initialise an empty one.
    expect(h.replaced.map((entry) => entry.image)).toEqual([NEW]);
    expect(h.postgres.image).toBe(NEW);
    expect(await readPostgresUpgrade(h.state)).toMatchObject({
      phase: 'released',
      failure: expect.stringMatching(/could not be put back/) as unknown,
    });
    expect(listing(h.volume)).toEqual(['.elsewhere', '19']);
  });

  it('puts a switched but unreleased upgrade back when the cutover rolls back', async () => {
    const h = host();
    await writePostgresUpgrade(h.state, h.record);
    await runPostgresMajorUpgrade(await h.options());
    await revertPostgresMajorUpgrade(await h.options());
    expect(h.postgres.image).toBe(OLD);
    expect(listing(h.volume)).toEqual(['.verity-failed-19-0b5e7d2c', '18']);
    expect(await readPostgresUpgrade(h.state)).toMatchObject({
      phase: 'reverted',
      failure: 'the Server update was rolled back',
    });
  });

  it('never moves a directory it did not create when reverting before the switch', async () => {
    const h = host();
    mkdirSync(join(h.volume, '19'));
    await writePostgresUpgrade(h.state, h.record);
    await expect(runPostgresMajorUpgrade(await h.options())).rejects.toThrow(
      /already holds a PostgreSQL 19 directory/,
    );
    expect(listing(h.volume)).toEqual(['18', '19']);
  });

  it('copies globals without the bootstrap role and the database with --create', () => {
    // The real script against stand-ins that behave like the client tools in the
    // respects it depends on; pg_dumpall in particular takes a connection string with -d.
    const bin = temporary();
    const log = join(bin, 'log');
    const tool = (name: string, body: string) =>
      writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> ${log}\n${body}\n`, {
        mode: 0o755,
      });
    tool('pg_isready', 'exit 0');
    tool(
      'pg_dumpall',
      `prev=; for a in "$@"; do if [ "$prev" = -d ] && ! echo "$a" | grep -q =; then echo 'missing "=" after' >&2; exit 1; fi; prev=$a; done
printf 'SET x = 1;\nCREATE ROLE "Verity-App";\nALTER ROLE "Verity-App" WITH SUPERUSER;\nCREATE ROLE verity_backup;\n'`,
    );
    tool('pg_dump', `printf 'CREATE DATABASE verity;\n'`);
    tool(
      'psql',
      `case "$*" in
  *pg_database*) echo 0 ;;
  *"CREATE ROLE %I"*) echo 'CREATE ROLE "Verity-App";' ;;
  *) cat >> ${join(bin, 'restored')} ;;
esac`,
    );
    execFileSync('bash', ['-c', POSTGRES_UPGRADE_SCRIPTS.transfer], {
      env: {
        PATH: `${bin}:${String(process.env.PATH)}`,
        PGUSER: 'Verity-App',
        OLD: 'postgres',
        OLDDB: 'verity',
        NEW: 'staging',
        FROM: '18',
        TO: '19',
      },
      stdio: 'pipe',
    });
    const restored = readFileSync(join(bin, 'restored'), 'utf8');
    expect(restored).not.toContain('CREATE ROLE "Verity-App";');
    expect(restored).toContain('ALTER ROLE "Verity-App" WITH SUPERUSER;');
    expect(restored).toContain('CREATE ROLE verity_backup;');
    expect(restored).toContain('CREATE DATABASE verity;');
    expect(readFileSync(log, 'utf8')).toMatch(/^pg_dump .*--create/m);
  });

  it('refuses to start without room for a second cluster', () => {
    const volume = temporary();
    mkdirSync(join(volume, '18', 'docker'), { recursive: true });
    writeFileSync(join(volume, '18', 'docker', 'PG_VERSION'), '18\n');
    const script = POSTGRES_UPGRADE_SCRIPTS.prepare
      .replaceAll(POSTGRES_UPGRADE_SCRIPTS.root, volume)
      .replace("df -Pk . | awk 'NR == 2 {print $4}'", 'echo 1000');
    let failure: { status: number; stdout: string } | undefined;
    try {
      execFileSync('sh', ['-c', script], {
        env: { PATH: process.env.PATH, FROM: '18', TO: '19' },
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (error) {
      failure = error as { status: number; stdout: string };
    }
    expect(failure?.status).toBe(4);
    expect(failure?.stdout).toMatch(/needs \d+ KiB free in the data volume, 1000 KiB available/);
  });

  it('pulls the target of a requested upgrade before the window, and nothing else', async () => {
    const h = host();
    const pulled: string[] = [];
    const pull = async (image: string) => {
      pulled.push(image);
    };
    expect(await pullRequestedPostgresUpgrade(h.state, UPDATE_ID, pull)).toBeUndefined();
    await writePostgresUpgrade(h.state, h.record);
    // A record some other operation left behind is never this update's concern.
    const other = '11111111-1111-4111-8111-111111111111';
    expect(await pullRequestedPostgresUpgrade(h.state, other, pull)).toBeUndefined();
    expect(await pullRequestedPostgresUpgrade(h.state, UPDATE_ID, pull)).toBe(NEW);
    await writePostgresUpgrade(h.state, { ...h.record, phase: 'released' });
    await pullRequestedPostgresUpgrade(h.state, UPDATE_ID, pull);
    expect(pulled).toEqual([NEW]);
    await writePostgresUpgrade(h.state, h.record);
    await expect(
      pullRequestedPostgresUpgrade(h.state, UPDATE_ID, async () => {
        throw new Error('registry unreachable');
      }),
    ).rejects.toThrow('registry unreachable');
  });

  it('refuses other operations, before any window, while an upgrade is unsettled', async () => {
    const h = host();
    const other = '11111111-1111-4111-8111-111111111111';
    await assertPostgresUpgradeSettled(h.state, other);
    for (const phase of ['requested', 'released', 'reverted'] as const) {
      await writePostgresUpgrade(h.state, { ...h.record, phase });
      await assertPostgresUpgradeSettled(h.state, other);
    }
    await writePostgresUpgrade(h.state, { ...h.record, phase: 'reverting', fromImage: OLD });
    await expect(assertPostgresUpgradeSettled(h.state, other)).rejects.toThrow(/unsettled/);
    // The upgrade's own operation is not refused by its own record.
    await assertPostgresUpgradeSettled(h.state, UPDATE_ID);
  });

  it('treats a damaged record as a stop, never as "no upgrade"', async () => {
    const h = host();
    writeFileSync(join(h.state, POSTGRES_UPGRADE_FILE), `{"format":1,"updateId":"${UPDATE_ID}"`);
    await expect(readPostgresUpgrade(h.state)).rejects.toThrow(/damaged/);
    await expect(postgresUpgradeFor(h.state, UPDATE_ID)).rejects.toThrow(/damaged/);
    // Which operation a damaged record named cannot be known, so it stops them all.
    await expect(
      postgresUpgradeFor(h.state, '11111111-1111-4111-8111-111111111111'),
    ).rejects.toThrow(/damaged/);
    expect(existsSync(join(h.state, POSTGRES_UPGRADE_FILE))).toBe(true);
  });
});
