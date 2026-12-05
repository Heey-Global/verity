import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDockerClient, DockerError } from '/app/packages/server/dist/docker.js';
import {
  readPostgresUpgrade,
  releasePostgresMajorUpgrade,
  revertPostgresMajorUpgrade,
  runPostgresMajorUpgrade,
  writePostgresUpgrade,
} from '/app/packages/server/dist/self-update/postgres-major-upgrade.js';

// A guided PostgreSQL major upgrade against real PostgreSQL images (ADR 0008 D14).
// Runs inside the candidate Server image against the CI daemon, for every upgrade the
// catalog offers: the copy, the fingerprint, the switch, the release and both ways back.
const docker = createDockerClient({ baseUrl: 'unix:///var/run/docker.sock' });
const from = process.env.VERITY_CI_PG_FROM ?? '';
const to = process.env.VERITY_CI_PG_TO ?? '';
const network = process.env.VERITY_CI_PG_NETWORK ?? '';
for (const image of [from, to]) assert.match(image, /^postgres:[0-9]+-alpine@sha256:[a-f0-9]{64}$/);
assert.match(network, /^[a-z0-9][a-z0-9_.-]*$/);
const major = (image) => Number(/^postgres:([0-9]+)/.exec(image)[1]);
const fromMajor = major(from);
const toMajor = major(to);
assert.equal(toMajor, fromMajor + 1);
const DATA = '/var/lib/postgresql';
const ROWS = 20000;
for (const image of [from, to]) await docker.pullImage(image);

const owned = { containers: new Set(), volumes: new Set() };
const ignoreMissing = async (work) => {
  try {
    await work();
  } catch (error) {
    if (!(error instanceof DockerError) || !/not_found/.test(error.kind)) throw error;
  }
};

/** Run one container to completion and return its output; a non-zero exit throws. */
async function run(spec) {
  const created = await docker.createContainer({
    name: `verity-ci-pgup-${randomUUID().slice(0, 12)}`,
    restartPolicy: 'no',
    platform: 'linux/amd64',
    ...spec,
  });
  try {
    await docker.startContainer(created.id);
    const code = await docker.waitContainer(created.id, { timeoutMs: 600000 });
    const output = await docker.containerLogs(created.id, 200);
    if (code !== 0) throw new Error(`${spec.image} exited ${String(code)}: ${output}`);
    return output.trim();
  } finally {
    await ignoreMissing(() => docker.removeContainer(created.id));
  }
}

