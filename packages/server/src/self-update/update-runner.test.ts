import { createStandbyExchange } from './standby-directive.js';
import { retrySeedCleanup } from './managed-companion-reconcile.js';
import { lastCleanup, runSeedCleanup } from './cleanup-status.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readUpdateAttempt } from './update-attempt.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DockerError } from '../docker.js';
import { dockerUpdatePreparation } from './docker-update-preparation.js';
import {
  advanceManagedDeploymentImage,
  readManagedDeployment,
  migrateManagedHostDiagnostics,
  migrateManagedProjectEgress,
} from './managed-deployment.js';
import { MANAGED_SERVER_NAME, reconcileManagedServer } from './managed-server-owner.js';
import { createUpdateJournalCutoverStore } from './update-cutover.js';
import {
  setRetirementPending,
  archiveUpdateJournal,
  beginUpdate,
  readUpdateJournal,
} from './update-journal.js';
import { resumeUpdatePreparation } from './update-preparation.js';
import {
  createOfficialImageVerifier,
  createUpdateRunner,
  recoverManagedUpdater,
  type UpdateRunnerDocker,
} from './update-runner.js';
import {
  adoptedDeployment,
  DEPLOYMENT_ID,
  ENVIRONMENT,
  newImage,
  oldImage,
  type FakeDaemon,
} from './managed-daemon.test-helper.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

const journalled = (root: string, idempotencyKey = 'request-1', currentGeneration = 0) =>
  beginUpdate({
    root,
    deploymentId: DEPLOYMENT_ID,
    idempotencyKey,
    previousDigest: oldImage,
    targetDigest: newImage,
    currentGeneration,
  });

const options = (root: string, daemon: FakeDaemon, log: string[] = []) => {
  const gateway = { maintenance: false, backend: MANAGED_SERVER_NAME };
  return {
    managedRoot: root,
    docker: daemon.docker,
    environment: ENVIRONMENT,
    cutover: {
      readinessTimeoutMs: 5_000,
      observeMs: 100,
      observeTimeoutMs: 5_000,
      sleep: async () => Promise.resolve(),
      activate: async () => Promise.resolve(),
      gateway: {
        status: async () => ({
          maintenance: gateway.maintenance,
          backend: { host: gateway.backend },
        }),
        enterMaintenance: async () => {
          gateway.maintenance = true;
        },
        leaveMaintenance: async () => {
          gateway.maintenance = false;
        },
        drain: async () => undefined,
        switchBackend: async (host: string) => {
          if (host !== MANAGED_SERVER_NAME && !gateway.maintenance)
            throw new Error('Switch requires maintenance');
          gateway.backend = host;
        },
      },
    },
    retrySleep: async () => Promise.resolve(),
    reconcileCompanions: async () => Promise.resolve(),
    log: (message: string) => log.push(message),
  };
};

const runner = (root: string, daemon: FakeDaemon, log: string[] = []) =>
  createUpdateRunner(options(root, daemon, log));

