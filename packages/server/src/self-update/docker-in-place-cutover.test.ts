import { recoverRetirement } from './retirement.js';
import { advanceCompanionReconciliation } from './update-journal.js';
import fs, { readdir, readFile, utimes, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { createEmbeddedDb } from '@verity/store/testing';
import { latestMigrationKey, migrateToLatest } from '@verity/store';
import { sql } from 'kysely';
import { SERVER_COMPAT } from './compat.js';
import type { ContainerSpec } from '../docker.js';
import { dockerStandbyPromotion } from './docker-in-place-cutover.js';
import { dockerUpdatePreparation } from './docker-update-preparation.js';
import { readManagedDeployment } from './managed-deployment.js';
import { MANAGED_SERVER_NAME } from './managed-server-owner.js';
import { createUpdateJournalCutoverStore, resumeUpdateCutover } from './update-cutover.js';
import {
  archiveUpdateJournal,
  setRetirementPending,
  beginUpdate,
  readUpdateJournal,
} from './update-journal.js';
import { resumeUpdatePreparation } from './update-preparation.js';
import { createStandbyExchange, type StandbyExchange } from './standby-directive.js';
import {
  adoptedDeployment,
  DEPLOYMENT_ID,
  ENVIRONMENT,
  newImage,
  oldImage,
  type FakeDaemon,
} from './managed-daemon.test-helper.js';

/** An adopted deployment serving the old digest with its standby prepared. */
async function prepared(currentGeneration = 0) {
  const { root, daemon, oldContainerId } = await adoptedDeployment('docker-in-place-cutover');
  await beginUpdate({
    root,
    deploymentId: DEPLOYMENT_ID,
    idempotencyKey: 'request-1',
    previousDigest: oldImage,
    targetDigest: newImage,
    currentGeneration,
  });
  const journal = await resumeUpdatePreparation(
    root,
    await dockerUpdatePreparation({
      managedRoot: root,
      docker: daemon.docker,
      environment: ENVIRONMENT,
      verifyImage: async () => Promise.resolve(),
    }),
  );
  return { root, daemon, journal, oldContainerId };
}

const gateways = new WeakMap<
  FakeDaemon,
  { maintenance: boolean; backend: string; switches: string[]; drains: number[] }
>();

const gatewayControl = (daemon: FakeDaemon) => {
  const state = gateways.get(daemon) ?? {
    maintenance: false,
    backend: MANAGED_SERVER_NAME,
    switches: [],
    drains: [],
  };
  gateways.set(daemon, state);
  return {
    status: async () => ({ maintenance: state.maintenance, backend: { host: state.backend } }),
    enterMaintenance: async () => {
      state.maintenance = true;
    },
    leaveMaintenance: async () => {
      state.maintenance = false;
    },
    drain: async (timeoutMs: number) => {
      state.drains.push(timeoutMs);
    },
    switchBackend: async (host: string) => {
      if (!state.maintenance) throw new Error('switch requires maintenance');
      state.backend = host;
      state.switches.push(host);
    },
  };
};

const cutover = (root: string, daemon: FakeDaemon, sleep = async () => Promise.resolve()) =>
  dockerStandbyPromotion({
    managedRoot: root,
    docker: daemon.docker,
    environment: ENVIRONMENT,
    readinessTimeoutMs: 5_000,
    observeMs: 100,
    observeTimeoutMs: 5_000,
    sleep,
    activate: async () => Promise.resolve(),
    gateway: gatewayControl(daemon),
  });

describe('standby promotion cutover', () => {
  it('executes the generated rollback schema probe against actual applied migrations', async () => {
    const { root, daemon } = await prepared();
    daemon.exitCodes.set('verity-managed-probe-ready-g1', 1);
    await expect(resumeUpdateCutover(await cutover(root, daemon))).rejects.toThrow();
    const spec = vi
      .mocked(daemon.docker.createContainer)
      .mock.calls.map(([created]) => created)
      .find((created) => created.name === 'verity-managed-probe-rollback-schema-g1');
    expect(spec?.entrypoint).toEqual(['node']);
    expect(spec?.command?.slice(0, 2)).toEqual(['--input-type=module', '--eval']);
    const source = spec!.command![2]!;
    const executable = source.replace(
      /import \{ ([^}]+) \} from '([^']+)';/g,
      (_match, names: string, path: string) =>
        `const { ${names} } = imports[${JSON.stringify(path)}];`,
    );
    const db = createEmbeddedDb();
    const close = vi.fn(async () => undefined);
    const processStub = {
      env: { DATABASE_URL: 'test-only' },
      exitCode: undefined as number | undefined,
    };
    const execute = async (compat = SERVER_COMPAT) => {
      processStub.exitCode = undefined;
      await runInNewContext(`(async () => { ${executable} })()`, {
        process: processStub,
        imports: {
          '/app/packages/store/dist/index.js': {
            createPostgresDb: () => ({ selectFrom: db.selectFrom.bind(db), destroy: close }),
          },
          '/app/packages/server/dist/self-update/compat.js': { SERVER_COMPAT: compat },
        },
      });
      return processStub.exitCode;
    };
    try {
      await migrateToLatest(db);
      expect(await execute()).toBe(0);
      // Candidate activation can advance beyond the retained image's window.
      // A passing same-build fixture must not weaken this cross-version refusal.
      expect(
        await execute({
          ...SERVER_COMPAT,
          schema: { ...SERVER_COMPAT.schema, max: SERVER_COMPAT.schema.min },
        }),
      ).toBe(1);
      const future = `${latestMigrationKey()}_future`;
      await sql`insert into kysely_migration (name, timestamp) values (${future}, ${new Date().toISOString()})`.execute(
        db,
      );
      expect(await execute()).toBe(1);
      await sql`drop table kysely_migration`.execute(db);
      expect(await execute()).toBe(1);
      expect(close).toHaveBeenCalledTimes(4);
    } finally {
      await db.destroy();
    }
  });

  it('restores traffic even when the rollback marker cannot be created', async () => {
    const { root, daemon } = await prepared();
    await writeFile(join(root, '.rollback-target-g1-verity-managed-server'), 'obstructed');
    daemon.exitCodes.set('verity-managed-probe-ready-g1', 1);
    await expect(resumeUpdateCutover(await cutover(root, daemon))).rejects.toThrow();
    expect((await readUpdateJournal(root))?.phase).toBe('rolled-back');
    expect(gateways.get(daemon)).toMatchObject({
      maintenance: false,
      backend: MANAGED_SERVER_NAME,
    });
  });
  it('keeps maintenance and candidate authority when rollback schema preflight fails', async () => {
    const { root, daemon } = await prepared();
    daemon.exitCodes.set('verity-managed-probe-ready-g1', 1);
    daemon.exitCodes.set('verity-managed-probe-rollback-schema-g1', 1);
    await expect(resumeUpdateCutover(await cutover(root, daemon))).rejects.toThrow();
    const state = await readManagedDeployment(root);
    expect(state.managed && state.spec.image).toBe(newImage);
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'rollback-activating-old' });
    expect(gateways.get(daemon)?.maintenance).toBe(true);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('exited');
    expect(daemon.names()).not.toContain('verity-managed-probe-rollback-schema-g1');
    expect(daemon.docker.createContainer).toHaveBeenCalledWith(
      expect.objectContaining({
        image: oldImage,
        name: 'verity-managed-probe-rollback-schema-g1',
        env: [`DATABASE_URL=${ENVIRONMENT.DATABASE_URL}`],
        entrypoint: ['node'],
        readOnlyRootfs: true,
        binds: [],
        volumeMounts: [],
        restartPolicy: 'no',
      }),
    );
    await expect(resumeUpdateCutover(await cutover(root, daemon))).rejects.toThrow();
    const retried = await readManagedDeployment(root);
    expect(retried.managed && retried.spec.image).toBe(newImage);
    expect(gateways.get(daemon)?.maintenance).toBe(true);
  });

  it('promotes the generation-qualified candidate and retires the old Server', async () => {
    const { root, daemon, journal } = await prepared();
    await expect(resumeUpdateCutover(await cutover(root, daemon))).resolves.toMatchObject({
      phase: 'committed',
    });

    const state = await readManagedDeployment(root);
    expect(state.managed && state.spec.image).toBe(newImage);
    // The sealed authority is what survives a reboot, so it — not the journal —
    // is what makes the update durable.
    expect(daemon.spec('verity-managed-server-g1')?.image).toBe(newImage);
    expect(daemon.status('verity-managed-server-g1')).toBe('running');
    expect(daemon.names()).toEqual(['verity-managed-server-g1']);
    expect(daemon.find('verity-managed-server-g1')).toBe(journal.candidate?.containerId);
    expect(daemon.find(MANAGED_SERVER_NAME)).toBeUndefined();
    expect(gateways.get(daemon)).toMatchObject({
      maintenance: false,
      backend: 'verity-managed-server-g1',
      drains: [30_000],
    });
  });

  it('retires stopped leftover Servers of this deployment and keeps their logs', async () => {
    const { root, daemon } = await prepared(9);
    const serverSpec = daemon.spec(MANAGED_SERVER_NAME)!;
    // A bootstrap-era Server an earlier retirement never removed, stopped.
    const leftover = await daemon.docker.createContainer({
      ...serverSpec,
      labels: { ...serverSpec.labels, 'verity.generation': '7' },
      name: 'verity-managed-server-g7',
    });
    await daemon.docker.stopContainer(leftover.id);
    // Created but never started: possibly a concurrent repair's, so it stays.
    await daemon.docker.createContainer({
      ...serverSpec,
      name: 'verity-managed-server-g6',
      labels: { ...serverSpec.labels, 'verity.generation': '6' },
    });
    // A running Server under another name is not this cutover's to stop.
    const running = await daemon.docker.createContainer({
      ...serverSpec,
      name: 'verity-managed-server-g9',
    });
    await daemon.docker.startContainer(running.id);
    // Another deployment's Server on the same daemon is never touched.
    await daemon.docker.createContainer({
      ...serverSpec,
      name: 'verity-managed-server-g8',
      labels: { ...serverSpec.labels, 'verity.managed-deployment-id': 'other-deployment' },
    });
    daemon.logs.set(MANAGED_SERVER_NAME, 'old generation said goodbye\n');
    daemon.logs.set('verity-managed-server-g7', 'leftover token=ghp_' + 'x'.repeat(36) + '\n');

    await expect(resumeUpdateCutover(await cutover(root, daemon))).resolves.toMatchObject({
      phase: 'committed',
    });

    expect(daemon.names()).toEqual([
      'verity-managed-server-g10',
      'verity-managed-server-g6',
      'verity-managed-server-g8',
      'verity-managed-server-g9',
    ]);
    const logs = join(root, 'server-logs');
    expect((await readdir(logs)).sort()).toEqual([
      'verity-managed-server-g7.log',
      'verity-managed-server.log',
    ]);
    expect(await readFile(join(logs, 'verity-managed-server.log'), 'utf8')).toContain(
      'old generation said goodbye',
    );
    expect(await readFile(join(logs, 'verity-managed-server-g7.log'), 'utf8')).not.toContain(
      'ghp_' + 'x'.repeat(36),
    );
  });

  it('preserves a leftover that restarts while its logs are archived', async () => {
    const { root, daemon } = await prepared(9);
    const leftover = await daemon.docker.createContainer({
      ...daemon.spec(MANAGED_SERVER_NAME)!,
      labels: { ...daemon.spec(MANAGED_SERVER_NAME)!.labels, 'verity.generation': '7' },
      name: 'verity-managed-server-g7',
    });
    await daemon.docker.stopContainer(leftover.id);
    vi.mocked(daemon.docker.containerLogs!).mockImplementation(async (id) => {
      if (id === leftover.id) await daemon.docker.startContainer(id);
      return '';
    });

    await expect(resumeUpdateCutover(await cutover(root, daemon))).resolves.toMatchObject({
      phase: 'committed',
    });
    expect(daemon.status('verity-managed-server-g7')).toBe('running');
    expect(daemon.docker.removeStoppedContainer).not.toHaveBeenCalledWith(leftover.id);
    expect(vi.mocked(daemon.docker.removeContainer).mock.calls.map(([id]) => id)).not.toContain(
      leftover.id,
    );
  });

  it('never lets leftover log copies evict the retired generation logs', async () => {
    const { root, daemon } = await prepared(9);
    const serverSpec = daemon.spec(MANAGED_SERVER_NAME)!;
    for (const name of [
      'verity-managed-server-g5',
      'verity-managed-server-g6',
      'verity-managed-server-g7',
    ])
      await daemon.docker.stopContainer(
        (
          await daemon.docker.createContainer({
            ...serverSpec,
            name,
            labels: { ...serverSpec.labels, 'verity.generation': name.slice(-1) },
          })
        ).id,
      );
    daemon.logs.set(MANAGED_SERVER_NAME, 'the retired generation\n');
    daemon.logs.set('verity-managed-server-g5', 'leftover five\n');
    daemon.logs.set('verity-managed-server-g6', 'leftover six\n');
    // g7 stopped long ago and has nothing in the window: no empty copy is written.

    await resumeUpdateCutover(await cutover(root, daemon));

    expect(daemon.names()).toEqual(['verity-managed-server-g10']);
    const kept = await readdir(join(root, 'server-logs'));
    expect(kept).toHaveLength(2);
    expect(kept).toContain('verity-managed-server.log');
    expect(kept).not.toContain('verity-managed-server-g7.log');
  });

  it('preserves a prior archive when older leftovers and the predecessor arrive together', async () => {
    const { root, daemon } = await prepared(9);
    const logs = join(root, 'server-logs');
    await mkdir(logs);
    await writeFile(join(logs, 'verity-managed-server-g8.log'), 'recent');
    const spec = daemon.spec(MANAGED_SERVER_NAME)!;
    const name = 'verity-managed-server-g5';
    const old = await daemon.docker.createContainer({
      ...spec,
      name,
      labels: { ...spec.labels, 'verity.generation': '5' },
    });
    await daemon.docker.stopContainer(old.id);
    daemon.logs.set(name, 'older');
    daemon.logs.set(MANAGED_SERVER_NAME, 'latest');
    await resumeUpdateCutover(await cutover(root, daemon));
    expect((await readdir(logs)).sort()).toEqual([
      'verity-managed-server-g8.log',
      'verity-managed-server.log',
    ]);
  });
  it('keeps only the two most recent retired Server logs', async () => {
    const { root, daemon } = await prepared();
    daemon.logs.set(MANAGED_SERVER_NAME, 'retired\n');
    const logs = join(root, 'server-logs');
    await mkdir(logs, { recursive: true });
    for (const [name, age] of [
      ['verity-managed-server-g3.log', 1],
      ['verity-managed-server-g4.log', 2],
      ['unrelated.txt', 9],
    ] as const) {
      await writeFile(join(logs, name), name);
      const at = new Date(Date.now() - age * 3_600_000);
      await utimes(join(logs, name), at, at);
    }
    await resumeUpdateCutover(await cutover(root, daemon));
    expect((await readdir(logs)).sort()).toEqual([
      'unrelated.txt',
      'verity-managed-server-g4.log',
      'verity-managed-server.log',
    ]);
  });

  it('still retires the old Server when its logs cannot be read', async () => {
    const { root, daemon } = await prepared();
    vi.mocked(daemon.docker.containerLogs!).mockRejectedValue(new Error('log driver none'));
    await expect(resumeUpdateCutover(await cutover(root, daemon))).resolves.toMatchObject({
      phase: 'committed',
    });
    expect(daemon.names()).toEqual(['verity-managed-server-g1']);
  });

  it('restores traffic when stopping the old Server fails before it is fenced', async () => {
    const { root, daemon } = await prepared();
    daemon.docker.stopContainer = async () => {
      throw new Error('daemon busy');
    };

    await expect(resumeUpdateCutover(await cutover(root, daemon))).rejects.toThrow('daemon busy');
    expect(gateways.get(daemon)).toMatchObject({ maintenance: false });
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'quiescing-old' });
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
  });

  it('restores traffic on a resumed quiesce that inherited maintenance', async () => {
    const { root, daemon } = await prepared();
    gateways.set(daemon, {
      maintenance: true,
      backend: MANAGED_SERVER_NAME,
      switches: [],
      drains: [],
    });
    daemon.docker.stopContainer = async () => {
      throw new Error('daemon busy');
    };

    await expect(resumeUpdateCutover(await cutover(root, daemon))).rejects.toThrow('daemon busy');
    expect(gateways.get(daemon)).toMatchObject({ maintenance: false });
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
  });

  it('probes readiness from a throwaway container that carries no deployment state', async () => {
    const { root, daemon } = await prepared();
    await resumeUpdateCutover(await cutover(root, daemon));
    const created = (
      daemon.docker.createContainer as unknown as { mock: { calls: [ContainerSpec][] } }
    ).mock.calls.map(([spec]) => spec);
    const probes = created.filter((spec) => spec.name.startsWith('verity-managed-probe-'));
    expect(probes.map((spec) => spec.name)).toEqual([
      'verity-managed-probe-ready-g1',
      'verity-managed-probe-observe-g1',
      'verity-managed-probe-observe-g1',
    ]);
    for (const probe of probes)
      expect(probe).toMatchObject({
        image: newImage,
        command: ['readiness-probe'],
        network: 'verity-net',
        restartPolicy: 'no',
        readOnlyRootfs: true,
        binds: [],
        volumeMounts: [],
        capAdd: [],
        groupAdd: [],
        securityOpt: ['no-new-privileges=true'],
        env: [
          'VERITY_READINESS_PROBE_URL=http://verity-managed-server-g1:8082/healthz',
          'VERITY_READINESS_PROBE_TIMEOUT_MS=5000',
        ],
      });
  });

  it('rolls back to the previous digest when the new generation never serves', async () => {
    const { root, daemon } = await prepared();
    daemon.exitCodes.set('verity-managed-probe-ready-g1', 1);
    daemon.logs.set('verity-managed-probe-ready-g1', 'connect ECONNREFUSED');
    daemon.logs.set('verity-managed-server-g1', 'startup failed: database unavailable');

    await expect(resumeUpdateCutover(await cutover(root, daemon))).rejects.toMatchObject({
      message: expect.stringMatching(/readiness probe \(ready\) failed with exit code 1/),
      diagnostics: expect.stringContaining('startup failed: database unavailable'),
    });

    const state = await readManagedDeployment(root);
    expect(state.managed && state.spec.image).toBe(oldImage);
    expect(daemon.spec(MANAGED_SERVER_NAME)?.image).toBe(oldImage);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    expect(daemon.names()).toEqual([MANAGED_SERVER_NAME]);
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'rolled-back' });
  });

  it('proves the retained Server on its own endpoint and budget, not the candidate’s', async () => {
    // A caller that forces a rollback by pointing the candidate probe at
    // something unserved must not thereby poison the proof that the old
    // generation came back — the live smoke does exactly this, and probing the
    // restored Server on the dead port reported a rollback that had in fact
    // succeeded.
    const { root, daemon } = await prepared();
    daemon.exitCodes.set('verity-managed-probe-ready-g1', 1);

    await expect(
      resumeUpdateCutover(
        await dockerStandbyPromotion({
          managedRoot: root,
          docker: daemon.docker,
          environment: ENVIRONMENT,
          probeUrl: 'http://verity-managed-server:8099/healthz',
          rollbackProbe: {
            url: 'http://verity-managed-server:8082/healthz',
            readinessTimeoutMs: 30_000,
          },
          readinessTimeoutMs: 5_000,
          observeMs: 100,
          observeTimeoutMs: 5_000,
          sleep: async () => Promise.resolve(),
          activate: async () => Promise.resolve(),
          gateway: gatewayControl(daemon),
        }),
      ),
    ).rejects.toThrow(/readiness probe \(ready\) failed/);

    const created = (
      daemon.docker.createContainer as unknown as { mock: { calls: [ContainerSpec][] } }
    ).mock.calls.map(([spec]) => spec);
    const env = (name: string) => created.find((spec) => spec.name === name)?.env;
    expect(env('verity-managed-probe-ready-g1')).toEqual([
      'VERITY_READINESS_PROBE_URL=http://verity-managed-server-g1:8099/healthz',
      'VERITY_READINESS_PROBE_TIMEOUT_MS=5000',
    ]);
    expect(env('verity-managed-probe-rollback-old-g1')).toEqual([
      `VERITY_READINESS_PROBE_URL=http://${MANAGED_SERVER_NAME}:8082/healthz`,
      'VERITY_READINESS_PROBE_TIMEOUT_MS=30000',
    ]);
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'rolled-back' });
  });

  it('suppresses restart churn when the retained rollback generation is unhealthy', async () => {
    const { root, daemon } = await prepared();
    daemon.exitCodes.set('verity-managed-probe-ready-g1', 1);
    daemon.exitCodes.set('verity-managed-probe-rollback-old-g1', 1);

    await expect(resumeUpdateCutover(await cutover(root, daemon))).rejects.toBeInstanceOf(
      AggregateError,
    );
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('exited');
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'rollback-activating-old' });
  });

  it('restores the still-old generation when activation itself fails', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const deps = await cutover(root, daemon);
    // Quiesce stops rather than removes, so the pre-activation window recovers
    // by starting the very same container back up.
    await deps.quiesceOld({
      operationId: 'update-1',
      phase: 'quiescing-old',
      oldGeneration: 0,
      candidateGeneration: 1,
      oldContainerId,
      candidateContainerId: 'f'.repeat(64),
    });
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('exited');

    await deps.activateOld({
      operationId: 'update-1',
      phase: 'rollback-activating-old',
      oldGeneration: 0,
      candidateGeneration: 1,
      oldContainerId,
      candidateContainerId: 'f'.repeat(64),
    });
    expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
  });

  /**
   * The rollback leg restarts the RETAINED container by id. It does not rebuild
   * it, and it does not judge it against the sealed spec.
   *
   * That is correct as written, and it is load-bearing rather than incidental.
   * `activateOld` re-seals the PREVIOUS digest and then brings back the container
   * that was serving before the attempt — a container this same operation stopped
   * moments ago, so it is by construction the right one. A rollback that started
   * comparing it to the spec would put the fatal refusal back inside the cutover,
   * at the one point where there is nothing left to fall back to: the candidate
   * has been quiesced, the Gateway is mid-flight, and a throw here strands the
   * deployment with no Server at all.
   *
   * Pinned with a difference the comparison would call structural, so the test
   * fails under any comparison anyone might add rather than only a lenient one.
   */
  it('restarts the retained Server by id without re-comparing it to the sealed spec', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const deps = await cutover(root, daemon);
    const state = {
      operationId: 'update-1',
      phase: 'rollback-activating-old' as const,
      oldGeneration: 0,
      candidateGeneration: 1,
      oldContainerId,
      candidateContainerId: 'f'.repeat(64),
    };
    await deps.quiesceOld({ ...state, phase: 'quiescing-old' });
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('exited');

    // A variable the sealed spec does not supply and the image does not bake:
    // `describeManagedContainerMismatch` calls that structural, and
    // `reconcileManagedServer` refuses it running or stopped.
    const retained = daemon.spec(MANAGED_SERVER_NAME)!;
    retained.env = [...(retained.env ?? []), 'NODE_OPTIONS=--require /injected.js'];

    await deps.activateOld(state);
    expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
  });

  it('re-runs activation after a crash without duplicating or losing the Server', async () => {
    const { root, daemon, journal, oldContainerId } = await prepared();
    const deps = await cutover(root, daemon);
    const state = {
      operationId: journal.updateId,
      phase: 'activating-candidate' as const,
      oldGeneration: 0,
      candidateGeneration: 1,
      oldContainerId,
      candidateContainerId: journal.candidate!.containerId,
    };
    await deps.activateCandidate(state);
    const first = daemon.find('verity-managed-server-g1');
    // Exactly what a SIGKILL between the action and its journal transition does.
    await deps.activateCandidate(state);
    expect(daemon.find('verity-managed-server-g1')).toBe(first);
    expect(daemon.names()).toEqual([MANAGED_SERVER_NAME, 'verity-managed-server-g1']);
    const advanced = await readManagedDeployment(root);
    expect(advanced.managed && advanced.spec.image).toBe(newImage);
  });

  it('quiesces only the journal-bound candidate and never the old Server', async () => {
    const { root, daemon, journal, oldContainerId } = await prepared();
    const deps = await cutover(root, daemon);
    const state = {
      operationId: journal.updateId,
      phase: 'rollback-quiescing-candidate' as const,
      oldGeneration: 0,
      candidateGeneration: 1,
      oldContainerId,
      candidateContainerId: journal.candidate!.containerId,
    };
    await deps.quiesceCandidate(state);
    expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
    expect(daemon.status('verity-managed-server-g1')).toBe('exited');
  });

  it('replays route switches safely after either response is lost', async () => {
    const { root, daemon, journal, oldContainerId } = await prepared();
    const deps = await cutover(root, daemon);
    const state = {
      operationId: journal.updateId,
      phase: 'switching-gateway' as const,
      oldGeneration: 0,
      candidateGeneration: 1,
      oldContainerId,
      candidateContainerId: journal.candidate!.containerId,
    };
    await deps.quiesceOld(state);
    await deps.activateCandidate(state);
    await deps.switchGatewayToCandidate(state);
    await deps.switchGatewayToCandidate(state);
    expect(gateways.get(daemon)).toMatchObject({
      backend: 'verity-managed-server-g1',
      maintenance: false,
    });

    await deps.quiesceCandidate(state);
    await deps.activateOld(state);
    daemon.exitCodes.set('verity-managed-probe-rollback-old-g1', 1);
    await expect(deps.switchGatewayToOld(state)).rejects.toThrow('readiness probe');
    expect(gateways.get(daemon)?.backend).toBe('verity-managed-server-g1');
    daemon.exitCodes.set('verity-managed-probe-rollback-old-g1', 0);
    await daemon.docker.stopContainer(oldContainerId);
    await deps.switchGatewayToOld(state);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    await deps.switchGatewayToOld(state);
    expect(gateways.get(daemon)).toMatchObject({
      backend: MANAGED_SERVER_NAME,
      maintenance: false,
    });
    expect(daemon.names()).toEqual([MANAGED_SERVER_NAME]);
  });

  it.each([true, false])(
    'commits when the predecessor disappears during observation (resume %s)',
    async (resume) => {
      const { root, daemon, oldContainerId } = await prepared();
      const deps = await cutover(root, daemon);
      await expect(
        resumeUpdateCutover({
          ...deps,
          observeCandidate: async (state) => {
            await daemon.docker.removeContainer(oldContainerId);
            if (resume) gateways.get(daemon)!.backend = MANAGED_SERVER_NAME;
            const current = resume ? await cutover(root, daemon) : deps;
            await current.observeCandidate(state);
          },
        }),
      ).resolves.toMatchObject({ phase: 'committed' });
      expect(daemon.status('verity-managed-server-g1')).toBe('running');
      expect(gateways.get(daemon)).toMatchObject({
        maintenance: false,
        backend: 'verity-managed-server-g1',
      });
    },
  );

  it('restores traffic from a recorded missing numbered predecessor during observation', async () => {
    const { root, daemon, oldContainerId } = await prepared(1);
    const spec = daemon.spec(MANAGED_SERVER_NAME)!;
    await daemon.docker.removeContainer(oldContainerId);
    const name = 'verity-managed-server-g1';
    const old = await daemon.docker.createContainer({
      ...spec,
      name,
      labels: { ...spec.labels, 'verity.generation': '1' },
    });
    await daemon.docker.startContainer(old.id);
    gatewayControl(daemon);
    gateways.get(daemon)!.backend = name;
    const deps = await cutover(root, daemon);
    await expect(
      resumeUpdateCutover({
        ...deps,
        observeCandidate: async (state) => {
          await daemon.docker.removeContainer(old.id);
          gateways.get(daemon)!.backend = name;
          await (await cutover(root, daemon)).observeCandidate(state);
        },
      }),
    ).resolves.toMatchObject({ phase: 'committed' });
    expect(gateways.get(daemon)?.backend).toBe('verity-managed-server-g2');
  });
  it('preserves the candidate when the rollback hostname changes owners', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const deps = await cutover(root, daemon);
    const list = vi.mocked(daemon.docker.listContainers!).getMockImplementation()!;
    await expect(
      resumeUpdateCutover({
        ...deps,
        observeCandidate: async (state) => {
          vi.mocked(daemon.docker.listContainers!).mockImplementation(async () =>
            (await list()).map((item) =>
              item.id === oldContainerId ? { ...item, id: 'f'.repeat(64) } : item,
            ),
          );
          gateways.get(daemon)!.backend = MANAGED_SERVER_NAME;
          await deps.observeCandidate(state);
        },
      }),
    ).rejects.toThrow('Unconfirmed candidate route');
    expect((await readUpdateJournal(root))?.phase).toBe('observing-candidate');
    expect(daemon.status('verity-managed-server-g1')).toBe('running');
  });
  it('observes under restored traffic before committing', async () => {
    const { root, daemon } = await prepared();
    let observing = false;
    const deps = await cutover(root, daemon, async () => {
      if (!observing) return;
      expect(gateways.get(daemon)).toMatchObject({
        maintenance: false,
        backend: 'verity-managed-server-g1',
      });
      daemon.exitCodes.set('verity-managed-probe-observe-g1', 1);
    });
    await expect(
      resumeUpdateCutover({
        ...deps,
        observeCandidate: async (state) => {
          gateways.get(daemon)!.maintenance = true;
          observing = true;
          await deps.observeCandidate(state);
        },
      }),
    ).rejects.toThrow('readiness probe');
    expect((await readUpdateJournal(root))?.phase).toBe('rolled-back');
  });
  it.each([true, false])('rejects a restart (before observation %s)', async (early) => {
    const { root, daemon } = await prepared();
    let restarted = early;
    const deps = await cutover(root, daemon, async () => {
      restarted = true;
    });
    await expect(
      resumeUpdateCutover({
        ...deps,
        observeCandidate: async (state) => {
          const inspect = vi.mocked(daemon.docker.inspectContainer).getMockImplementation()!;
          vi.mocked(daemon.docker.inspectContainer).mockImplementation(async (id) => {
            const live = await inspect(id);
            return id === state.candidateContainerId && restarted
              ? { ...live, startedAt: new Date(5000).toISOString() }
              : live;
          });
          await deps.observeCandidate(state);
        },
      }),
    ).rejects.toThrow('Unconfirmed candidate route');
    expect((await readUpdateJournal(root))?.phase).toBe('rolled-back');
  });
  it.each(['gone', 'dead'])('keeps observation retryable with a %s predecessor', async (mode) => {
    const { root, daemon, oldContainerId } = await prepared();
    const deps = await cutover(root, daemon);
    await expect(
      resumeUpdateCutover({
        ...deps,
        observeCandidate: async (state) => {
          if (mode === 'gone') await daemon.docker.removeContainer(oldContainerId);
          else {
            const inspect = vi.mocked(daemon.docker.inspectContainer).getMockImplementation()!;
            vi.mocked(daemon.docker.inspectContainer).mockImplementation(async (id) => {
              const live = await inspect(id);
              return id === oldContainerId ? { ...live, running: false, status: 'dead' } : live;
            });
          }
          gateways.get(daemon)!.backend = 'unknown';
          await deps.observeCandidate(state);
        },
      }),
    ).rejects.toThrow('Unconfirmed candidate route');
    expect(daemon.status('verity-managed-server-g1')).toBe('running');
    expect((await readUpdateJournal(root))?.phase).toBe('observing-candidate');
    gateways.get(daemon)!.backend = MANAGED_SERVER_NAME;
    await expect(resumeUpdateCutover(await cutover(root, daemon))).resolves.toMatchObject({
      phase: 'committed',
    });
  });

  it('continues when the predecessor disappears at key handoff', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const deps = await cutover(root, daemon);
    const result = await resumeUpdateCutover({
      ...deps,
      handoffKey: async (state) => {
        await daemon.docker.removeContainer(oldContainerId);
        await deps.handoffKey(state);
      },
    });
    expect(result.phase).toBe('committed');
  });
  it('refuses to start when the running Server cannot be identified', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    await daemon.docker.removeContainer(oldContainerId);
    await expect(cutover(root, daemon)).rejects.toThrow(/cannot identify the running managed/);
  });

  /**
   * A probe that never returns a verdict is the worst shape this path has: the
   * old generation is stopped, so an executor that simply keeps waiting leaves
   * the deployment in maintenance. The wait is bounded by
   * the executor's own budget, and the stuck probe container is force-removed on
   * the way out rather than left occupying its reserved name.
   */
  it('gives up on a probe that never finishes and rolls back', async () => {
    const { root, daemon } = await prepared();
    const wait = daemon.docker.waitContainer!.bind(daemon.docker);
    daemon.docker.waitContainer = async (id: string) =>
      id === daemon.find('verity-managed-probe-ready-g1')
        ? new Promise<number>(() => undefined)
        : wait(id);

    await expect(
      resumeUpdateCutover(
        await dockerStandbyPromotion({
          managedRoot: root,
          docker: daemon.docker,
          environment: ENVIRONMENT,
          readinessTimeoutMs: 1_000,
          probeGraceMs: 10,
          observeMs: 0,
          observeTimeoutMs: 1_000,
          sleep: async () => Promise.resolve(),
          activate: async () => Promise.resolve(),
          gateway: gatewayControl(daemon),
        }),
      ),
    ).rejects.toThrow(/readiness probe \(ready\) did not finish within 1010ms/);

    const state = await readManagedDeployment(root);
    expect(state.managed && state.spec.image).toBe(oldImage);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    expect(daemon.names()).toEqual([MANAGED_SERVER_NAME]);
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'rolled-back' });
  });

  /**
   * Every other test here injects a `sleep`, which hides what this one is about:
   * the observation window can be the ONLY pending work in the Updater process,
   * because startup recovery runs before the control boundary opens. An
   * `unref`'d timer would let Node run the loop dry and exit mid-cutover, and
   * the restart would resume at the same phase and exit again — an update that
   * never commits and never rolls back.
   */
  it('observes with a timer that keeps the process alive', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const deps = await dockerStandbyPromotion({
      managedRoot: root,
      docker: daemon.docker,
      environment: ENVIRONMENT,
      readinessTimeoutMs: 5_000,
      observeMs: 20,
      observeTimeoutMs: 5_000,
      gateway: gatewayControl(daemon),
    });
    const state = await createUpdateJournalCutoverStore(root, oldContainerId).read();
    await daemon.docker.startContainer(state.candidateContainerId);
    const timers = (): number =>
      process.getActiveResourcesInfo().filter((resource) => resource === 'Timeout').length;

    const before = timers();
    gateways.get(daemon)!.backend = 'verity-managed-server-g1';
    const observing = deps.observeCandidate(state);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(timers()).toBe(before + 1);
    await observing;
  });
});

