import { installCleanupAlerts, readAlerts } from './checkout-alerts.js';
import { createCheckoutReview } from './checkout-diagnostics.js';
import type { RemoteHead } from './checkout-review.js';
import { installCheckoutCleanup, readCheckoutCleanup } from './checkout-cleanup.js';
import type { EventStore } from '@verity/store';
import { projectForgeProvider } from './project-forge-provider.js';
import { checkoutDiagnostics } from './checkout-diagnostics.js';
import { deletionDiagnostics, pendingDeletionRows } from './deletion-diagnostics.js';
import type { StorageHistory } from './storage-history.js';
import { storageEvidence } from './storage-evidence.js';
import type { FastifyInstance } from 'fastify';
import { getDockerExecDiagnostics } from './docker-exec-diagnostics.js';
import { hostname } from 'node:os';
import type { EmbeddedServerConfig } from './embedded-types.js';
import type { BuildStorage } from './build-storage.js';
import type { DependencyCapacity } from './dependency-capacity.js';
import type { ProvisionerImpl } from './provisioner.js';
import type { DataVolumeUsage } from './data-volume-usage.js';
import type { SessionStorage } from './session-storage.js';
import type { RunnerCacheStorage } from './runner-cache-storage.js';
import { createDiagnosticDockerRead, createRuntimeDiagnostics } from './runtime-diagnostics.js';
import { createDockerTool } from './docker-tool.js';
import { isUnixBaseUrl, parseUnixBaseUrl } from './docker.js';
import { createDockerChanges, createDockerChangeTransport } from './docker-tool-changes.js';
import { databaseStorageBytes } from './embedded-build-storage.js';
import { readNativeReclamation } from './storage-reclamation.js';
import { sessionStorageDiagnostics } from './session-storage.js';
import { dockerGcDiagnostics, type DockerGcReport } from './docker-gc.js';
import { maintenanceStatus } from './embedded-maintenance.js';
import type { ProjectEgressHealth } from './project-egress-health.js';

/** Lease sweeps and ledger pruning run on their own timers; show their last result. */
function maintenanceView() {
  const status = maintenanceStatus();
  return status
    ? { containerdLeases: status.containerdLeases ?? null, runnerFrames: status.runnerFrames }
    : null;
}

export function createEmbeddedRuntimeDiagnostics(ctx: {
  config: Pick<
    EmbeddedServerConfig,
    | 'dockerBaseUrl'
    | 'hostCloneRoot'
    | 'dataVolumeRoot'
    | 'diagnosticServerContainerId'
    | 'hostDiagnosticSnapshotPath'
  >;
  history?: StorageHistory | undefined;
  db: Parameters<typeof databaseStorageBytes>[0];
  buildStorage: Pick<BuildStorage, 'unresolvedAttempts' | 'queueState'> | undefined;
  dependencyCapacity: Pick<DependencyCapacity, 'diagnostics'> | undefined;
  sessionStorage: Pick<SessionStorage, 'lastReport'> | undefined;
  runnerCacheStorage: Pick<RunnerCacheStorage, 'lastReport'> | undefined;
  volumeUsage: Pick<DataVolumeUsage, 'diagnostics'> | undefined;
  provisioner: Pick<ProvisionerImpl, 'lastBuildFailure'> | undefined;
  getLastDockerGcReport: () => DockerGcReport | undefined;
  projectEgressHealth: () => Promise<ProjectEgressHealth>;
}) {
  const {
    config,
    db,
    buildStorage,
    dependencyCapacity,
    sessionStorage,
    runnerCacheStorage,
    volumeUsage,
    provisioner,
    getLastDockerGcReport,
    projectEgressHealth,
  } = ctx;
  const ownership = checkoutDiagnostics(db, config.hostCloneRoot);
  return createRuntimeDiagnostics({
    dockerBaseUrl: config.dockerBaseUrl,
    dataRoot: config.dataVolumeRoot,
    serverContainerId: config.diagnosticServerContainerId?.trim() || hostname(),
    hostSnapshotPath: config.hostDiagnosticSnapshotPath,
    builderMigrationPath: '/run/verity-buildkit/migration-status.json',
    builderAdmissionDirectory: '/run/verity-buildkit',
    buildStorageReportPath: '/run/verity-host-diagnostics/storage.json',
    buildStorageReservations: () => buildStorage?.unresolvedAttempts() ?? [],
    buildQueue: () => buildStorage?.queueState() ?? { waiting: 0 },
    dependencyCapacity: () => dependencyCapacity?.diagnostics(),
    storageReclamation: async () => {
      const report = sessionStorage?.lastReport;
      const databaseBytes = await databaseStorageBytes(db);
      const nativeBuildkit = await readNativeReclamation();
      const lastDockerGcReport = getLastDockerGcReport();
      const dataVolume = volumeUsage?.diagnostics() ?? null;
      const raw = {
        accounting:
          'Image and dependency sizes are estimates with shared layers/reflinks; do not sum categories. Unknown measurements are null. No freed-byte claim is inferred from apparent sizes.',
        lastGc: lastDockerGcReport ? dockerGcDiagnostics(lastDockerGcReport) : null,
        maintenance: maintenanceView(),
        sessionDeletions: await deletionDiagnostics(pendingDeletionRows(db)).catch(() => null),
        cleanupAlerts: await readAlerts(db).catch(() => null),
        checkoutCleanup: await readCheckoutCleanup(db).catch(() => null),
        checkoutOwnership: await ownership(report, dataVolume?.complete),
        dataVolume,
        worktrees: report ? sessionStorageDiagnostics(report) : null,
        runnerCaches: runnerCacheStorage?.lastReport ?? null,
        databaseBytes,
        nativeBuildkit,
        activeBuildkitBytes:
          typeof nativeBuildkit?.overlayAllocatedBytes === 'number'
            ? nativeBuildkit.overlayAllocatedBytes
            : null,
      };
      const history = await ctx.history?.snapshot();
      return { ...raw, ...(history ? { history } : {}), evidence: storageEvidence(raw) };
    },
    projectBuildFailure: (projectId) => provisioner?.lastBuildFailure(projectId),
    projectEgress: () => projectEgressHealth(),
  });
}

