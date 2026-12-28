import { recoverRetirement } from './self-update/retirement.js';
import { retrySeedCleanup } from './self-update/managed-companion-reconcile.js';
import { offeredPostgresUpgrade } from './self-update/postgres-major-upgrade.js';
import { reconcileInstalledProjectEgressHost } from './self-update/project-egress-provisioning.js';
import { reassessProjectEgressPackageDrift } from './self-update/project-egress-drift.js';
import {
  newProjectEgressRecoveryState,
  PROJECT_EGRESS_RECOVERY_CHECK_MS,
  recoverProjectEgressController,
  type ProjectEgressRecoveryOutcome,
} from './self-update/project-egress-recovery.js';
import {
  freeBytesBesideVolume,
  recoverStoppedControlPlanePostgres,
  type PostgresRecoveryOutcome,
} from './self-update/postgres-recovery.js';
import { hostRuntimePreparationReady } from './self-update/host-runtimes.js';
import { lstat, readFile, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { AGENT_SEED_MOUNT_PATH } from './self-update/agent-seed-stamp.js';
import { createDockerClient } from './docker.js';
import { recoverManagedUpdater } from './self-update/update-runner.js';
import { legacyBackupScheduler } from './self-update/backup-upgrade.js';
import {
  enableManagedMatrixConnector,
  reconcileManagedMatrixConnector,
} from './self-update/managed-matrix-connector.js';
import { createStandbyExchange } from './self-update/standby-directive.js';
import { startUpdaterStatusServer } from './self-update/updater-status.js';
import { readControlPlanePostgresState } from './self-update/postgres-image.js';
import {
  MANAGED_DEPLOYMENT_ROOT,
  readManagedDeployment,
  type ManagedDeploymentState,
} from './self-update/managed-deployment.js';

/**
 * The group allowed to use the Updater's control socket.
 *
 * Derived from the sealed spec rather than from the environment: the same
 * document that decides the Server runs as this gid also decides whether the
 * control volume reaches it. A deployment sealed before the mount existed keeps
 * an owner-only socket, which is exactly right — its Server has no path to the
 * volume, so publishing a token there would widen the boundary for nobody.
 */
function updaterPeerGid(state: ManagedDeploymentState): number | undefined {
  if (!state.managed) return undefined;
  const mounted = state.spec.mounts.some(
    (mount) => mount.source.kind === 'volume' && mount.source.name === 'verity-updater-control',
  );
  return mounted ? state.spec.user.gid : undefined;
}

export async function startManagedUpdaterMain(): Promise<void> {
  const tokenFile = process.env.VERITY_UPDATER_TOKEN_FILE;
  if (tokenFile === undefined || !tokenFile.startsWith('/run/secrets/')) {
    throw new Error('VERITY_UPDATER_TOKEN_FILE must name a /run/secrets file');
  }
  const tokenInfo = await lstat(tokenFile);
  if (
    !tokenInfo.isFile() ||
    tokenInfo.isSymbolicLink() ||
    tokenInfo.uid !== process.geteuid?.() ||
    (tokenInfo.mode & 0o077) !== 0
  ) {
    throw new Error('Updater control token file must be a private regular file');
  }
  const token = (await readFile(tokenFile, 'utf8')).trim();
  const docker = createDockerClient({
    baseUrl: 'unix:///var/run/docker.sock',
    // Pulls outside update preparation (companions, the control-plane runner)
    // narrate their progress too; preparation passes its own log per call.
    pullLog: (message) => {
      console.log(`[self-update] ${message}`);
    },
  });
  // Publish standby before recovery so restarting Servers can establish
  // lock eligibility. Keep new work closed until recovery finishes.
  const standby = createStandbyExchange();
  let runner: Awaited<ReturnType<typeof recoverManagedUpdater>>;
  let recovering = true;
  const peerGid = updaterPeerGid(await readManagedDeployment(MANAGED_DEPLOYMENT_ROOT));
  let matrixReconcilePending = false;
  let matrixReconcileRequested = false;
  let matrixRetry: ReturnType<typeof setTimeout> | undefined;
  let stopping = false;
  const scheduleMatrixReconcile = (): void => {
    if (stopping) return;
    if (matrixReconcilePending) {
      matrixReconcileRequested = true;
      return;
    }
    matrixReconcilePending = true;
    void runner
      .enqueueExclusive(() =>
        reconcileManagedMatrixConnector({ managedRoot: MANAGED_DEPLOYMENT_ROOT, docker }),
      )
      .catch((error: unknown) => {
        console.error('managed Matrix connector reconciliation failed', error);
        if (!stopping) {
          matrixRetry = setTimeout(() => {
            matrixRetry = undefined;
            scheduleMatrixReconcile();
          }, 10_000);
          matrixRetry.unref?.();
        }
      })
      .finally(() => {
        matrixReconcilePending = false;
        if (matrixReconcileRequested) {
          matrixReconcileRequested = false;
          if (matrixRetry !== undefined) clearTimeout(matrixRetry);
          matrixRetry = undefined;
          scheduleMatrixReconcile();
        }
      });
  };
  // Passed only when the read-only seed mount is really there. A deployment
  // whose compose file predates that mount has to report "not visible", which
  // is a different fact from "mounted, and the seed carries no stamp" — the
  // first says nothing about the sandboxes, the second says they are running
  // wrappers of unknown provenance.
  const managedSeedPath = join(AGENT_SEED_MOUNT_PATH, '.current');
  const agentSeedPath = await stat(managedSeedPath).then(
    (info) => (info.isDirectory() ? managedSeedPath : undefined),
    () => undefined,
  );
  const updater = await startUpdaterStatusServer({
    socketPath: '/run/verity-updater/control/updater.sock',
    token,
    managedRoot: MANAGED_DEPLOYMENT_ROOT,
    standby,
    hostRuntimeReady: (targetDigest) => hostRuntimePreparationReady(docker, targetDigest),
    // What the reconcile above concluded. An Updater that tolerated a running
    // Server on a drifted environment has to be able to say so, or the
    // tolerance is indistinguishable from not having looked.
    recovering: () => recovering,
    get reconcile() {
      return recovering ? { status: 'unknown' as const } : runner.reconcile;
    },
    // Read fresh on every request rather than captured once: the digest this
    // answers for changes underneath the boundary — a cutover swaps it — and a
    // value taken at startup would keep reporting the state that existed
    // before the update that fixed it (ADR 0008 D14).
    postgres: async () => {
      const state = await readManagedDeployment(MANAGED_DEPLOYMENT_ROOT);
      if (!state.managed) throw new Error(state.reason);
      return readControlPlanePostgresState({
        docker,
        serverImage: state.spec.image,
        network: state.spec.network,
      });
    },
    postgresUpgradeImage: (serverImage, from, to) =>
      offeredPostgresUpgrade(docker, serverImage, from, to),
    ...(agentSeedPath === undefined ? {} : { agentSeedPath }),
    ...(peerGid === undefined ? {} : { peerGid }),
    onOperationAccepted: () => {
      runner.start();
    },
    onRetryRequested: () => runner.retryNow(),
    onMatrixConfigured: async () => {
      await enableManagedMatrixConnector(MANAGED_DEPLOYMENT_ROOT);
      if (matrixRetry !== undefined) {
        clearTimeout(matrixRetry);
        matrixRetry = undefined;
      }
      scheduleMatrixReconcile();
    },
  });
  let lastPostgresOutcome: PostgresRecoveryOutcome | undefined;
  const recoverPostgres = async () => {
    const state = await readManagedDeployment(MANAGED_DEPLOYMENT_ROOT);
    if (!state.managed) return;
    const outcome = await recoverStoppedControlPlanePostgres({
      docker,
      network: state.spec.network,
      freeBytesFor: async (dataSource) => {
        // The Updater measures the deployment volume it mounts; its host
        // source tells whether the database volume lives beside it.
        const self = await docker.inspectContainer(hostname()).catch(() => undefined);
        const measuredSource = self?.mounts?.find(
          (mount) => mount.destination === MANAGED_DEPLOYMENT_ROOT,
        )?.source;
        return freeBytesBesideVolume(dataSource, MANAGED_DEPLOYMENT_ROOT, measuredSource);
      },
    });
    if (outcome !== lastPostgresOutcome && outcome !== 'running')
      console.warn(`[self-update] control-plane PostgreSQL: ${outcome}`);
    lastPostgresOutcome = outcome;
  };
  try {
    runner = await recoverManagedUpdater({
      managedRoot: MANAGED_DEPLOYMENT_ROOT,
      docker,
      cutover: { standby },
      recoverPostgres,
    });
    recovering = false;
  } catch (error) {
    await updater.close();
    throw error;
  }
  // Connector failures must not keep the update control socket offline.
  scheduleMatrixReconcile();
  // A successor can complete the predecessor's pending Staging provisioning
  // only from the installed sealed deployment and durable channel authority.
  void runner
    .enqueueExclusive(async () => {
      const result = await reconcileInstalledProjectEgressHost({
        managedRoot: MANAGED_DEPLOYMENT_ROOT,
        docker,
      });
      console.log(`[self-update] Staging network preparation: ${result}`);
    })
    .catch(() => {
      console.error('Installed Staging network preparation remains pending');
    });
  // A Staging host whose packages moved under an unattended upgrade stops its
  // network protection controller; re-assess it without waiting for an update.
  let egressDriftPending = false;
  const checkEgressDrift = () => {
    if (stopping || egressDriftPending) return;
    egressDriftPending = true;
    void runner
      .enqueueExclusive(async () => {
        const result = await reassessProjectEgressPackageDrift({
          managedRoot: MANAGED_DEPLOYMENT_ROOT,
          docker,
        });
        if (result === 'reassessed' || result === 'deferred')
          console.log(`[self-update] Network protection package drift: ${result}`);
      })
      .catch(() => {
        console.error('Network protection package drift could not be re-assessed');
      })
      .finally(() => {
        egressDriftPending = false;
      });
  };
  // A controller that stayed down after systemd's own restarts keeps every protected
  // Sandbox from starting until someone starts it.
  const egressRecovery = newProjectEgressRecoveryState();
  let lastEgressRecovery: ProjectEgressRecoveryOutcome | undefined;
  let egressRecoveryPending = false;
  const egressRecoveryWatch = setInterval(() => {
    if (stopping || egressRecoveryPending) return;
    egressRecoveryPending = true;
    void runner
      .enqueueExclusive(async () => {
        const outcome = await recoverProjectEgressController({
          managedRoot: MANAGED_DEPLOYMENT_ROOT,
          docker,
          state: egressRecovery,
        });
        if (outcome !== lastEgressRecovery && !['not-managed', 'serving'].includes(outcome))
          console.warn(`[self-update] Network protection service recovery: ${outcome}`);
        lastEgressRecovery = outcome;
      })
      .catch(() => {
        console.error('Network protection service recovery could not run');
      })
      .finally(() => {
        egressRecoveryPending = false;
      });
  }, PROJECT_EGRESS_RECOVERY_CHECK_MS);
  egressRecoveryWatch.unref?.();
  // Open the control boundary first: the repair uses the normal standby and
  // quiesce exchange. It never recreates a live Server outside that lifecycle.
  const prepareBackup = legacyBackupScheduler({ managedRoot: MANAGED_DEPLOYMENT_ROOT, docker });
  const scheduleBackup = async () => {
    if (await prepareBackup()) runner.start();
  };
  void runner.enqueueExclusive(scheduleBackup).catch((error: unknown) => {
    console.error('Automatic backup preparation could not be scheduled', error);
  });
  // After the control-boundary repair, so a re-assessment never runs ahead of it.
  let cleaning = false;
  const cleanup = () => {
    if (stopping || cleaning) return;
    cleaning = true;
    void runner
      .enqueueExclusive(async () => {
        await recoverRetirement(MANAGED_DEPLOYMENT_ROOT, docker, undefined, standby).catch(() =>
          console.warn('Server retirement deferred'),
        );
        await retrySeedCleanup(MANAGED_DEPLOYMENT_ROOT, docker).catch(() =>
          console.warn('Seed cleanup deferred'),
        );
        await scheduleBackup();
      })
      .catch(() => console.warn('Maintenance deferred'))
      .finally(() => {
        cleaning = false;
      });
  };
  // Allow two idle follower polls to
  // acknowledge the journal directive before retrying a running predecessor.
  const afterSocket = setTimeout(cleanup, 5000);
  afterSocket.unref();
  const cleanupWatch = setInterval(() => cleanup(), 30 * 60_000);
  cleanupWatch.unref();
  checkEgressDrift();
  const egressDriftWatch = setInterval(checkEgressDrift, 30 * 60_000);
  egressDriftWatch.unref?.();
  // A crashed database whose own restart failed stays down until someone starts
  // it; through the exclusive queue this never races a cutover's deliberate stop.
  let postgresCheckPending = false;
  const postgresWatch = setInterval(() => {
    if (stopping || postgresCheckPending) return;
    postgresCheckPending = true;
    void runner
      .enqueueExclusive(recoverPostgres)
      .catch((error: unknown) => {
        console.error('Control-plane PostgreSQL check failed', error);
      })
      .finally(() => {
        postgresCheckPending = false;
      });
  }, 60_000);
  postgresWatch.unref?.();
  const stop = async (): Promise<void> => {
    stopping = true;
    clearInterval(postgresWatch);
    clearTimeout(afterSocket);
    clearInterval(cleanupWatch);
    clearInterval(egressDriftWatch);
    clearInterval(egressRecoveryWatch);
    if (matrixRetry !== undefined) clearTimeout(matrixRetry);
    await updater.close();
    // Every step is journalled before it runs, so being killed here is safe —
    // but finishing the current one avoids an avoidable resume.
    await runner.idle();
    process.exit(0);
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
  return;
}