/**
 * The standby directive (ADR 0008 D9) replaces the container stop with a live
 * quiesce: the outgoing Server gives up its generation, its pools and its
 * listeners but keeps its process, its memory and its unlocked key. Every
 * property here has to hold both ways, because a Server from an image that
 * predates the directive never answers one and the container stop stays the
 * fallback path forever.
 */
describe('standby promotion against a Server that answers the directive', () => {
  /** A Server that follows the directive the instant the cutover publishes it —
   *  what the follower loop does, minus the polling. */
  function following(): StandbyExchange {
    const exchange = createStandbyExchange();
    return {
      ...exchange,
      request: (operationId, directive) => {
        exchange.request(operationId, directive);
        exchange.acknowledge(operationId, directive);
      },
    };
  }

  const OPERATION = 'generation-1';
  const ids = (fn: unknown): string[] =>
    (fn as { mock: { calls: [string][] } }).mock.calls.map(([id]) => id);
  /** Adoption itself starts the old container, so only what happens from here
   *  on says anything about the cutover. */
  const since = (fn: unknown): (() => string[]) => {
    const before = ids(fn).length;
    return () => ids(fn).slice(before);
  };

  const standbyCutover = (
    root: string,
    daemon: FakeDaemon,
    standby: StandbyExchange,
    standbyTimeoutMs = 5_000,
  ) =>
    dockerStandbyPromotion({
      managedRoot: root,
      docker: daemon.docker,
      environment: ENVIRONMENT,
      readinessTimeoutMs: 5_000,
      observeMs: 100,
      observeTimeoutMs: 5_000,
      sleep: async () => Promise.resolve(),
      activate: async () => Promise.resolve(),
      gateway: gatewayControl(daemon),
      standby,
      standbyTimeoutMs,
    });

  const cutoverState = (
    oldContainerId: string,
    phase: 'quiescing-old' | 'rollback-activating-old',
  ) =>
    ({
      operationId: 'update-1',
      phase,
      oldGeneration: 0,
      candidateGeneration: 1,
      oldContainerId,
      candidateContainerId: 'f'.repeat(64),
    }) as const;

  /** The point of the whole exercise: the maintenance window no longer contains
   *  a container stop, so there is a live process for a rollback to return to. */
  it('keeps inherited maintenance until the predecessor confirms serving', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const deps = await standbyCutover(root, daemon, createStandbyExchange(), 0);
    gateways.get(daemon)!.maintenance = true;
    vi.mocked(daemon.docker.listContainers!).mockRejectedValue(new Error('inventory unavailable'));
    await expect(deps.quiesceOld(cutoverState(oldContainerId, 'quiescing-old'))).rejects.toThrow(
      'inventory unavailable',
    );
    expect(gateways.get(daemon)?.maintenance).toBe(true);
  });
  it('rejects shared serving authority when responder discovery fails', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const deps = await standbyCutover(root, daemon, following());
    gateways.get(daemon)!.maintenance = true;
    vi.mocked(daemon.docker.listContainers!).mockRejectedValue(new Error('inventory unavailable'));
    gateways.get(daemon)!.maintenance = true;
    await expect(deps.quiesceOld(cutoverState(oldContainerId, 'quiescing-old'))).rejects.toThrow(
      'inventory unavailable',
    );
    expect(gateways.get(daemon)?.maintenance).toBe(true);
  });

  it('rejects a second running predecessor before accepting a shared acknowledgement', async () => {
    const { root, daemon, oldContainerId } = await prepared(9);
    const other = await daemon.docker.createContainer({
      ...daemon.spec(MANAGED_SERVER_NAME)!,
      name: 'verity-managed-server-g7',
    });
    await daemon.docker.startContainer(other.id);
    const deps = await standbyCutover(root, daemon, following());
    gateways.get(daemon)!.maintenance = true;
    await expect(deps.quiesceOld(cutoverState(oldContainerId, 'quiescing-old'))).rejects.toThrow(
      'Multiple possible standby responders',
    );
    expect(gateways.get(daemon)?.maintenance).toBe(true);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
  });

  it('leaves the old Server running once it gives up the control plane', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const standby = following();
    const deps = await standbyCutover(root, daemon, standby);

    await deps.quiesceOld(cutoverState(oldContainerId, 'quiescing-old'));

    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    expect(ids(daemon.docker.stopContainer)).not.toContain(oldContainerId);
    // Asked only after the drain, and under the generation the candidate is
    // being promoted into — the id the old Server reads out of the directive.
    expect(gateways.get(daemon)).toMatchObject({ maintenance: true, drains: [30_000] });
    expect(standby.requested(OPERATION)).toBe('quiesced');
  });

  /** A Server that cannot or will not quiesce is still in the way of the
   *  candidate, so the bounded wait buys a second of downtime and then does
   *  what this phase always did. */
  it('stops a Server that does not answer within the window', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const deaf = createStandbyExchange();
    const deps = await standbyCutover(root, daemon, deaf, 10);

    await deps.quiesceOld(cutoverState(oldContainerId, 'quiescing-old'));

    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('exited');
    expect(deaf.requested(OPERATION)).toBe('quiesced');
  });

  /** An acknowledgement of the other state is not an acknowledgement. */
  it('stops a Server that answers with the state it was not asked for', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const exchange = createStandbyExchange();
    const wrong: StandbyExchange = {
      ...exchange,
      request: (operationId) => exchange.acknowledge(operationId, 'serving'),
    };
    const deps = await standbyCutover(root, daemon, wrong, 10);

    await deps.quiesceOld(cutoverState(oldContainerId, 'quiescing-old'));

    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('exited');
  });

  /**
   * The recovery path reopens traffic when the incumbent is still running. With
   * a standby that is exactly what "running" stops proving: an acknowledgement
   * that lands after the wait gave up leaves a live container holding no
   * listeners, and leaving maintenance would route every request into it.
   */
  it('stays in maintenance when the incumbent may have quiesced after all', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    // A Server that says nothing either way. Whether it quiesced just after the
    // wait gave up, or never followed the directive at all, is precisely what
    // silence does not tell the cutover.
    const silent = createStandbyExchange();
    daemon.docker.stopContainer = async () => {
      throw new Error('daemon busy');
    };
    const deps = await standbyCutover(root, daemon, silent, 10);

    await expect(deps.quiesceOld(cutoverState(oldContainerId, 'quiescing-old'))).rejects.toThrow(
      'daemon busy',
    );

    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    expect(gateways.get(daemon)).toMatchObject({ maintenance: true });
  });

  /**
   * A follower acknowledges the directive it is already satisfying, so by the
   * time the cutover asks for a quiesce the exchange usually holds a `serving`
   * answer from before the drain. Reading that as the answer to the withdrawal
   * would reopen traffic on the strength of a claim the Server made while it
   * still had the control plane.
   */
  it('does not read an acknowledgement from before the quiesce as an answer to it', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const exchange = createStandbyExchange();
    exchange.acknowledge(OPERATION, 'serving');
    daemon.docker.stopContainer = async () => {
      throw new Error('daemon busy');
    };
    const deps = await standbyCutover(root, daemon, exchange, 10);

    await expect(deps.quiesceOld(cutoverState(oldContainerId, 'quiescing-old'))).rejects.toThrow(
      'daemon busy',
    );

    expect(gateways.get(daemon)).toMatchObject({ maintenance: true });
  });

  /** The other half of the same rule: a standby that says it serves again is
   *  proof, and traffic reopens exactly as it did before standbys existed. */
  it('reopens traffic once the incumbent takes the control plane back', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    // A Server that would not give the control plane up, but answers plainly
    // that it still has it.
    const exchange = createStandbyExchange();
    const holding: StandbyExchange = {
      ...exchange,
      request: (operationId, directive) => {
        exchange.request(operationId, directive);
        if (directive === 'serving') exchange.acknowledge(operationId, 'serving');
      },
    };
    daemon.docker.stopContainer = async () => {
      throw new Error('daemon busy');
    };
    const deps = await standbyCutover(root, daemon, holding, 10);

    await expect(deps.quiesceOld(cutoverState(oldContainerId, 'quiescing-old'))).rejects.toThrow(
      'daemon busy',
    );

    expect(holding.acknowledged(OPERATION)).toBe('serving');
    expect(gateways.get(daemon)).toMatchObject({ maintenance: false });
  });

  /** The whole forward path, with the old Server's container never touched
   *  until it is retired outright. */
  it('prevents a retained standby from auto-starting against the successor after a host restart', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const deps = await standbyCutover(root, daemon, following());
    const remove = daemon.docker.removeContainer;
    daemon.docker.removeContainer = async (id) => {
      if (id === oldContainerId) throw new Error('busy');
      await remove(id);
    };
    await resumeUpdateCutover({
      ...deps,
      handoffKey: async (state) => {
        expect(daemon.spec(MANAGED_SERVER_NAME)?.restartPolicy).toBe('no');
        await deps.handoffKey(state);
      },
    });

    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    expect(daemon.spec(MANAGED_SERVER_NAME)?.restartPolicy).toBe('no');
    expect(daemon.spec('verity-managed-server-g1')?.restartPolicy).toBe('unless-stopped');
    await advanceCompanionReconciliation(root, 'committed', 'reconciling-companions');
    await advanceCompanionReconciliation(root, 'reconciling-companions', 'completed');
    await daemon.docker.stopContainer(oldContainerId);
    await recoverRetirement(root, daemon.docker, gatewayControl(daemon).status);
    expect(daemon.names()).toEqual(['verity-managed-server-g1']);
  });

  it('restores automatic restart on rollback after policy change', async () => {
    const { root, daemon } = await prepared();
    const deps = await standbyCutover(root, daemon, following());
    const transition = deps.store.transition;
    await expect(
      resumeUpdateCutover({
        ...deps,
        store: {
          ...deps.store,
          transition: async (from, to) => {
            if (to === 'committed') throw new Error('journal unavailable');
            return transition(from, to);
          },
        },
      }),
    ).rejects.toThrow('journal unavailable');
    expect(daemon.docker.setContainerRestartPolicy).toHaveBeenCalledTimes(2);
    expect(daemon.spec(MANAGED_SERVER_NAME)?.restartPolicy).toBe('unless-stopped');
    expect((await readUpdateJournal(root))?.phase).toBe('rolled-back');
  });

  it('promotes the candidate without ever stopping the old container', async () => {
    const { root, daemon, oldContainerId } = await prepared();

    await expect(
      resumeUpdateCutover(await standbyCutover(root, daemon, following())),
    ).resolves.toMatchObject({ phase: 'committed' });

    expect(ids(daemon.docker.stopContainer)).not.toContain(oldContainerId);
    expect(daemon.docker.removeContainer).toHaveBeenCalledWith(oldContainerId, {
      preserveVolumes: true,
    });
    expect(daemon.names()).toEqual(['verity-managed-server-g1']);
    expect(gateways.get(daemon)).toMatchObject({
      maintenance: false,
      backend: 'verity-managed-server-g1',
    });
  });

  /**
   * The rollback side of the same bargain: a Server that quiesced instead of
   * stopping comes back by building a fresh serving stack under a newer
   * generation, which is neither a container start nor a boot.
   */
  it('brings the quiesced Server back without starting a container', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const standby = following();
    const deps = await standbyCutover(root, daemon, standby);
    await deps.quiesceOld(cutoverState(oldContainerId, 'quiescing-old'));
    const started = since(daemon.docker.startContainer);

    await deps.activateOld(cutoverState(oldContainerId, 'rollback-activating-old'));

    expect(standby.requested(OPERATION)).toBe('serving');
    expect(started()).not.toContain(oldContainerId);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    // The seal is what survives a reboot, so the rollback is only real once the
    // deployment names the previous digest again.
    const state = await readManagedDeployment(root);
    expect(state.managed && state.spec.image).toBe(oldImage);
  });

  it('stops a standby that answered but does not serve', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    const standby = following();
    const deps = await standbyCutover(root, daemon, standby);
    daemon.exitCodes.set('verity-managed-probe-rollback-old-g1', 1);
    await deps.quiesceOld(cutoverState(oldContainerId, 'quiescing-old'));

    await expect(
      deps.activateOld(cutoverState(oldContainerId, 'rollback-activating-old')),
    ).rejects.toThrow(/readiness probe \(rollback-old\) failed/);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('exited');
    expect(standby.requested(OPERATION)).toBe('quiesced');
    daemon.exitCodes.delete('verity-managed-probe-rollback-old-g1');
    await deps.activateOld(cutoverState(oldContainerId, 'rollback-activating-old'));
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
  });

  /** End to end: a candidate that never serves gives the generation back to a
   *  process that never stopped serving requests it had already accepted. */
  it('rolls back onto the live standby', async () => {
    const { root, daemon, oldContainerId } = await prepared();
    daemon.exitCodes.set('verity-managed-probe-ready-g1', 1);
    const started = since(daemon.docker.startContainer);
    const stopped = since(daemon.docker.stopContainer);

    await expect(
      resumeUpdateCutover(await standbyCutover(root, daemon, following())),
    ).rejects.toThrow(/readiness probe \(ready\) failed/);

    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'rolled-back' });
    expect(stopped()).not.toContain(oldContainerId);
    expect(started()).not.toContain(oldContainerId);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    expect(daemon.names()).toEqual([MANAGED_SERVER_NAME]);
  });
});