export function installEmbeddedDockerExecDiagnostics(app: FastifyInstance): void {
  // Fixed-purpose counters exclude command arguments, environment values and identities.
  let previousDockerExecCounts = getDockerExecDiagnostics();
  const dockerExecDiagnosticTimer = setInterval(() => {
    const current = getDockerExecDiagnostics();
    if (
      current.started === previousDockerExecCounts.started &&
      current.active === previousDockerExecCounts.active
    )
      return;
    previousDockerExecCounts = current;
    app.log.info({ dockerExec: current }, 'verity: docker exec activity diagnostic');
  }, 60_000);
  dockerExecDiagnosticTimer.unref();
  app.addHook('onClose', () => clearInterval(dockerExecDiagnosticTimer));
}

/** `verity_docker` reads through the same GET-only transport as the diagnostics snapshot.
 *  Without a deadline that transport still bounds every single read at five seconds. */
function createEmbeddedDockerTool(
  config: Pick<
    EmbeddedServerConfig,
    'dockerBaseUrl' | 'hostCloneRoot' | 'diagnosticServerContainerId'
  >,
) {
  const { dockerBaseUrl } = config;
  return dockerBaseUrl === undefined
    ? undefined
    : createDockerTool({
        read: createDiagnosticDockerRead(dockerBaseUrl),
        changes: createDockerChanges({
          transport: createDockerChangeTransport(dockerBaseUrl),
          writableBindRoots: [config.hostCloneRoot],
          daemonSocket: isUnixBaseUrl(dockerBaseUrl)
            ? parseUnixBaseUrl(dockerBaseUrl).socketPath
            : undefined,
          // The same identity the diagnostics snapshot uses for the Server's container.
          selfContainer: config.diagnosticServerContainerId?.trim() || hostname(),
        }),
      });
}

/** What the project's code host knows about a branch or commit; never a clone's refs. */
function codeHost(
  eventStore: Parameters<typeof projectForgeProvider>[0],
  githubForge: Parameters<typeof projectForgeProvider>[1],
): RemoteHead {
  const operations = async (id: string) => {
    const project = await eventStore.getProject(id);
    if (!project || !['github', 'forgejo'].includes(project.kind ?? 'github')) return undefined;
    const provider = await projectForgeProvider(eventStore, githubForge, project);
    return provider?.repositoryOperations(project);
  };
  return Object.assign(
    async (id: string, branch: string) => (await operations(id))?.branchHead(branch),
    {
      published: async (id: string, sha: string) =>
        (await (await operations(id))?.commitPublished?.(sha)) ?? false,
    },
  );
}

/** Watch for checkouts without an owner, and remove the finished ones once that is switched on. */
export function installCheckoutMaintenance(
  app: FastifyInstance,
  ctx: {
    db: Parameters<typeof installCheckoutCleanup>[1];
    config: Pick<EmbeddedServerConfig, 'hostCloneRoot'>;
    eventStore: EventStore;
    githubForge: Parameters<typeof projectForgeProvider>[1];
  },
): void {
  const root = ctx.config.hostCloneRoot;
  installCleanupAlerts(app, ctx.db, root);
  installCheckoutCleanup(
    app,
    ctx.db,
    root,
    ctx.eventStore,
    codeHost(ctx.eventStore, ctx.githubForge),
  );
}

export function createDiagnosticBindings(
  eventStore: Parameters<typeof projectForgeProvider>[0],
  githubForge: Parameters<typeof projectForgeProvider>[1],
  ctx: Parameters<typeof createEmbeddedRuntimeDiagnostics>[0] & { config: EmbeddedServerConfig },
) {
  const { db, config } = ctx;
  return {
    runtimeDiagnostics: createEmbeddedRuntimeDiagnostics(ctx),
    dockerTool: createEmbeddedDockerTool(config),
    checkoutReview: createCheckoutReview(
      db,
      config.hostCloneRoot,
      codeHost(eventStore, githubForge),
    ),
  };
}