/** A deployment's database: a compose-labelled server on the network, its data in a volume. */
async function deployment() {
  const name = `verity-ci-pgup-${randomBytes(4).toString('hex')}`;
  const password = randomBytes(16).toString('hex');
  const volume = `${name}-db`;
  await docker.ensureVolume(volume);
  owned.volumes.add(volume);
  const created = await docker.createContainer({
    image: from,
    name,
    platform: 'linux/amd64',
    labels: { 'com.docker.compose.service': name },
    env: [
      'POSTGRES_USER=verity',
      `POSTGRES_PASSWORD=${password}`,
      'POSTGRES_DB=verity',
      'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256',
    ],
    volumeMounts: [{ volume, target: DATA }],
    network,
    restartPolicy: 'unless-stopped',
  });
  owned.containers.add(name);
  await docker.startContainer(created.id);
  const sql = (image, query, user = 'verity', secret = password) =>
    run({
      image,
      entrypoint: ['psql'],
      command: [
        '-X',
        // Quiet: no command tag after `insert ... returning`.
        '-q',
        '-w',
        '-v',
        'ON_ERROR_STOP=1',
        '-h',
        name,
        '-U',
        user,
        '-d',
        'verity',
        '-tAc',
        query,
      ],
      env: [`PGPASSWORD=${secret}`, 'PGCONNECT_TIMEOUT=5'],
      network,
    });
  for (let attempt = 0; ; attempt += 1) {
    try {
      await sql(from, 'select 1');
      break;
    } catch (error) {
      if (attempt >= 60) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  // Data, an index, a sequence, a second login role with a grant, a database-level
  // setting and an ALTER SYSTEM setting: each travels by a different route.
  await sql(
    from,
    `create role verity_backup login password 'backup-secret';
     create table items (id bigserial primary key, name text not null, payload jsonb);
     insert into items (name, payload) select 'item-' || g, jsonb_build_object('g', g) from generate_series(1, ${String(ROWS)}) g;
     create index items_name on items (name);
     grant select on items to verity_backup;
     alter database verity set statement_timeout = '45s';`,
  );
  // ALTER SYSTEM refuses to run inside the implicit transaction of a multi-statement -c.
  await sql(from, `alter system set work_mem = '7MB'`);
  await sql(from, 'select pg_reload_conf()');
  const options = async () => ({
    docker,
    root,
    record: await readPostgresUpgrade(root),
    serverImage: process.env.VERITY_CI_IMAGE ?? 'verity-ci',
    deploymentId: 'verity-ci',
    network,
    platform: 'linux/amd64',
    user: '1000:1000',
    databaseUrl: `postgres://verity:${password}@${name}:5432/verity`,
    generation: 1,
    log: (message) => console.log(`  ${message}`),
  });
  const root = await mkdtemp(join(tmpdir(), 'pgup-'));
  const updateId = randomUUID();
  await writePostgresUpgrade(root, {
    format: 1,
    updateId,
    fromMajor,
    toMajor,
    fromImage: null,
    toImage: to,
    phase: 'requested',
    updatedAt: new Date().toISOString(),
    failure: null,
  });
  const serving = async () => {
    const inspect = await docker.inspectContainer(name);
    return inspect.image;
  };
  const listing = () =>
    run({
      image: from,
      entrypoint: ['sh', '-c'],
      command: [`ls -A ${DATA} | sort | tr '\\n' ' '`],
      user: '0:0',
      network: 'none',
      volumeMounts: [{ volume, target: DATA, readOnly: true }],
    });
  return { name, password, root, updateId, sql, options, serving, listing };
}

async function expectData(stack, image, expectedMajor) {
  const [count, maxId, version, timeout] = (
    await stack.sql(
      image,
      `select count(*), max(id), current_setting('server_version_num'), current_setting('statement_timeout') from items`,
    )
  ).split('|');
  assert.equal(Number(count), ROWS);
  assert.equal(Number(maxId), ROWS);
  assert.equal(Math.floor(Number(version) / 10000), expectedMajor);
  assert.equal(timeout, '45s');
  assert.equal(await stack.sql(image, 'show work_mem'), '7MB');
  // The second role logs in with its own password and keeps its grant.
  assert.equal(
    await stack.sql(image, 'select count(*) from items', 'verity_backup', 'backup-secret'),
    String(ROWS),
  );
}

/**
 * Docker that replaces the next worker of `role` with the shell script `replace` returns, once.
 * Workers are named `verity-managed-postgres-<role>-g<generation>`.
 */
function injecting(role, replace) {
  let armed = true;
  return {
    ...docker,
    createContainer: (spec) => {
      if (!armed || !spec.name.includes(`-${role}-g`)) return docker.createContainer(spec);
      armed = false;
      return docker.createContainer({
        ...spec,
        entrypoint: ['sh', '-c'],
        command: [replace(spec)],
      });
    },
  };
}
const failing = (role) => injecting(role, () => `echo injected ${role} failure; exit 3`);

/** The old major serves its untouched data, and nothing of the attempt is left visible. */
async function expectPutBack(stack) {
  assert.equal((await readPostgresUpgrade(stack.root)).phase, 'reverted');
  assert.equal(await stack.serving(), from);
  await expectData(stack, from, fromMajor);
}

async function scenario(title, body) {
  console.log(`${title}:`);
  await body();
  console.log(`  passed`);
}

try {
  await scenario(
    `${String(fromMajor)} → ${String(toMajor)} keeps every row, role and setting`,
    async () => {
      const stack = await deployment();
      await runPostgresMajorUpgrade(await stack.options());
      assert.equal((await readPostgresUpgrade(stack.root)).phase, 'switched');
      assert.equal(await stack.serving(), to);
      await expectData(stack, to, toMajor);
      await releasePostgresMajorUpgrade(await stack.options());
      assert.equal((await readPostgresUpgrade(stack.root)).phase, 'released');
      assert.equal(
        await stack.listing(),
        `.verity-previous-${String(fromMajor)}-${stack.updateId.slice(0, 8)} ${String(toMajor)}`,
      );
      // The sequence continues where the old cluster left it.
      assert.equal(
        await stack.sql(to, `insert into items (name) values ('after') returning id`),
        String(ROWS + 1),
      );
    },
  );

  await scenario('a rollback after the switch puts the old major back on its data', async () => {
    const stack = await deployment();
    await runPostgresMajorUpgrade(await stack.options());
    await revertPostgresMajorUpgrade(await stack.options());
    assert.equal((await readPostgresUpgrade(stack.root)).phase, 'reverted');
    assert.equal(await stack.serving(), from);
    await expectData(stack, from, fromMajor);
    assert.equal(
      await stack.listing(),
      `.verity-failed-${String(toMajor)}-${stack.updateId.slice(0, 8)} ${String(fromMajor)}`,
    );
  });

  await scenario('a failed copy leaves the old major serving and untouched', async () => {
    const stack = await deployment();
    const failing = {
      ...docker,
      createContainer: (spec) =>
        docker.createContainer(
          spec.name.includes('-upgrade-transfer-')
            ? { ...spec, command: ['-c', 'echo injected copy failure; exit 3'] }
            : spec,
        ),
    };
    await assert.rejects(
      runPostgresMajorUpgrade({ ...(await stack.options()), docker: failing }),
      /exited 3/,
    );
    assert.equal((await readPostgresUpgrade(stack.root)).phase, 'reverted');
    assert.equal(await stack.serving(), from);
    await expectData(stack, from, fromMajor);
    assert.equal(await stack.listing(), String(fromMajor));
  });
  // The content check: counts and structure stay equal, one value differs. Before the
  // content sum this copy would have been switched in with the changed value.
  await scenario('a copy with one changed value is refused and put back', async () => {
    const stack = await deployment();
    const tampering = injecting('upgrade-transfer', (spec) => {
      const script = spec.command.at(-1);
      const tampered = script.replace(
        'echo transferred',
        `psql -X -q -w -v ON_ERROR_STOP=1 -h "$NEW" -d "$OLDDB" -c "update items set name = 'changed' where id = 1"\necho transferred`,
      );
      // A reworded transfer script would make this a copy without the change.
      assert.notEqual(tampered, script, 'the transfer script no longer ends with its marker');
      return tampered;
    });
    await assert.rejects(
      runPostgresMajorUpgrade({ ...(await stack.options()), docker: tampering }),
      /does not match the original/,
    );
    await expectPutBack(stack);
    assert.equal(await stack.sql(from, `select name from items where id = 1`), 'item-1');
    assert.equal(await stack.listing(), String(fromMajor));
  });

  await scenario('a failed switch puts the old major back', async () => {
    const stack = await deployment();
    await assert.rejects(
      runPostgresMajorUpgrade({ ...(await stack.options()), docker: failing('upgrade-switch') }),
      /exited 3/,
    );
    await expectPutBack(stack);
  });

  // Once the release has started, the old cluster may have moved: the upgrade is finished,
  // never undone, and a repeat completes it.
  await scenario('a failed release is completed by the next attempt', async () => {
    const stack = await deployment();
    await runPostgresMajorUpgrade(await stack.options());
    await assert.rejects(
      releasePostgresMajorUpgrade({
        ...(await stack.options()),
        docker: failing('upgrade-release'),
      }),
      /exited 3/,
    );
    assert.equal((await readPostgresUpgrade(stack.root)).phase, 'releasing');
    // A rollback arriving now finishes the release instead of looking for the old cluster.
    await revertPostgresMajorUpgrade(await stack.options());
    assert.equal((await readPostgresUpgrade(stack.root)).phase, 'released');
    assert.equal(await stack.serving(), to);
    await expectData(stack, to, toMajor);
  });

  // The old major comes back first; moving the new cluster aside is cleanup. When that
  // cleanup fails, the record stays unsettled (other updates are held) until a repeat.
  await scenario('a put-back whose cleanup fails is settled by the next attempt', async () => {
    const stack = await deployment();
    await runPostgresMajorUpgrade(await stack.options());
    await revertPostgresMajorUpgrade({
      ...(await stack.options()),
      docker: failing('upgrade-revert'),
    });
    assert.equal((await readPostgresUpgrade(stack.root)).phase, 'reverting');
    assert.equal(await stack.serving(), from);
    await expectData(stack, from, fromMajor);
    await revertPostgresMajorUpgrade(await stack.options());
    await expectPutBack(stack);
    assert.equal(
      await stack.listing(),
      `.verity-failed-${String(toMajor)}-${stack.updateId.slice(0, 8)} ${String(fromMajor)}`,
    );
  });

  // A put-back that cannot even check the old cluster stops and is repeated as a whole.
  await scenario('a put-back that could not start is completed by the next attempt', async () => {
    const stack = await deployment();
    await runPostgresMajorUpgrade(await stack.options());
    await assert.rejects(
      revertPostgresMajorUpgrade({
        ...(await stack.options()),
        docker: injecting('upgrade-revert-check', () => 'echo injected worker failure; exit 2'),
      }),
      /exited 2/,
    );
    assert.equal((await readPostgresUpgrade(stack.root)).phase, 'reverting');
    await revertPostgresMajorUpgrade(await stack.options());
    await expectPutBack(stack);
  });

  console.log('PostgreSQL major upgrade smoke passed.');
} finally {
  // Best effort, each on its own: a cleanup failure must neither hide the scenario's
  // own error nor stop the removals after it.
  const remove = async (what, work) => {
    try {
      await work();
    } catch (error) {
      if (!(error instanceof DockerError) || !/not_found/.test(error.kind))
        console.error(
          `cleanup of ${what} failed: ${error instanceof Error ? error.message : error}`,
        );
    }
  };
  for (const name of owned.containers) await remove(name, () => docker.removeContainer(name));
  for (const volume of owned.volumes) await remove(volume, () => docker.removeVolume(volume));
}