/**
 * WHERE the control-plane PostgreSQL is reconciled (ADR 0008 D14).
 *
 * The whole safety argument is a position in the phase machine, and a position
 * is exactly the kind of thing a later refactor moves without noticing. These
 * pin it: the swap happens after the old Server has given up its pools and its
 * control-plane session, and before the candidate is activated and claims them.
 * Anywhere earlier and it runs under a live Server — which is the failure that
 * caused the outage this decision exists to prevent. Anywhere later and it runs
 * under the new one.
 */
describe('the control-plane PostgreSQL reconcile', () => {
  it('runs strictly inside the quiesce window', async () => {
    const { root, daemon } = await prepared();
    const order: string[] = [];
    const trace = <T>(name: string, inner: (value: T) => Promise<void>) => {
      return async (value: T): Promise<void> => {
        order.push(name);
        await inner(value);
      };
    };
    const deps = await dockerStandbyPromotion({
      managedRoot: root,
      docker: daemon.docker,
      environment: ENVIRONMENT,
      readinessTimeoutMs: 5_000,
      observeMs: 100,
      observeTimeoutMs: 5_000,
      sleep: async () => Promise.resolve(),
      activate: async () => Promise.resolve(),
      gateway: gatewayControl(daemon),
      reconcilePostgres: async () => {
        order.push('reconcile-postgres');
        return { kind: 'not-bundled' };
      },
    });
    await resumeUpdateCutover({
      ...deps,
      quiesceOld: trace('quiesce-old', deps.quiesceOld),
      activateCandidate: trace('activate-candidate', deps.activateCandidate),
    });
    expect(order).toEqual(['quiesce-old', 'reconcile-postgres', 'activate-candidate']);
  });

  it('lets a guided major upgrade replace the reconcile and keep or put back the database', async () => {
    const { root, daemon } = await prepared();
    const order: string[] = [];
    const createContainer = daemon.docker.createContainer.bind(daemon.docker);
    daemon.docker.createContainer = async (spec) => {
      if (spec.name.includes('rollback-schema')) order.push('rollback-schema-proof');
      return createContainer(spec);
    };
    const deps = await dockerStandbyPromotion({
      managedRoot: root,
      docker: daemon.docker,
      environment: ENVIRONMENT,
      readinessTimeoutMs: 5_000,
      observeMs: 100,
      observeTimeoutMs: 5_000,
      sleep: async () => Promise.resolve(),
      activate: async () => Promise.resolve(),
      gateway: gatewayControl(daemon),
      reconcilePostgres: async () => {
        order.push('reconcile-postgres');
        return { kind: 'not-bundled' };
      },
      postgresUpgrade: {
        handoff: async () => (order.push('upgrade'), true),
        activate: async () => (order.push('keep-upgrade'), true),
        rollback: async () => (order.push('put-back-upgrade'), true),
      },
    });
    await resumeUpdateCutover({
      ...deps,
      activateCandidate: async (state) => {
        await deps.activateCandidate(state);
        order.push('activate-candidate');
      },
    });
    // The upgrade fails the cutover when it cannot finish, so it must not also run
    // the reconcile; and the new major is kept no later than the Server may write.
    expect(order.slice(0, 3)).toEqual(['upgrade', 'keep-upgrade', 'activate-candidate']);
    expect(order).not.toContain('reconcile-postgres');

    // The rollback side, on a fresh deployment whose old Server is quiesced.
    const fresh = await prepared();
    const freshCreate = fresh.daemon.docker.createContainer.bind(fresh.daemon.docker);
    fresh.daemon.docker.createContainer = async (spec) => {
      if (spec.name.includes('rollback-schema')) order.push('rollback-schema-proof');
      return freshCreate(spec);
    };
    const rollback = await dockerStandbyPromotion({
      managedRoot: fresh.root,
      docker: fresh.daemon.docker,
      environment: ENVIRONMENT,
      readinessTimeoutMs: 5_000,
      sleep: async () => Promise.resolve(),
      activate: async () => Promise.resolve(),
      gateway: gatewayControl(fresh.daemon),
      postgresUpgrade: {
        handoff: async () => true,
        activate: async () => true,
        rollback: async () => (order.push('put-back-upgrade'), true),
      },
    });
    const state = (phase: 'quiescing-old' | 'rollback-activating-old') =>
      ({
        operationId: 'update-1',
        phase,
        oldGeneration: 0,
        candidateGeneration: 1,
        oldContainerId: fresh.oldContainerId,
        candidateContainerId: 'f'.repeat(64),
      }) as const;
    await rollback.quiesceOld(state('quiescing-old'));
    order.length = 0;
    await rollback.activateOld(state('rollback-activating-old'));
    expect(order.slice(0, 2)).toEqual(['put-back-upgrade', 'rollback-schema-proof']);
  });

  it('does not touch the database for a release that names no pin', async () => {
    // The stock path: the fake daemon reports no image labels, so the reconcile
    // must fall out at its first read and leave every container alone. Without
    // that, every deployment updating from a release older than the label would
    // have its database inspected — and possibly recreated — on the strength of
    // a value that is not there.
    const { root, daemon } = await prepared();
    const replaced: string[] = [];
    daemon.docker.replaceContainerImage = async (id: string) => {
      replaced.push(id);
      return id;
    };
    await expect(resumeUpdateCutover(await cutover(root, daemon))).resolves.toMatchObject({
      phase: 'committed',
    });
    expect(replaced).toEqual([]);
  });
});