describe('update runner', () => {
  it('retries a resumable standby creation failure without waiting for a device or restart', async () => {
    const { root, daemon } = await adoptedDeployment('standby-auto-retry');
    await journalled(root);
    const create = vi.mocked(daemon.docker.createContainer).getMockImplementation()!;
    let failures = 0;
    vi.spyOn(daemon.docker, 'createContainer').mockImplementation(async (spec) => {
      if (spec.name === 'verity-managed-server-g1' && failures++ === 0)
        throw new Error('temporary standby provisioning failure');
      return create(spec);
    });
    const delays: number[] = [];
    const update = createUpdateRunner({
      ...options(root, daemon),
      retrySleep: async (delay) => {
        delays.push(delay);
        expect(await readUpdateJournal(root)).toMatchObject({ phase: 'creating-standby' });
      },
    });
    await update.run();
    expect(delays).toEqual([1_000]);
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed' });
    expect(await readUpdateAttempt(root)).toBeNull();
  });

  it('retains a standby spec when evidence refreshes after creation but before journalling', async () => {
    const { root, daemon } = await adoptedDeployment('diagnostics-retry');
    const hostRuntimeDir = await mkdtemp(join(tmpdir(), 'diagnostics-retry-'));
    const log: string[] = [];
    const receipt = (offset: number) => {
      const at = new Date(Date.now() + offset).toISOString();
      return JSON.stringify({
        version: 1,
        hostPath: '/var/lib/verity/host-diagnostics',
        snapshot: {
          schemaVersion: 1,
          observedAt: at,
          since: at,
          until: at,
          sources: { kernel: 'available', runtime: 'available' },
          truncated: false,
        },
      });
    };
    const preparation = () =>
      dockerUpdatePreparation({
        managedRoot: root,
        docker: daemon.docker,
        environment: ENVIRONMENT,
        verifyImage: async () => undefined,
        hostRuntimeDir,
        log: (message) => log.push(message),
      });
    try {
      await journalled(root);
      const journal = await readUpdateJournal(root);
      if (journal === null) throw new Error('missing journal');
      await writeFile(join(hostRuntimeDir, 'diagnostics.json'), receipt(-600_000));
      const beforeCrash = await preparation();
      await beforeCrash.prepareStandby!(journal);
      const standby = await beforeCrash.ensureStandby(journal);
      await writeFile(join(hostRuntimeDir, 'diagnostics.json'), receipt(0));
      const resumed = await preparation();
      await resumed.prepareStandby!(journal);
      expect(await resumed.ensureStandby(journal)).toEqual(standby);
      const deployment = await readManagedDeployment(root);
      if (!deployment.managed) throw new Error(deployment.reason);
      expect(
        deployment.spec.mounts.some((mount) => mount.target === '/run/verity-host-diagnostics'),
      ).toBe(false);
      expect(log.some((message) => message.includes('this standby already exists'))).toBe(true);
      await createUpdateRunner({ ...options(root, daemon, log), hostRuntimeDir }).run();
      expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed' });
    } finally {
      await rm(hostRuntimeDir, { recursive: true, force: true });
    }
  });
  it.each(['completed', 'probe-failed', 'mount-missing'] as const)(
    'automatically migrates diagnostics through guarded cutover (%s)',
    async (outcome) => {
      const rollback = outcome !== 'completed';
      const { root, daemon } = await adoptedDeployment('automatic-diagnostics');
      const hostRuntimeDir = await mkdtemp(join(tmpdir(), 'automatic-diagnostics-'));
      const now = new Date().toISOString();
      const log: string[] = [];
      try {
        await writeFile(
          join(hostRuntimeDir, 'diagnostics.json'),
          JSON.stringify({
            version: 1,
            hostPath: '/var/lib/verity/host-diagnostics',
            snapshot: {
              schemaVersion: 1,
              observedAt: now,
              since: now,
              until: now,
              sources: { kernel: 'available', runtime: 'failed' },
              truncated: false,
            },
          }),
        );
        if (outcome === 'probe-failed') daemon.exitCodes.set('verity-managed-probe-ready-g1', 1);
        await journalled(root);
        const runtime = { ...options(root, daemon, log), hostRuntimeDir };
        if (outcome === 'mount-missing') {
          let activated = false;
          runtime.cutover.activate = async () => {
            activated = true;
          };
          const inspect = daemon.docker.inspectContainer.bind(daemon.docker);
          daemon.docker.inspectContainer = async (id) => {
            const container = await inspect(id);
            return activated && id === daemon.find('verity-managed-server-g1')
              ? {
                  ...container,
                  mounts: container.mounts?.filter(
                    (mount) => mount.destination !== '/run/verity-host-diagnostics',
                  ),
                }
              : container;
          };
        }
        await createUpdateRunner(runtime).run();
        expect(await readUpdateJournal(root)).toMatchObject({
          phase: rollback ? 'rolled-back' : 'completed',
        });
        const deployment = await readManagedDeployment(root);
        if (!deployment.managed) throw new Error(deployment.reason);
        expect(deployment.spec.image).toBe(rollback ? oldImage : newImage);
        expect(deployment.spec.mounts).toContainEqual({
          source: { kind: 'bind', path: '/var/lib/verity/host-diagnostics' },
          target: '/run/verity-host-diagnostics',
          readOnly: true,
        });
        if (!rollback) {
          expect(daemon.spec('verity-managed-server-g1')?.binds).toContain(
            '/var/lib/verity/host-diagnostics:/run/verity-host-diagnostics:ro',
          );
          expect(log.some((entry) => entry.includes('kernel=available, runtime=failed'))).toBe(
            true,
          );
        }
        // Recovery must accept either routed generation after the migration.
        expect((await recoverManagedUpdater(runtime)).reconcile).toEqual(
          rollback
            ? { status: 'drift', environment: [], diagnosticMountPending: true }
            : { status: 'ok' },
        );
      } finally {
        await rm(hostRuntimeDir, { recursive: true, force: true });
      }
    },
  );
  it('logs the missing companion ID while keeping post-cutover failures resumable', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner');
    await journalled(root);
    const log: string[] = [];
    await createUpdateRunner({
      ...options(root, daemon, log),
      reconcileCompanions: async () => {
        throw new DockerError({ kind: 'container_not_found', id: 'missing-predecessor' });
      },
    }).run();
    expect(log).toContain(
      'update operation failed: container_not_found (kind=container_not_found, container=missing-predecessor)',
    );
    expect(
      log.some((entry) =>
        entry.includes('update operation failure stack: DockerError: container_not_found'),
      ),
    ).toBe(true);
    expect(await readUpdateJournal(root)).toMatchObject({
      phase: 'reconciling-companions',
      failure: null,
    });
  });

  it('retries transient companion failures without restarting or interleaving Docker work', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner-retry');
    await journalled(root);
    const delays: number[] = [];
    const phases: string[] = [];
    const steps: string[] = [];
    const update = createUpdateRunner({
      ...options(root, daemon),
      retrySleep: async (delay) => {
        delays.push(delay);
        expect(await readUpdateJournal(root)).toMatchObject({ phase: 'reconciling-companions' });
      },
      reconcileCompanions: async (journal) => {
        phases.push(journal.phase);
        steps.push('reconcile');
        if (phases.length < 3)
          throw new DockerError({ kind: 'container_not_found', id: 'removed-predecessor' });
      },
    });
    const running = update.run();
    const exclusive = update.enqueueExclusive(async () => {
      steps.push('exclusive');
      expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed' });
    });
    await Promise.all([running, exclusive]);
    expect(phases).toEqual(Array.from({ length: 3 }, () => 'reconciling-companions'));
    expect(delays).toEqual([1_000, 2_000]);
    expect(steps).toEqual(['reconcile', 'reconcile', 'reconcile', 'exclusive']);
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed' });
  });

  it('schedules capped deferred retries and completes when companion reconciliation recovers', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner-retry-limit');
    await journalled(root);
    const delays: number[] = [];
    const log: string[] = [];
    let attempts = 0;
    let available = false;
    const update = createUpdateRunner({
      ...options(root, daemon, log),
      retrySleep: async (delay) => {
        delays.push(delay);
      },
      reconcileCompanions: async () => {
        attempts += 1;
        if (!available) throw new Error('daemon unavailable');
      },
    });
    await update.run();
    expect(attempts).toBe(4);
    expect(delays).toEqual([1_000, 2_000, 4_000]);
    expect(await readUpdateJournal(root)).toMatchObject({
      phase: 'reconciling-companions',
      failure: null,
    });
    expect(
      log.some((entry) =>
        entry.includes(
          'quick retries exhausted at reconciling-companions; deferred retry scheduled in 8000ms',
        ),
      ),
    ).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    // The control boundary can start while deferred work waits.
    for (const delay of [8_000, 16_000, 32_000, 64_000, 128_000, 256_000, 300_000, 300_000]) {
      const before = attempts;
      await vi.advanceTimersByTimeAsync(delay - 1);
      await update.idle();
      expect(attempts).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      await update.idle();
      expect(attempts).toBe(before + 4);
      expect(vi.getTimerCount()).toBe(1);
    }
    available = true;
    let release!: () => void;
    const exclusive = update.enqueueExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(300_000);
    const before = attempts;
    expect(vi.getTimerCount()).toBe(0);
    release();
    await exclusive;
    await update.idle();
    expect(attempts).toBe(before + 1);
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed', failure: null });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels a deferred retry when an explicit run completes the operation', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner-rearm');
    await journalled(root);
    let available = false;
    let attempts = 0;
    const update = createUpdateRunner({
      ...options(root, daemon),
      reconcileCompanions: async () => {
        attempts += 1;
        if (!available) throw new Error('registry unavailable');
      },
    });
    await update.run();
    expect(vi.getTimerCount()).toBe(1);
    available = true;
    await update.run();
    expect(attempts).toBe(5);
    expect(vi.getTimerCount()).toBe(0);
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed' });
  });

  // The device's "Retry" lands here: it must not wait out a backoff that has
  // grown to minutes, and its outcome must be readable on the update screen.
  it('records why an attempt failed and resumes at once on an explicit retry', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner-retry-now');
    const journal = await journalled(root);
    let available = false;
    let attempts = 0;
    const update = createUpdateRunner({
      ...options(root, daemon),
      reconcileCompanions: async () => {
        attempts += 1;
        if (!available)
          throw new Error('pull failed', {
            cause: new Error('dial tcp 140.82.0.1:443: i/o timeout'),
          });
      },
    });
    await update.run();
    expect(await readUpdateAttempt(root)).toMatchObject({
      updateId: journal.updateId,
      failures: 4,
      lastError: { phase: 'reconciling-companions', cause: 'network-timeout' },
    });
    expect(vi.getTimerCount()).toBe(1);

    available = true;
    const before = attempts;
    expect(update.retryNow()).toBe(true);
    await update.idle();
    expect(attempts).toBe(before + 1);
    // Right after a run, a further request is paced out rather than run again.
    expect(update.retryNow()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed' });
    // A finished operation has nothing left to explain.
    expect(await readUpdateAttempt(root)).toBeNull();
  });

  it('serializes a deferred retry behind startup reconciliation', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner-startup-retry');
    await journalled(root);
    const configured = options(root, daemon);
    let attempts = 0;
    let release!: () => void;
    let entered!: () => void;
    const inRecovery = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const status = configured.cutover.gateway.status;
    const recovering = recoverManagedUpdater({
      ...configured,
      reconcileCompanions: async () => {
        attempts += 1;
        if (attempts <= 4) throw new Error('registry unavailable');
      },
      cutover: {
        ...configured.cutover,
        gateway: {
          ...configured.cutover.gateway,
          status: async () => {
            if (attempts === 4) {
              entered();
              await new Promise<void>((resolve) => {
                release = resolve;
              });
            }
            return status();
          },
        },
      },
    });
    await inRecovery;
    await vi.advanceTimersByTimeAsync(8_000);
    expect(attempts).toBe(4);
    release();
    const update = await recovering;
    await update.idle();
    expect(attempts).toBe(5);
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed' });
  });

  it('reports pending egress wiring as drift without replacing the running Server', async () => {
    const { root, daemon, oldContainerId } = await adoptedDeployment('egress-migration');
    await migrateManagedProjectEgress({
      root,
      deploymentId: DEPLOYMENT_ID,
      image: oldImage,
      controlGid: 65531,
    });
    const recovery = await recoverManagedUpdater(options(root, daemon));
    expect(recovery.reconcile).toEqual({
      status: 'drift',
      environment: [],
      projectEgressMountPending: true,
    });
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
  });

  it('keeps the migrated Server recoverable and applies its mount through guarded cutover', async () => {
    const { root, daemon, oldContainerId } = await adoptedDeployment('diagnostics-migration');
    await migrateManagedHostDiagnostics({
      root,
      deploymentId: DEPLOYMENT_ID,
      image: oldImage,
      hostPath: '/var/lib/verity/host-diagnostics',
    });
    const recovery = await recoverManagedUpdater(options(root, daemon));
    expect(recovery.reconcile).toEqual({
      status: 'drift',
      environment: [],
      diagnosticMountPending: true,
    });
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
    await journalled(root);
    await runner(root, daemon).run();
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed' });
    expect(daemon.spec('verity-managed-server-g1')?.binds).toContain(
      '/var/lib/verity/host-diagnostics:/run/verity-host-diagnostics:ro',
    );
    expect(daemon.status('verity-managed-server-g1')).toBe('running');
    expect(daemon.names()).toEqual(['verity-managed-server-g1']);
  });

  it('serializes companion Docker work and keeps the queue usable after failure', async () => {
    const { root, daemon } = await adoptedDeployment('matrix-runner-queue');
    const update = runner(root, daemon);
    const steps: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const first = update.enqueueExclusive(async () => {
      steps.push('first started');
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      throw new Error('injected pull failure');
    });
    const second = update.enqueueExclusive(async () => {
      steps.push('second started');
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(steps).toEqual(['first started']);
    releaseFirst?.();
    await expect(first).rejects.toThrow('injected pull failure');
    await second;
    expect(steps).toEqual(['first started', 'second started']);
  });

  it('carries an accepted request through companion reconciliation to completion', async () => {
    const { root, daemon, oldContainerId } = await adoptedDeployment('update-runner');
    await journalled(root);

    await runner(root, daemon).run();

    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed' });
    const state = await readManagedDeployment(root);
    expect(state.managed && state.spec.image).toBe(newImage);
    expect(daemon.spec('verity-managed-server-g1')?.image).toBe(newImage);
    expect(daemon.status('verity-managed-server-g1')).toBe('running');
    expect(daemon.names()).toEqual(['verity-managed-server-g1']);
    expect(daemon.find('verity-managed-server-g1')).not.toBe(oldContainerId);
  });

  it.each([0, 1, 2, 'stopped', 'both', 'candidate', 'rollback', 'rollback-both'] as const)(
    'resumes a prepared operation after %s',
    async (scenario) => {
      const rollback = scenario === 'rollback' || scenario === 'rollback-both';
      const generation =
        typeof scenario === 'number' ? scenario : rollback ? 2 : scenario === 'both' ? 1 : 0;
      const lost = generation !== 0;
      const { root, daemon } = await adoptedDeployment('update-runner');
      if (generation === 2) {
        await journalled(root);
        daemon.exitCodes.set(
          rollback ? 'verity-managed-probe-ready-g1' : 'verity-managed-preflight-g1',
          3,
        );
        await runner(root, daemon).run();
        expect((await archiveUpdateJournal(root))?.phase).toBe(rollback ? 'rolled-back' : 'failed');
      }
      await journalled(root, 'resumed', generation === 2 ? 1 : 0);
      const name = 'verity-managed-server-g' + String(generation || 1);
      await resumeUpdatePreparation(
        root,
        await dockerUpdatePreparation({
          managedRoot: root,
          docker: daemon.docker,
          environment: ENVIRONMENT,
          verifyImage: async () => Promise.resolve(),
        }),
      );
      expect(await readUpdateJournal(root)).toMatchObject({ phase: 'standby' });

      if (rollback) {
        const spec = daemon.spec(name)!;
        const leftover = await daemon.docker.createContainer({
          ...spec,
          name: 'verity-managed-server-g1',
          labels: { ...spec.labels, 'verity.generation': '1' },
        });
        await daemon.docker.stopContainer(leftover.id);
      }
      if (scenario === 'stopped')
        await daemon.docker.stopContainer(daemon.find(MANAGED_SERVER_NAME)!);
      if (['stopped', 'both', 'candidate', 'rollback-both'].includes(String(scenario)))
        await daemon.docker.removeContainer(daemon.find(name)!);
      if (lost) await daemon.docker.removeContainer(daemon.find(MANAGED_SERVER_NAME)!);
      if (lost) {
        daemon.exitCodes.set('verity-managed-probe-incumbent-g' + String(generation || 1), 1);
        await runner(root, daemon).run();
        expect((await readUpdateJournal(root))?.phase).toBe('standby');
        daemon.exitCodes.set('verity-managed-probe-incumbent-g' + String(generation || 1), 0);
      }
      const log: string[] = [];
      await runner(root, daemon, log).run();

      expect(log[0]).toMatch(/resuming at standby/);
      expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed' });
      expect(daemon.spec(name)?.image).toBe(newImage);
      expect(daemon.names().filter((item) => daemon.status(item) === 'running')).toEqual([name]);
    },
  );

  it('leaves nothing behind and reports the outcome when preparation fails', async () => {
    const { root, daemon, oldContainerId } = await adoptedDeployment('update-runner');
    await journalled(root);
    daemon.exitCodes.set('verity-managed-preflight-g1', 3);
    daemon.logs.set('verity-managed-preflight-g1', 'schema generation is newer');
    const log: string[] = [];

    await runner(root, daemon, log).run();

    expect(await readUpdateJournal(root)).toMatchObject({
      phase: 'failed',
      failure: { code: 'preflight-failed' },
    });
    // The old generation never moved: preparation happens beside it.
    expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    const state = await readManagedDeployment(root);
    expect(state.managed && state.spec.image).toBe(oldImage);
    expect(log.join('\n')).toMatch(/failed/);
  });

  it('rolls back and stays on the previous digest when the new generation never serves', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner');
    await journalled(root);
    daemon.exitCodes.set('verity-managed-probe-ready-g1', 1);

    await runner(root, daemon).run();

    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'rolled-back' });
    const state = await readManagedDeployment(root);
    expect(state.managed && state.spec.image).toBe(oldImage);
    expect(daemon.spec(MANAGED_SERVER_NAME)?.image).toBe(oldImage);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    expect(daemon.names()).toEqual([MANAGED_SERVER_NAME]);
  });

  it('does not touch a terminal or absent journal', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner');
    await runner(root, daemon).run();
    expect(await readUpdateJournal(root)).toBeNull();
    expect(daemon.names()).toEqual([MANAGED_SERVER_NAME]);

    await journalled(root);
    await runner(root, daemon).run();
    const committed = await readUpdateJournal(root);
    await runner(root, daemon).run();
    expect(await readUpdateJournal(root)).toEqual(committed);
  });

  // The journal's single slot is guarded by a lease that refuses rather than
  // waits, so overlapping runs would fail for a reason unrelated to the update.
  it('serializes overlapping runs', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner');
    await journalled(root);
    const one = runner(root, daemon);

    await Promise.all([one.run(), one.run(), one.run()]);

    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed' });
    expect(daemon.names()).toEqual(['verity-managed-server-g1']);
  });

  /**
   * A failure while BUILDING the actions is not a journalled step, so nothing
   * else records it — and an operation stuck at `requested` would occupy the
   * single slot forever, answering every later request with a conflict.
   */
  it('leaves an operation that superseded a failing attempt untouched', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner-superseded');
    const stalled = await journalled(root);
    let successor: string | undefined;
    const update = createUpdateRunner({
      ...options(root, daemon),
      reconcileCompanions: async () => {
        if (successor === undefined) {
          // An install accepted while this attempt still runs: the lease does
          // not cover the window between the step failing and its record.
          await archiveUpdateJournal(root, { supersede: ['reconciling-companions'] });
          successor = (await journalled(root, 'request-2')).updateId;
        }
        throw new Error('pull failed');
      },
    });
    await update.run();
    expect(successor).not.toBe(stalled.updateId);
    // Pinning the old failure on the successor would fail it at `requested`
    // and show the old step's error against an install that never ran it.
    expect(await readUpdateJournal(root)).not.toMatchObject({ phase: 'failed' });
    expect(await readUpdateAttempt(root)).not.toMatchObject({
      updateId: successor,
      lastError: { phase: 'reconciling-companions' },
    });
  });

  it('records a failure that happens outside the journalled steps', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner');
    await journalled(root);

    const crippled: UpdateRunnerDocker = { ...daemon.docker };
    delete crippled.inspectImageEnv;
    await createUpdateRunner({
      managedRoot: root,
      docker: crippled,
      environment: ENVIRONMENT,
      log: () => undefined,
    }).run();

    expect(await readUpdateJournal(root)).toMatchObject({
      phase: 'failed',
      failure: { code: 'requested-failed' },
    });
  });
});