it('recovers a failed retirement only after completion and with the confirmed live backend', async () => {
  const { root, daemon, oldContainerId } = await prepared();
  vi.mocked(daemon.docker.removeStoppedContainer!).mockRejectedValueOnce(new Error('busy'));
  const recover = () => recoverRetirement(root, daemon.docker, gatewayControl(daemon).status);
  await recover();
  expect(daemon.docker.removeStoppedContainer).not.toHaveBeenCalled();
  await resumeUpdateCutover(await cutover(root, daemon));
  expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
  await advanceCompanionReconciliation(root, 'committed', 'reconciling-companions');
  await advanceCompanionReconciliation(root, 'reconciling-companions', 'completed');
  gateways.get(daemon)!.maintenance = true;
  await recover();
  expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
  gateways.get(daemon)!.maintenance = false;
  await recover();
  await recover();
  expect(daemon.names()).toEqual(['verity-managed-server-g1']);
  expect(daemon.docker.removeStoppedContainer).toHaveBeenCalledTimes(2);
});

it('isolates removal failures and protects future or inconsistently labelled generations', async () => {
  const { root, daemon } = await prepared(9);
  const spec = daemon.spec(MANAGED_SERVER_NAME)!;
  for (const n of [2, 3, 4, 5, 11]) {
    const item = await daemon.docker.createContainer({
      ...spec,
      name: 'verity-managed-server-g' + String(n),
      labels: { ...spec.labels, 'verity.generation': String(n === 4 ? 5 : n) },
    });
    await daemon.docker.stopContainer(item.id);
  }
  const list = daemon.docker.listContainers!;
  daemon.docker.listContainers = async () =>
    (await list()).map((item) =>
      item.names?.includes('verity-managed-server-g5')
        ? { ...item, created: Math.ceil(Date.now() / 1000) }
        : item,
    );
  const remove = vi.mocked(daemon.docker.removeStoppedContainer!).getMockImplementation()!;
  vi.mocked(daemon.docker.removeStoppedContainer!).mockImplementation(async (id) => {
    if (id === daemon.find('verity-managed-server-g2')) throw new Error('busy');
    await remove(id);
  });
  await resumeUpdateCutover(await cutover(root, daemon));
  expect(daemon.names().sort()).toEqual(
    [10, 11, 2, 4, 5].map((n) => 'verity-managed-server-g' + String(n)),
  );
});

it('still retires after ENOSPC while writing the archive', async () => {
  const { root, daemon } = await prepared();
  daemon.logs.set(MANAGED_SERVER_NAME, 'log data');
  const write = fs.writeFile;
  let failed = false;
  const spy = vi.spyOn(fs, 'writeFile').mockImplementation(async (path, data, opts) => {
    if (typeof path === 'string' && path.includes('verity-managed-server.log.')) {
      failed = true;
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    }
    await write(path, data, opts);
  });
  try {
    await expect(resumeUpdateCutover(await cutover(root, daemon))).resolves.toMatchObject({
      phase: 'committed',
    });
    expect(failed).toBe(true);
    expect(daemon.names()).toEqual(['verity-managed-server-g1']);
  } finally {
    spy.mockRestore();
  }
});

it('unblocks superseding stalled companions after the predecessor disappears', async () => {
  const { root, daemon, oldContainerId } = await prepared();
  vi.mocked(daemon.docker.removeStoppedContainer!).mockRejectedValueOnce(new Error('busy'));
  await resumeUpdateCutover(await cutover(root, daemon));
  await setRetirementPending(root, 1, true);
  await advanceCompanionReconciliation(root, 'committed', 'reconciling-companions');
  const archive = () => archiveUpdateJournal(root, { supersede: ['reconciling-companions'] });
  await expect(archive()).rejects.toThrow('Server retirement is pending');
  await daemon.docker.removeStoppedContainer!(oldContainerId);
  await recoverRetirement(root, daemon.docker, gatewayControl(daemon).status);
  await expect(archive()).resolves.toMatchObject({ phase: 'reconciling-companions' });
});