/**
 * What a restarting Updater does, and in which order. Activation advances the
 * sealed image before it removes the old container, so a crash in that window is
 * the one state where reconciling first would be fatal.
 */
describe('updater startup recovery', () => {
  it('starts the stopped promoted generation without replacing it', async () => {
    const { root, daemon } = await adoptedDeployment('stopped-promoted-recovery');
    await journalled(root);
    const configured = options(root, daemon);
    await createUpdateRunner(configured).run();
    const retained = daemon.find('verity-managed-server-g1')!;
    await daemon.docker.stopContainer(retained);
    await recoverManagedUpdater(configured);
    expect(daemon.find('verity-managed-server-g1')).toBe(retained);
    expect(daemon.status('verity-managed-server-g1')).toBe('running');
  });

  it.each([true, false, 'dead'])(
    'recreates the lost promoted generation (Gateway reset %s)',
    async (reset) => {
      const { root, daemon } = await adoptedDeployment('update-runner-recovery', true);
      await journalled(root);
      const configured = {
        ...options(root, daemon),
        environment: { ...ENVIRONMENT, CURRENT_SERVER_VERSION: '10.5.0' },
      };
      vi.mocked(daemon.docker.removeStoppedContainer!).mockRejectedValueOnce(new Error('busy'));
      await createUpdateRunner(configured).run();
      await expect(archiveUpdateJournal(root)).rejects.toThrow('Server retirement is pending');
      const lost = daemon.find('verity-managed-server-g1');
      expect(lost).toBeDefined();
      if (reset === 'dead') {
        await daemon.docker.stopContainer(lost!);
        const inspect = vi.mocked(daemon.docker.inspectContainer).getMockImplementation()!;
        vi.mocked(daemon.docker.inspectContainer).mockImplementation(async (id) => {
          const live = await inspect(id);
          return id === lost ? { ...live, status: 'dead' } : live;
        });
      } else await daemon.docker.removeContainer(lost!);
      if (reset) await configured.cutover.gateway.switchBackend(MANAGED_SERVER_NAME);

      if (reset) Reflect.deleteProperty(configured.environment, 'CURRENT_SERVER_VERSION');
      await recoverManagedUpdater(configured);

      expect(daemon.spec('verity-managed-server-g1')?.env).toContain(
        'VERITY_SERVER_VERSION=10.6.0',
      );
      expect(daemon.status('verity-managed-server-g1')).toBe('running');
      expect(daemon.find('verity-managed-server-g1')).not.toBe(lost);
      expect((await configured.cutover.gateway.status()).backend.host).toBe(
        'verity-managed-server-g1',
      );
      expect(daemon.spec('verity-managed-server-g1')?.labels?.['verity.update-id']).toBe(
        'generation-1',
      );
      expect(daemon.names()).toEqual(['verity-managed-server-g1']);
      expect((await readUpdateJournal(root))?.candidate?.containerId).toBe(
        daemon.find('verity-managed-server-g1'),
      );
      daemon.exitCodes.set('verity-managed-probe-recovery-g1', 1);
      await recoverManagedUpdater(configured);
      await expect(archiveUpdateJournal(root)).resolves.toMatchObject({ phase: 'completed' });
    },
  );

  it.each([true, false])(
    'retries readiness during stalled companion reconciliation (maintenance %s)',
    async (maintenance) => {
      const { root, daemon } = await adoptedDeployment('update-runner-recovery');
      await journalled(root);
      const configured = {
        ...options(root, daemon),
        reconcileCompanions: async () => {
          throw new Error('stalled');
        },
      };
      await createUpdateRunner(configured).run();
      if (maintenance) await configured.cutover.gateway.enterMaintenance();
      else await daemon.docker.removeContainer(daemon.find('verity-managed-server-g1')!);
      daemon.logs.set('verity-managed-server-g1', 'private startup log');
      daemon.exitCodes.set('verity-managed-probe-recovery-g1', 1);
      const failure = await recoverManagedUpdater(configured).catch((error: unknown) => error);
      expect(failure).toEqual(new Error('Recovered Server readiness probe failed'));
      expect(failure).not.toHaveProperty('diagnostics');
      daemon.exitCodes.set('verity-managed-probe-recovery-g1', 0);
      await recoverManagedUpdater(configured);
      expect((await readUpdateJournal(root))?.candidate?.containerId).toBe(
        daemon.find('verity-managed-server-g1'),
      );
      expect((await configured.cutover.gateway.status()).maintenance).toBe(false);
    },
  );
  it.each(['paused', 'restarting'])(
    'does not accept a %s Server even with the Docker running flag',
    async (status) => {
      const { root, daemon } = await adoptedDeployment('update-runner-recovery');
      await journalled(root);
      const configured = options(root, daemon);
      await createUpdateRunner(configured).run();
      const inspect = vi.mocked(daemon.docker.inspectContainer).getMockImplementation()!;
      vi.mocked(daemon.docker.inspectContainer).mockImplementation(async (id) => {
        const live = await inspect(id);
        return id === daemon.find('verity-managed-server-g1')
          ? { ...live, running: true, status }
          : live;
      });
      await expect(recoverManagedUpdater(configured)).rejects.toThrow();
    },
  );
  it('retries failed readiness after a same-ID restart', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner-recovery');
    await journalled(root);
    const configured = options(root, daemon);
    await createUpdateRunner(configured).run();
    await daemon.docker.stopContainer(daemon.find('verity-managed-server-g1')!);
    daemon.exitCodes.set('verity-managed-probe-recovery-g1', 1);
    for (let n = 0; n < 2; n++)
      await expect(recoverManagedUpdater(configured)).rejects.toThrow('readiness probe');
    expect((await configured.cutover.gateway.status()).maintenance).toBe(true);
    daemon.exitCodes.set('verity-managed-probe-recovery-g1', 0);
    await recoverManagedUpdater(configured);
    daemon.exitCodes.set('verity-managed-probe-recovery-g1', 1);
    await recoverManagedUpdater(configured);
  });
  it('keeps maintenance until the recovered generation passes readiness', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner-recovery');
    await journalled(root);
    const configured = options(root, daemon);
    await createUpdateRunner(configured).run();
    await configured.cutover.gateway.enterMaintenance();
    daemon.exitCodes.set('verity-managed-probe-recovery-g1', 1);
    await expect(recoverManagedUpdater(configured)).rejects.toThrow('readiness probe');
    expect((await configured.cutover.gateway.status()).maintenance).toBe(true);
    const recoverPostgres = vi.fn(async () => {
      daemon.exitCodes.set('verity-managed-probe-recovery-g1', 0);
    });
    await recoverManagedUpdater({ ...configured, recoverPostgres });
    expect(recoverPostgres).toHaveBeenCalledOnce();
    expect((await configured.cutover.gateway.status()).maintenance).toBe(false);
  });
  it('leaves maintenance after a crash following backend selection', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner-recovery');
    await journalled(root);
    const configured = options(root, daemon);
    await createUpdateRunner(configured).run();
    await configured.cutover.gateway.enterMaintenance();
    await recoverManagedUpdater(configured);
    expect(await configured.cutover.gateway.status()).toMatchObject({
      maintenance: false,
      backend: { host: 'verity-managed-server-g1' },
    });
  });
  it('restores the journal-owned generation when the Gateway reports its bootstrap default', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner-recovery');
    await journalled(root);
    const configured = options(root, daemon);
    await createUpdateRunner(configured).run();
    await configured.cutover.gateway.switchBackend(MANAGED_SERVER_NAME);
    await recoverManagedUpdater(configured);
    expect((await configured.cutover.gateway.status()).backend.host).toBe(
      'verity-managed-server-g1',
    );
    expect(daemon.names()).toEqual(['verity-managed-server-g1']);
  });

  it.each([1, 2, 0])(
    'restores bootstrap rollback beside a retained stopped candidate (missing %s)',
    async (generation) => {
      const missing = generation !== 0;
      const name = 'verity-managed-server-g' + String(generation || 1);
      const { root, daemon, oldContainerId } = await adoptedDeployment('update-runner-recovery');
      if (generation === 2) {
        await journalled(root, 'prior');
        daemon.exitCodes.set('verity-managed-preflight-g1', 3);
        await runner(root, daemon).run();
        expect((await archiveUpdateJournal(root))?.phase).toBe('failed');
      }
      await journalled(root, 'request-1', generation === 2 ? 1 : 0);
      daemon.exitCodes.set('verity-managed-probe-ready-g' + String(generation || 1), 1);
      const remove = vi.mocked(daemon.docker.removeContainer).getMockImplementation()!;
      vi.spyOn(daemon.docker, 'removeContainer').mockImplementation(async (id) => {
        if (id !== daemon.find(name)) await remove(id);
      });
      const configured = options(root, daemon);
      await createUpdateRunner(configured).run();
      expect(await readUpdateJournal(root)).toMatchObject({
        phase: 'rolled-back',
        previousContainerId: oldContainerId,
      });
      expect(daemon.status(name)).not.toBe('running');
      if (missing) await daemon.docker.removeContainer(oldContainerId);
      if (generation === 2) {
        await rm(join(root, '.rollback-target-g2-verity-managed-server'), { recursive: true });
        const spec = daemon.spec(name)!;
        const older = await daemon.docker.createContainer({
          ...spec,
          name: 'verity-managed-server-g1',
          labels: { ...spec.labels, 'verity.generation': '1' },
        });
        await daemon.docker.stopContainer(older.id);
      }
      if (generation === 2) {
        daemon.exitCodes.set('verity-managed-probe-recovery-g2', 1);
        await expect(recoverManagedUpdater(configured)).rejects.toThrow('readiness probe');
        daemon.exitCodes.set('verity-managed-probe-recovery-g2', 0);
      }
      await recoverManagedUpdater(configured);
      if (missing) expect(daemon.find(MANAGED_SERVER_NAME)).not.toBe(oldContainerId);
      else expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
      expect((await readUpdateJournal(root))?.previousContainerId).toBe(
        daemon.find(MANAGED_SERVER_NAME),
      );
      expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
      expect(daemon.names().sort()).toEqual(
        [
          MANAGED_SERVER_NAME,
          name,
          ...(generation === 2 ? ['verity-managed-server-g1'] : []),
        ].sort(),
      );
    },
  );

  it.each(['drift', 'missing', 'intact', 'rejected', 'conflict', 'legacy'])(
    'leaves maintenance after rollback (%s)',
    async (mode) => {
      const rebuild = mode === 'drift';
      const { root, daemon } = await adoptedDeployment('update-runner-recovery');
      await journalled(root);
      const configured = options(root, daemon);
      await createUpdateRunner(configured).run();
      await archiveUpdateJournal(root);
      await beginUpdate({
        root,
        deploymentId: DEPLOYMENT_ID,
        idempotencyKey: 'second-update',
        previousDigest: newImage,
        targetDigest: oldImage,
        currentGeneration: mode === 'conflict' ? 2 : 1,
      });
      daemon.exitCodes.set(
        mode === 'conflict' ? 'verity-managed-probe-ready-g3' : 'verity-managed-probe-ready-g2',
        1,
      );
      await createUpdateRunner(configured).run();
      expect((await readUpdateJournal(root))?.phase).toBe('rolled-back');
      if (mode === 'conflict') {
        await daemon.docker.removeContainer(daemon.find('verity-managed-server-g1')!);
        await configured.cutover.gateway.enterMaintenance();
        await configured.cutover.gateway.switchBackend('verity-managed-server-g2');
        await expect(recoverManagedUpdater(configured)).rejects.toThrow('Gateway conflicts');
        expect(daemon.find('verity-managed-server-g2')).toBeUndefined();
        return;
      }
      if (mode === 'legacy') {
        await rm(join(root, '.rollback-target-g2-verity-managed-server-g1'), { recursive: true });
        await daemon.docker.removeContainer(daemon.find('verity-managed-server-g1')!);
        await configured.cutover.gateway.switchBackend(MANAGED_SERVER_NAME);
        await expect(recoverManagedUpdater(configured)).rejects.toThrow(
          'Unverified missing rollback predecessor',
        );
        expect(daemon.find(MANAGED_SERVER_NAME)).toBeUndefined();
        return;
      }
      if (mode === 'rejected') {
        const activate = vi.spyOn(configured.cutover, 'activate');
        await configured.cutover.gateway.enterMaintenance();
        await configured.cutover.gateway.switchBackend('verity-managed-server-g2');
        await expect(recoverManagedUpdater(configured)).rejects.toThrow(
          'Rejected rollback generation',
        );
        expect(activate).not.toHaveBeenCalled();
        return;
      }
      if (mode === 'missing')
        await daemon.docker.removeContainer(daemon.find('verity-managed-server-g1')!);
      if (rebuild) {
        await daemon.docker.stopContainer(daemon.find('verity-managed-server-g1')!);
        configured.environment = { ...ENVIRONMENT, DATABASE_URL: 'postgres://changed' };
        await configured.cutover.gateway.switchBackend(MANAGED_SERVER_NAME);
      }
      if (mode === 'missing') {
        await configured.cutover.gateway.switchBackend(MANAGED_SERVER_NAME);
        const before = (await readUpdateJournal(root))?.previousContainerId;
        daemon.exitCodes.set('verity-managed-probe-recovery-g2', 1);
        for (let n = 0; n < 2; n++) {
          await expect(recoverManagedUpdater(configured)).rejects.toThrow('readiness probe');
          expect((await readUpdateJournal(root))?.previousContainerId).toBe(before);
        }
        daemon.exitCodes.set('verity-managed-probe-recovery-g2', 0);
      } else await configured.cutover.gateway.enterMaintenance();
      if (rebuild) {
        const start = vi.mocked(daemon.docker.startContainer).getMockImplementation()!;
        vi.mocked(daemon.docker.startContainer).mockImplementationOnce(async (id) => {
          await start(id);
          throw new Error('interrupted after start');
        });
        await expect(recoverManagedUpdater(configured)).rejects.toThrow('interrupted after start');
      }
      await recoverManagedUpdater(configured);
      expect((await readUpdateJournal(root))?.previousContainerId).toBe(
        daemon.find('verity-managed-server-g1'),
      );
      expect(await configured.cutover.gateway.status()).toMatchObject({
        maintenance: false,
        backend: { host: 'verity-managed-server-g1' },
      });
    },
  );
  it('keeps the routed generation after a later update fails preparation', async () => {
    const { root, daemon } = await adoptedDeployment('update-runner-recovery');
    await journalled(root);
    const configured = options(root, daemon);
    await createUpdateRunner(configured).run();
    await archiveUpdateJournal(root);
    await beginUpdate({
      root,
      deploymentId: DEPLOYMENT_ID,
      idempotencyKey: 'second-update',
      previousDigest: newImage,
      targetDigest: oldImage,
      currentGeneration: 1,
    });
    daemon.exitCodes.set('verity-managed-preflight-g2', 3);
    await createUpdateRunner(configured).run();
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'failed' });
    const name = 'verity-managed-server-g1';
    await daemon.docker.removeContainer(daemon.find(name)!);
    await configured.cutover.gateway.switchBackend(MANAGED_SERVER_NAME);
    await recoverManagedUpdater(configured);
    await configured.cutover.gateway.enterMaintenance();
    await recoverManagedUpdater(configured);
    expect(daemon.status(name)).toBe('running');
    expect((await configured.cutover.gateway.status()).maintenance).toBe(false);
  });

  it('reconciles the bootstrap Server after a terminal preparation failure', async () => {
    const { root, daemon, oldContainerId } = await adoptedDeployment('update-runner-recovery');
    await journalled(root);
    const crippled: UpdateRunnerDocker = { ...daemon.docker };
    delete crippled.inspectImageEnv;
    await createUpdateRunner({
      ...options(root, daemon),
      docker: crippled,
      log: () => undefined,
    }).run();
    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'failed' });
    await daemon.docker.removeContainer(oldContainerId);
    await recoverManagedUpdater(options(root, daemon));
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
  });

  /** Simulate a crash after sealing the image but before retiring the predecessor. */
  async function killedDuringActivation(generation = 0, handoff = false) {
    const { root, daemon, oldContainerId } = await adoptedDeployment('update-runner-recovery');
    await journalled(root, 'request-1', generation);
    await resumeUpdatePreparation(
      root,
      await dockerUpdatePreparation({
        managedRoot: root,
        docker: daemon.docker,
        environment: ENVIRONMENT,
        verifyImage: async () => Promise.resolve(),
      }),
    );
    const store = createUpdateJournalCutoverStore(root, oldContainerId);
    await store.runExclusive(async () => {
      await store.transition('standby', 'quiescing-old');
      await store.transition('quiescing-old', 'handing-off-key');
      if (!handoff) await store.transition('handing-off-key', 'activating-candidate');
    });
    if (!handoff)
      await advanceManagedDeploymentImage({
        root,
        deploymentId: DEPLOYMENT_ID,
        fromImage: oldImage,
        toImage: newImage,
      });
    return { root, daemon, oldContainerId };
  }

  it.each([
    ...'missing stopped foreign older running dead dead-candidate'.split(' '),
    ...'handoff activating checking draining switching'.split(' '),
  ])('recovers observation with a missing predecessor and %s candidate', async (mode) => {
    const { root, daemon, oldContainerId } = await killedDuringActivation(
      mode === 'older' ? 1 : 0,
      mode === 'handoff',
    );
    const store = createUpdateJournalCutoverStore(root, oldContainerId);
    await store.runExclusive(async () => {
      if (mode === 'activating' || mode === 'handoff') return;
      await store.transition('activating-candidate', 'checking-candidate');
      if (mode === 'checking') return;
      await store.transition('checking-candidate', 'draining-gateway');
      if (mode === 'draining') return;
      await store.transition('draining-gateway', 'switching-gateway');
      if (mode === 'switching') return;
      await store.transition('switching-gateway', 'observing-candidate');
    });
    const name = mode === 'older' ? 'verity-managed-server-g2' : 'verity-managed-server-g1';
    const spec = daemon.spec(name)!;
    const lost = daemon.find(name)!;
    if (mode === 'dead') {
      vi.mocked(daemon.docker.setContainerRestartPolicy!).mockRejectedValue(
        new Error('Cannot update dead container'),
      );
      await daemon.docker.stopContainer(oldContainerId);
      const inspect = vi.mocked(daemon.docker.inspectContainer).getMockImplementation()!;
      vi.mocked(daemon.docker.inspectContainer).mockImplementation(async (id) => {
        const live = await inspect(id);
        return id === oldContainerId ? { ...live, running: false, status: 'dead' } : live;
      });
    } else await daemon.docker.removeContainer(oldContainerId);
    if (mode === 'dead-candidate') {
      await daemon.docker.stopContainer(lost);
      const inspect = vi.mocked(daemon.docker.inspectContainer).getMockImplementation()!;
      vi.mocked(daemon.docker.inspectContainer).mockImplementation(async (id) => {
        const live = await inspect(id);
        return id === lost ? { ...live, running: false, status: 'dead' } : live;
      });
    } else if (mode === 'running') await daemon.docker.startContainer(lost);
    else if (mode === 'stopped' || mode === 'checking') await daemon.docker.stopContainer(lost);
    else await daemon.docker.removeContainer(lost);
    if (mode === 'older') {
      const old = await daemon.docker.createContainer({
        ...spec,
        name: 'verity-managed-server-g1',
        labels: { ...spec.labels, 'verity.generation': '1' },
      });
      await daemon.docker.stopContainer(old.id);
    }
    if (mode === 'foreign')
      await daemon.docker.createContainer({
        ...spec,
        labels: { ...spec.labels, 'verity.generation': '2' },
      });
    const configured = options(root, daemon);
    const activate = vi.spyOn(configured.cutover, 'activate');
    await recoverManagedUpdater(configured);
    if (mode === 'running') expect(activate).toHaveBeenCalled();
    const current = await readUpdateJournal(root);
    expect(daemon.find(MANAGED_SERVER_NAME)).toBeUndefined();
    if (mode === 'foreign') {
      expect(current?.candidate?.containerId).toBe(lost);
      expect(current?.phase).toBe('observing-candidate');
      return;
    }
    expect(current?.phase).toBe('completed');
    expect(current?.candidate?.containerId).toBe(daemon.find(name));
    if (mode === 'stopped' || mode === 'checking' || mode === 'running')
      expect(current?.candidate?.containerId).toBe(lost);
    else expect(current?.candidate?.containerId).not.toBe(lost);
    expect((await configured.cutover.gateway.status()).backend.host).toBe(name);
  });
  it('does not promote a stopped candidate during stalled rollback', async () => {
    const { root, daemon, oldContainerId } = await killedDuringActivation();
    const store = createUpdateJournalCutoverStore(root, oldContainerId);
    await store.runExclusive(async () => {
      await store.transition('activating-candidate', 'rollback-quiescing-candidate');
      await store.transition('rollback-quiescing-candidate', 'rollback-activating-old');
    });
    const id = daemon.find('verity-managed-server-g1')!;
    await daemon.docker.stopContainer(id);
    await daemon.docker.removeContainer(oldContainerId);
    const configured = options(root, daemon);
    await recoverManagedUpdater(configured);
    expect(daemon.status('verity-managed-server-g1')).toBe('exited');
    expect((await configured.cutover.gateway.status()).backend.host).toBe(MANAGED_SERVER_NAME);
  });
  it('retires a never-started predecessor without forcing removal', async () => {
    const { root, daemon, oldContainerId } = await killedDuringActivation();
    const configured = options(root, daemon);
    await createUpdateRunner(configured).run();
    const inspect = vi.mocked(daemon.docker.inspectContainer).getMockImplementation()!;
    vi.mocked(daemon.docker.inspectContainer).mockImplementation(async (id) => {
      const live = await inspect(id);
      return id === oldContainerId ? { ...live, running: false, status: 'created' } : live;
    });
    await daemon.docker.stopContainer(oldContainerId);
    await recoverManagedUpdater(configured);
    expect(daemon.docker.removeStoppedContainer).toHaveBeenCalledWith(oldContainerId);
    expect(daemon.find(MANAGED_SERVER_NAME)).toBeUndefined();
  });
  it('resumes activation after the predecessor disappears following handoff', async () => {
    const { root, daemon, oldContainerId } = await killedDuringActivation();
    await daemon.docker.removeContainer(oldContainerId);
    await runner(root, daemon).run();
    expect((await readUpdateJournal(root))?.phase).toBe('completed');
  });
  it.each([true, false])(
    'restores the standby incumbent after Gateway reset (leftover %s)',
    async (leftover) => {
      const { root, daemon } = await adoptedDeployment('standby-recovery');
      const configured = options(root, daemon);
      const bootstrap = daemon.spec(MANAGED_SERVER_NAME)!;
      await journalled(root);
      await createUpdateRunner(configured).run();
      await archiveUpdateJournal(root);
      await beginUpdate({
        root,
        deploymentId: DEPLOYMENT_ID,
        idempotencyKey: 'next',
        previousDigest: newImage,
        targetDigest: oldImage,
        currentGeneration: 1,
      });
      await resumeUpdatePreparation(
        root,
        await dockerUpdatePreparation({
          managedRoot: root,
          docker: daemon.docker,
          environment: ENVIRONMENT,
          verifyImage: async () => undefined,
        }),
      );
      if (leftover) {
        const old = await daemon.docker.createContainer(bootstrap);
        await daemon.docker.stopContainer(old.id);
      } else {
        await daemon.docker.removeContainer(daemon.find('verity-managed-server-g1')!);
        daemon.exitCodes.set('verity-managed-probe-incumbent-g2', 1);
        await createUpdateRunner(configured).run();
        expect((await readUpdateJournal(root))?.phase).toBe('standby');
      }
      await configured.cutover.gateway.switchBackend(MANAGED_SERVER_NAME);
      daemon.exitCodes.set('verity-managed-probe-incumbent-g2', 0);
      await createUpdateRunner(configured).run();
      expect((await readUpdateJournal(root))?.phase).toBe('completed');
    },
  );
  it('fences an older unfenced companion journal even when reconciliation stalls again', async () => {
    const { root, daemon } = await killedDuringActivation();
    const stalled = {
      ...options(root, daemon),
      reconcileCompanions: async () => {
        throw new Error('daemon unavailable');
      },
    };
    await createUpdateRunner(stalled).run();
    await setRetirementPending(root, 1, false);
    await recoverManagedUpdater(stalled);
    await expect(
      archiveUpdateJournal(root, { supersede: ['reconciling-companions'] }),
    ).rejects.toThrow('Server retirement is pending');
  });

  it('refuses startup when a legacy completed journal cannot be fenced', async () => {
    const { root, daemon } = await killedDuringActivation();
    const configured = options(root, daemon);
    await createUpdateRunner(configured).run();
    await setRetirementPending(root, 1, false);
    const obstruction = join(root, '.retiring-g1');
    await writeFile(obstruction, 'blocked');
    await expect(recoverManagedUpdater(configured)).rejects.toMatchObject({ code: 'EEXIST' });
    await rm(obstruction);
    await recoverManagedUpdater(configured);
    await expect(archiveUpdateJournal(root)).rejects.toThrow('Server retirement is pending');
  });

  it('retires a running predecessor only after its fresh standby acknowledgement', async () => {
    const { root, daemon, oldContainerId } = await killedDuringActivation();
    const configured = options(root, daemon);
    await recoverManagedUpdater(configured);
    const standby = createStandbyExchange();
    const restarted = { ...configured, cutover: { ...configured.cutover, standby } };
    await daemon.docker.setContainerRestartPolicy!(oldContainerId, {
      name: 'unless-stopped',
      maximumRetryCount: 0,
    });
    await recoverManagedUpdater(restarted);
    expect(daemon.spec(MANAGED_SERVER_NAME)?.restartPolicy).toBe('no');
    expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
    await expect(archiveUpdateJournal(root)).rejects.toThrow('Server retirement is pending');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(500);
    try {
      standby.acknowledge('generation-1', 'quiesced');
    } finally {
      clock.mockRestore();
    }
    await recoverManagedUpdater(restarted);
    expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
    // Even a recent reply could have come from a vanished responder.
    standby.acknowledge('generation-1', 'quiesced');
    await recoverManagedUpdater(restarted);
    expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
    vi.spyOn(standby, 'request').mockImplementation((operation, state) =>
      standby.acknowledge(operation, state),
    );
    standby.acknowledge('generation-1', 'quiesced');
    await recoverManagedUpdater(restarted);
    expect(daemon.names()).toEqual(['verity-managed-server-g1']);
    await expect(archiveUpdateJournal(root)).resolves.toMatchObject({ phase: 'completed' });
  });

  it('leaves an unconfirmed running predecessor alone and retries only after it exits', async () => {
    const { root, daemon, oldContainerId } = await killedDuringActivation();
    const configured = options(root, daemon);
    await recoverManagedUpdater(configured);
    expect((await readUpdateJournal(root))?.phase).toBe('completed');
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    await daemon.docker.stopContainer(oldContainerId);
    vi.mocked(daemon.docker.removeStoppedContainer!).mockRejectedValueOnce(new Error('busy'));
    await recoverManagedUpdater(configured);
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('exited');
    await recoverManagedUpdater(configured);
    expect(daemon.names()).toEqual(['verity-managed-server-g1']);
  });

  it('finishes the interrupted operation before reconciling the Server', async () => {
    const { root, daemon, oldContainerId } = await killedDuringActivation();
    await daemon.docker.stopContainer(oldContainerId);
    // Why the order is load-bearing: reconciliation alone cannot recover this.
    await expect(
      reconcileManagedServer({
        managedRoot: root,
        docker: daemon.docker,
        environment: ENVIRONMENT,
      }),
    ).rejects.toThrow(/conflicts with the sealed deployment spec/);

    await recoverManagedUpdater(options(root, daemon));

    expect(await readUpdateJournal(root)).toMatchObject({ phase: 'completed' });
    expect(daemon.spec('verity-managed-server-g1')?.image).toBe(newImage);
    expect(daemon.status('verity-managed-server-g1')).toBe('running');
    expect(daemon.names()).toEqual(['verity-managed-server-g1']);
    expect(daemon.find('verity-managed-server-g1')).not.toBe(oldContainerId);
  });

  /**
   * A daemon that stays unhappy fails the resume and then the reconciliation
   * too. Exiting there would take the control boundary down with it and hide the
   * stalled operation from the device that has to decide what to do about it, so
   * the Updater comes up and says what it found instead.
   */
  it('comes up anyway when neither the operation nor reconciliation can finish', async () => {
    const { root, daemon } = await killedDuringActivation();
    const broken: UpdateRunnerDocker = {
      ...daemon.docker,
      createContainer: async () => Promise.reject(new Error('daemon is unhappy')),
    };
    const log: string[] = [];

    await expect(
      recoverManagedUpdater({ ...options(root, daemon, log), docker: broken }),
    ).resolves.toBeDefined();

    const journal = await readUpdateJournal(root);
    expect(journal?.phase).not.toBe('committed');
    expect(journal?.phase).not.toBe('rolled-back');
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
  });

  /** Without an operation to own the outcome, a broken daemon is simply a broken
   *  Updater — exiting hands the retry to the restart policy. */
  it('fails to start when reconciliation fails and nothing is in flight', async () => {
    const { root, daemon, oldContainerId } = await adoptedDeployment('update-runner-recovery');
    await daemon.docker.removeContainer(oldContainerId);
    const broken: UpdateRunnerDocker = {
      ...daemon.docker,
      createContainer: async () => Promise.reject(new Error('daemon is unhappy')),
    };

    await expect(
      recoverManagedUpdater({ ...options(root, daemon), docker: broken }),
    ).rejects.toThrow(/daemon is unhappy/);
  });

  it('still reconciles a stopped Server when the journal has nothing to finish', async () => {
    const { root, daemon, oldContainerId } = await adoptedDeployment('update-runner-recovery');
    await daemon.docker.stopContainer(oldContainerId);

    await recoverManagedUpdater(options(root, daemon));

    expect(await readUpdateJournal(root)).toBeNull();
    expect(daemon.status(MANAGED_SERVER_NAME)).toBe('running');
    expect(daemon.find(MANAGED_SERVER_NAME)).toBe(oldContainerId);
  });
});