it('does not evict predecessor evidence on a second sweep of two older generations', async () => {
  const { root, daemon } = await prepared(9);
  const spec = daemon.spec(MANAGED_SERVER_NAME)!;
  for (const n of ['5', '6']) {
    const name = 'verity-managed-server-g' + n;
    const old = await daemon.docker.createContainer({
      ...spec,
      name,
      labels: { ...spec.labels, 'verity.generation': n },
    });
    await daemon.docker.stopContainer(old.id);
    daemon.logs.set(name, 'older logs');
  }
  daemon.logs.set(MANAGED_SERVER_NAME, 'important predecessor evidence');
  vi.mocked(daemon.docker.removeStoppedContainer!)
    .mockRejectedValueOnce(new Error('busy'))
    .mockRejectedValueOnce(new Error('busy'));
  await resumeUpdateCutover(await cutover(root, daemon));
  await advanceCompanionReconciliation(root, 'committed', 'reconciling-companions');
  await advanceCompanionReconciliation(root, 'reconciling-companions', 'completed');
  await recoverRetirement(root, daemon.docker, gatewayControl(daemon).status);
  expect(daemon.names()).toEqual(['verity-managed-server-g10']);
  expect(await readFile(join(root, 'server-logs', 'verity-managed-server.log'), 'utf8')).toContain(
    'important predecessor evidence',
  );
});