describe('updater-side image attestation', () => {
  const journal = (targetDigest: string) => ({ targetDigest }) as never;

  it('accepts an official digest whose image declares a released version', async () => {
    const { daemon } = await adoptedDeployment('update-runner-verify');
    await expect(
      createOfficialImageVerifier(daemon.docker)(journal(newImage)),
    ).resolves.toBeUndefined();
  });

  it('refuses an image outside the official Server repository', async () => {
    const { daemon } = await adoptedDeployment('update-runner-verify');
    await expect(
      createOfficialImageVerifier(daemon.docker)(
        journal(`ghcr.io/attacker/verity-server@sha256:${'c'.repeat(64)}`),
      ),
    ).rejects.toThrow(/not an official Verity Server digest/);
  });

  it('refuses an image that is not a published Verity Server build', async () => {
    for (const environment of [[], ['VERITY_SERVER_VERSION=0.0.0-dev']])
      await expect(
        createOfficialImageVerifier({
          inspectImageEnv: async () => Promise.resolve(environment),
        })(journal(newImage)),
      ).rejects.toThrow(/does not declare a released Verity Server version/);
  });
});

it.each(['created', 'exited', 'running', 'foreign', 'inventory', 'orphan-read'])(
  'handles a seed helper left across restart (%s)',
  async (state) => {
    const { root, daemon } = await adoptedDeployment('seed-retry');
    const journal = await journalled(root);
    await retrySeedCleanup(root, daemon.docker);
    expect(await lastCleanup(root)).toBeUndefined();
    await createUpdateRunner(options(root, daemon)).run();
    await runSeedCleanup(
      root,
      journal.updateId,
      async () => {
        throw new Error('inventory unavailable');
      },
      () => Date.now() - 31 * 60000,
    );
    const updater = await daemon.docker.createContainer({
      image: newImage,
      name: 'updater',
      binds: ['/opt/agent-seed:/opt/agent-seed:ro'],
      labels: { 'verity.managed-role': 'updater', 'verity.managed-deployment-id': DEPLOYMENT_ID },
    });
    const orphan = await daemon.docker.createContainer({
      image: newImage,
      name: 'verity-agent-seed-cleanup-g1',
      labels: {
        'verity.managed-role': 'agent-seed-cleanup',
        'verity.managed-deployment-id': state === 'foreign' ? 'other' : DEPLOYMENT_ID,
      },
    });
    if (state === 'running') await daemon.docker.startContainer(orphan.id);
    if (state === 'exited') await daemon.docker.stopContainer(orphan.id);
    await daemon.docker.startContainer(updater.id);
    if (state === 'inventory' || state === 'orphan-read') {
      const list = vi.mocked(daemon.docker.listContainers!);
      if (state === 'orphan-read') list.mockResolvedValueOnce(await list());
      list.mockRejectedValueOnce(new Error('private daemon error'));
      await retrySeedCleanup(root, daemon.docker);
      expect((await lastCleanup(root))?.outcome).toBe('inventory-unavailable');
      expect(daemon.find('verity-agent-seed-cleanup-g1')).toBe(orphan.id);
      return;
    }
    await retrySeedCleanup(root, daemon.docker);
    await retrySeedCleanup(root, daemon.docker);
    if (state === 'running' || state === 'foreign') {
      expect(daemon.find('verity-agent-seed-cleanup-g1')).toBe(orphan.id);
      expect((await lastCleanup(root))?.outcome).toBe('helper-failed');
      return;
    }
    expect(daemon.docker.removeStoppedContainer).toHaveBeenCalledWith(orphan.id);
    expect((await lastCleanup(root))?.outcome).toBe('completed');
    expect(
      vi
        .mocked(daemon.docker.createContainer)
        .mock.calls.filter(([spec]) => spec.command?.[0] === 'cleanup-agent-seed'),
    ).toHaveLength(1);
  },
);
