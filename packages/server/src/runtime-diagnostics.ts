import { cleanupAlertsSchema } from './checkout-alerts.js';
import { checkoutCleanupSchema } from '@verity/events';
import { checkoutDiagnosticsSchema } from './checkout-diagnostics.js';
import { deletionDiagnosticsSchema } from './deletion-diagnostics.js';
import { REGULAR_REASONS, RUN_STOPS } from './data-volume-usage.js';
import { LOAD_REASONS } from './maintenance-load.js';
import { recoveryResults } from './recovery-witness.js';
import { unprovenRemovals } from './unproven-dependencies.js';
import { historySchema } from './storage-history.js';
import { runnerEvidenceCoverage, evidenceSchema } from './storage-evidence.js';
import { attributionSchema } from './data-volume-attribution.js';
import { coverageSchema } from './session-storage-usage.js';
import { nativeRetirementSchema, runnerCacheReclamationSchema } from '@verity/events';
import { builderAdmissionMessage, readBuilderAdmissionState } from './builder-admission.js';
import { readHostStorageEvidence, type UnresolvedBuildAttempt } from './build-storage.js';
import { request as httpRequest } from 'node:http';
import { open, stat, statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import { availableParallelism, freemem, loadavg, totalmem } from 'node:os';
import { getHeapStatistics } from 'node:v8';
import { z } from 'zod';
import type { DependencyCapacity } from './dependency-capacity.js';
import { projectEgressHealthReasons, type ProjectEgressHealth } from './project-egress-health.js';
import { parseUnixBaseUrl } from './docker.js';

const number = z.number().finite().nonnegative();
const timestamp = z.string().datetime({ offset: true });
const containerId = z.string().regex(/^[a-f0-9]{12,64}$/u);
export const runtimeWindowSchema = z
  .object({ since: timestamp.optional(), until: timestamp.optional() })
  .strict();
export type RuntimeWindow = z.infer<typeof runtimeWindowSchema>;
const runtimeEvidenceSchema = z.object({
  at: timestamp,
  source: z.enum(['kernel', 'runtime', 'server', 'runner', 'updater', 'docker']),
  code: z.enum([
    'oom_kill',
    'memory_pressure',
    'kernel_fault',
    'disk_pressure',
    'resource_limit',
    'runtime_started',
    'runtime_stopped',
    'runtime_error',
    'runtime_disconnect',
    'runtime_failure',
    'runner_reconcile_failed',
    'update_started',
    'update_completed',
    'update_failed',
    'create',
    'start',
    'die',
    'destroy',
    'oom',
    'kill',
    'stop',
    'restart',
    'pause',
    'unpause',
    'health_status',
  ]),
  containerId: containerId.optional(),
  bootId: z
    .string()
    .regex(/^[a-f0-9]{32}$/u)
    .optional(),
  exitCode: z.number().int().optional(),
  signal: z.number().int().optional(),
});
const sourceState = z.enum(['available', 'unavailable', 'failed']);
export const hostDiagnosticSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  observedAt: timestamp,
  since: timestamp,
  until: timestamp,
  sources: z.object({ kernel: sourceState, runtime: sourceState, docker: sourceState.optional() }),
  truncated: z.boolean(),
  records: z.array(runtimeEvidenceSchema).max(400),
  truncatedUntil: timestamp.optional(),
  dockerUntil: timestamp.optional(),
});
const containerSchema = z.object({
  id: containerId,
  role: z.enum(['project', 'server', 'runner', 'updater', 'gateway', 'database', 'connector']),
  state: z.enum([
    'created',
    'running',
    'paused',
    'restarting',
    'removing',
    'exited',
    'dead',
    'unknown',
  ]),
  imageId: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/u)
    .nullable(),
  runtime: z.enum(['runsc', 'runsc-project', 'runc', 'other', 'unknown']),
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  exitCode: z.number().int().nullable(),
  oomKilled: z.boolean().nullable(),
  restartCount: number.nullable(),
  memoryLimitBytes: number.nullable(),
  memorySwapLimitBytes: z.number().finite().nullable(),
  nanoCpus: number.nullable(),
  pidsLimit: z.number().finite().nullable(),
  health: z.enum(['healthy', 'unhealthy', 'starting', 'none', 'unknown']),
  stats: z.object({
    state: sourceState,
    observedAt: timestamp.nullable(),
    memoryUsageBytes: number.nullable(),
    memoryPeakBytes: number.nullable(),
    memoryLimitBytes: number.nullable(),
    memoryFailures: number.nullable(),
    pids: number.nullable(),
    pidsPressure: z.enum(['unknown', 'normal', 'near_limit', 'at_limit']).default('unknown'),
  }),
  logs: z.object({
    state: sourceState,
    truncated: z.boolean(),
    records: z.array(runtimeEvidenceSchema).max(100),
  }),
});
const builderMigrationSchema = z
  .object({
    version: z.literal(1),
    state: z.enum(['deferred', 'migrating', 'converged', 'rolled-back', 'blocked']),
    message: z.string().max(200),
    observedAt: timestamp,
  })
  .strict();
const builderAdmissionSchema = z
  .object({
    state: z.enum([
      'provisioned',
      'migration-pending',
      'not-provisioned',
      'incomplete',
      'unreadable',
    ]),
    message: z.string().max(300),
  })
  .strict();
const buildStorageEvidenceSchema = z
  .object({
    state: z.enum(['complete', 'partial']),
    problems: z.array(z.string().max(200)).max(10),
  })
  .strict();
const buildStorageReservationSchema = z
  .object({
    attempt: z.string().max(80),
    operation: z.enum(['build-export', 'image-import', 'protected-build', 'local']),
    startedAt: timestamp.optional(),
    reservedBytes: number,
    reason: z.string().max(200),
  })
  .strict();
const count = z.number().int().nonnegative();
const maintenanceSchema = z.object({
  containerdLeases: z
    .object({
      observedAt: z.string(),
      state: z.enum(['complete', 'unavailable', 'failed']),
      leases: count,
      unlabeled: count,
      oldestUnlabeledAt: z.string().nullable(),
      deleted: count,
      snapshots: count.nullable(),
      error: z.string().max(300).nullable(),
      dryRun: z.boolean(),
    })
    .nullable(),
  runnerFrames: z.object({
    lastRunAt: z.string().nullable(),
    lastDeletedRows: count,
    lastPrunedTurns: count,
    totalDeletedRows: count,
    walkedToEnd: z.boolean(),
    lastError: z.string().max(200).nullable(),
  }),
});
const storageReclamationSchema = z.object({
  maintenance: maintenanceSchema.nullable().optional(),
  history: historySchema.optional(),
  evidence: evidenceSchema.optional(),
  accounting: z.string().max(300),
  lastGc: z
    .object({
      observedAt: timestamp,
      endedAt: timestamp.optional(),
      containersRemoved: z.array(z.string()).max(100),
      retainedContainers: z.array(z.object({ name: z.string(), reason: z.string() })).optional(),
      imagesRemoved: z.number().int().nonnegative(),
      lowDisk: z.boolean(),
      errors: z.number().int().nonnegative(),
      // Optional: passes from servers before error details and freed amounts omit them.
      errorDetails: z
        .array(z.object({ resource: z.string().max(200), message: z.string().max(500) }))
        .max(20)
        .optional(),
      freed: z
        .object({
          estimatedImageBytes: number,
          exclusiveImageLayerBytes: number.nullable(),
          buildCacheBytes: number,
          volumesRemoved: number,
          builderVolumesRemoved: number,
          relaysRemoved: number,
          measuredFreeBytesDelta: z.number().finite().nullable(),
        })
        .optional(),
      stoppedContainerPins: z.object({
        images: number,
        containers: number,
        estimatedBytes: number,
        reclaimableBytes: number.optional(),
      }),
      keptImageReasons: z
        .array(
          z.object({
            imageId: z.string(),
            containers: z.array(z.string()).max(100),
            reason: z
              .enum([
                'stopped-container',
                'generation',
                'project-reference',
                'recent-untagged',
                'unproven-untagged',
              ])
              .optional(),
            refs: z.array(z.string()).max(10).optional(),
            size: number.optional(),
          }),
        )
        .max(100),
    })
    .nullable(),
  worktrees: z
    .object({
      observedAt: timestamp,
      // Optional: diagnostics from servers before session coverage omit both.
      completed: z.boolean().optional(),
      sessions: z
        .object({
          total: number,
          visited: number,
          held: number,
          noActivity: number,
          busy: number,
          unmanaged: number.optional(),
        })
        .optional(),
      coverage: coverageSchema.optional(),
      cycle: z
        .object({
          startedAt: timestamp,
          passes: number,
          sessionsVisited: number,
          dependenciesRemoved: number,
          worktreesRetired: number,
          dependencyBytesRemoved: number,
        })
        .optional(),
      dependenciesRemoved: number,
      worktreesRetired: number,
      comparedDependencyBytes: number,
      // Optional: passes from servers before shared dependency files omit it.
      sharedDependencyBytes: number.optional(),
      dependencyCopies: z
        .array(
          z.object({
            path: z.string().max(500),
            availableBytes: number,
            freeInodes: number,
            reserveBytes: number,
            reserveInodes: number,
            requiredBytes: number,
            requiredInodes: number,
            copiedFiles: number,
            copiedBytes: number,
            sharingEnabled: z.boolean(),
            observedAt: timestamp,
          }),
        )
        .max(20)
        .optional(),
      blockerUsage: z
        .object({
          truncated: z.boolean(),
          groups: z
            .array(
              z.object({
                reason: z.string().max(500),
                count: number,
                reports: number.optional(),
                measured: number,
                unknown: number,
                sampledBytes: number,
                linkedBytes: number,
              }),
            )
            .max(100),
        })
        .optional(),
      inventoryProofs: z
        .object({
          visited: number,
          truncated: z.boolean(),
          groups: z
            .array(
              z.object({
                identity: z.string().max(64),
                reason: z.string().max(80),
                count: number,
                measured: number,
                unknown: number.optional(),
                sampledBytes: number,
                linkedBytes: number,
              }),
            )
            .max(100),
        })
        .optional(),
      recoveryAssessment: recoveryResults.optional(),
      unprovenRemovals: unprovenRemovals.optional(),
      recoveryHolds: z
        .object({
          count: number,
          sampledBytes: number,
          oldestObservedAt: number.nullable(),
          complete: z.boolean(),
        })
        .optional(),
      worktreeSampledBytes: number.nullable(),
      dependencySampledBytes: number.nullable(),
      usageComplete: z.boolean(),
      dryRun: z.boolean(),
      blockers: z.array(z.object({ path: z.string(), reason: z.string().max(500) })).max(100),
    })
    .nullable(),
  runnerCaches: runnerCacheReclamationSchema
    .extend({ coverage: runnerEvidenceCoverage.optional() })
    .nullable()
    .optional(),
  sessionDeletions: deletionDiagnosticsSchema.nullable().optional(),
  cleanupAlerts: cleanupAlertsSchema.nullable().optional(),
  checkoutCleanup: checkoutCleanupSchema.nullable().optional(),
  checkoutOwnership: checkoutDiagnosticsSchema.nullable().optional(),
  // Optional: diagnostics from servers before the data-volume breakdown omit it.
  dataVolume: z
    .object({
      checkpointBytes: number.optional(),
      checkpointIssue: z.enum(['invalid', 'write']).optional(),
      checkpointProblem: z
        .object({
          at: timestamp,
          kind: z.enum(['restore', 'root-changed', 'write']),
          reason: z.string().regex(/^[a-z0-9A-Z,-]{1,40}$/),
        })
        .optional(),
      checkpointWrittenAt: timestamp.optional(),
      // Optional: Servers before quiet continuation omit it.
      schedule: z
        .object({
          mode: z.enum(['quiet', 'regular']),
          reason: z.enum(REGULAR_REASONS).optional(),
          nextAt: timestamp.nullable(),
          eventLoop: z
            .object({
              utilizationLimit: z.number().min(0).max(1),
              p95LimitMs: z.number().positive(),
              lastPause: z
                .object({
                  measuredAt: timestamp,
                  utilization: z.number().min(0).max(1).nullable(),
                  p95Ms: z.number().positive().nullable(),
                })
                .nullable(),
            })
            .optional(),
          lastRun: z
            .object({
              startedAt: timestamp,
              durationMs: number,
              entries: number,
              stop: z.enum(RUN_STOPS),
              cause: z.enum(LOAD_REASONS).optional(),
            })
            .nullable(),
        })
        .optional(),
      complete: z
        .object({
          startedAt: timestamp,
          observedAt: timestamp,
          durationMs: number,
          entries: number,
          unreadable: number,
          approximate: z.boolean(),
          untrackedLinkedEntries: number.optional(),
          attribution: attributionSchema.optional(),
          categories: z.record(z.string().max(40), number),
          // Optional: breakdowns from servers before shared dependency files omit it.
          sharedBytes: number.optional(),
          regenerableBytes: number,
          protectedBytes: number,
          unknownBytes: number,
          unknown: z.array(z.object({ name: z.string().max(255), bytes: number })).max(10),
        })
        .nullable(),
      round: z.object({ startedAt: timestamp, entries: number }).nullable(),
    })
    .nullable()
    .optional(),
  databaseBytes: number.nullable(),
  nativeBuildkit: nativeRetirementSchema.nullable(),
  activeBuildkitBytes: number.nullable(),
});
export type StorageReclamation = z.infer<typeof storageReclamationSchema>;
const projectEgressDiagnosticSchema = z
  .object({ available: z.boolean(), reason: z.enum(projectEgressHealthReasons) })
  .strict();
export const runtimeDiagnosticSnapshotSchema = z.object({
  dependencyCapacity: z
    .object({
      initialized: z.boolean(),
      count: z.number().int().nonnegative(),
      reservedBytes: z.number().int().nonnegative().optional(),
      reservedInodes: z.number().int().nonnegative().optional(),
      oldestAt: timestamp.optional(),
      problem: z.string().max(200).optional(),
      leases: z
        .array(
          z
            .object({
              id: z.uuid(),
              kind: z.enum(['dependency-copy', 'dependency-prepare', 'dependency-private']),
              state: z.enum(['reserved', 'started', 'uncertain', 'settled']),
              bytes: z.number().int().nonnegative(),
              inodes: z.number().int().nonnegative(),
              createdAt: timestamp,
            })
            .strict(),
        )
        .max(20),
    })
    .strict()
    .optional(),
  storageReclamation: storageReclamationSchema.optional(),
  builderAdmission: builderAdmissionSchema.optional(),
  /** The selected project's last failed devcontainer build, until one succeeds. */
  projectBuildFailure: z
    .object({ recordedAt: timestamp, tail: z.string().max(16_000) })
    .strict()
    .optional(),
  /** Earlier build attempts whose end is not yet confirmed; each holds only its own estimate. */
  buildStorageReservations: z.array(buildStorageReservationSchema).max(20).optional(),
  /** The build holding this Server's single build slot, and how many wait behind it. */
  buildQueue: z
    .object({
      holder: z
        .object({ build: z.string().max(200), since: timestamp })
        .strict()
        .optional(),
      waiting: z.number().int().min(0),
    })
    .strict()
    .optional(),
  buildStorageEvidence: buildStorageEvidenceSchema.optional(),
  builderMigration: builderMigrationSchema.optional(),
  /** Network protection host service readiness: a fixed reason code, never host detail. */
  projectEgress: projectEgressDiagnosticSchema.optional(),
  observedAt: timestamp,
  window: z.object({ since: timestamp, until: timestamp }),
  resources: z.object({
    scope: z.literal('server_process_and_visible_host'),
    uptimeSeconds: number,
    rssBytes: number,
    heapUsedBytes: number,
    heapLimitBytes: number,
    externalBytes: number,
    arrayBuffersBytes: number,
    constrainedMemoryBytes: number.nullable(),
    totalMemoryBytes: number,
    freeMemoryBytes: number,
    availableCpus: number,
    loadAverage: z.array(number).length(3),
    disk: z.object({ totalBytes: number, availableBytes: number, freeInodes: number }).nullable(),
    cgroup: z.object({
      currentBytes: number.nullable(),
      peakBytes: number.nullable(),
      limitBytes: number.nullable(),
      oom: number.nullable(),
      oomKill: number.nullable(),
      high: number.nullable(),
      max: number.nullable(),
      cpuThrottledPeriods: number.nullable(),
      cpuQuotaCores: number.nullable(),
    }),
  }),
  docker: z.object({
    state: sourceState,
    version: z.string().max(80).nullable(),
    containers: z.array(containerSchema).max(12),
    truncated: z.boolean(),
    events: z.object({
      state: sourceState,
      truncated: z.boolean(),
      records: z.array(runtimeEvidenceSchema).max(256),
    }),
  }),
  host: z.object({
    state: sourceState,
    stale: z.boolean(),
    // Why no snapshot was used: the Server-visible directory (normally a read-only
    // host bind) is absent, the exporter has not written into it, or the file is invalid.
    reason: z
      .enum(['not_configured', 'directory_missing', 'snapshot_missing', 'invalid'])
      .nullable(),
    snapshot: hostDiagnosticSnapshotSchema.nullable(),
  }),
  limitations: z.array(z.string().max(300)).max(12),
});
export type RuntimeDiagnosticSnapshot = z.infer<typeof runtimeDiagnosticSnapshotSchema>;
type Evidence = z.infer<typeof runtimeEvidenceSchema>;
export type DockerRead = (path: string) => Promise<{ bytes: Buffer; truncated: boolean }>;
const MAX_BYTES = 512 * 1024;
const MAX_WINDOW_MS = 24 * 60 * 60_000;

export function resolveRuntimeWindow(window: RuntimeWindow = {}, now = Date.now()) {
  const until = window.until === undefined ? now : Date.parse(window.until);
  const since = window.since === undefined ? until - 60 * 60_000 : Date.parse(window.since);
  if (
    !Number.isFinite(since) ||
    !Number.isFinite(until) ||
    since >= until ||
    until > now + 60_000 ||
    until - since > MAX_WINDOW_MS
  )
    throw new Error('Diagnostic window must be ordered, at most 24 hours, and not in the future');
  return { since: new Date(since).toISOString(), until: new Date(until).toISOString() };
}

/** A failed diagnostic read: the daemon's status, or `too_large` past the byte cap. */
export class DockerDiagnosticReadError extends Error {
  constructor(readonly reason: number | 'too_large') {
    super(
      reason === 'too_large'
        ? 'Docker diagnostic response exceeded limit'
        : 'Docker diagnostic read failed',
    );
    this.name = 'DockerDiagnosticReadError';
  }
}

/** A fixed GET-only transport. Stop retaining bytes before parsing untrusted daemon output. */
export function createDiagnosticDockerRead(baseUrl: string, deadline?: AbortSignal): DockerRead {
  const base = baseUrl.replace(/\/$/u, '');
  return async (path) => {
    const signal =
      deadline === undefined
        ? AbortSignal.timeout(5_000)
        : AbortSignal.any([deadline, AbortSignal.timeout(5_000)]);
    if (base.startsWith('unix:')) {
      const parsed = parseUnixBaseUrl(base);
      return new Promise((resolve, reject) => {
        const req = httpRequest(
          {
            socketPath: parsed.socketPath,
            path: `${parsed.apiPrefix}${path}`,
            method: 'GET',
            signal,
          },
          (res) => {
            const chunks: Buffer[] = [];
            let size = 0;
            if ((res.statusCode ?? 500) >= 400) {
              res.resume();
              reject(new DockerDiagnosticReadError(res.statusCode ?? 500));
              return;
            }
            res.on('data', (chunk: Buffer) => {
              if (size + chunk.length > MAX_BYTES) {
                req.destroy(new DockerDiagnosticReadError('too_large'));
                return;
              }
              size += chunk.length;
              chunks.push(chunk);
            });
            res.on('end', () => resolve({ bytes: Buffer.concat(chunks), truncated: false }));
            res.on('error', reject);
          },
        );
        req.on('error', reject);
        req.end();
      });
    }
    const response = await fetch(`${base}${path}`, { method: 'GET', signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new DockerDiagnosticReadError(response.status);
    }
    if (response.body === null) throw new Error('Docker diagnostic response had no body');
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        const chunk: unknown = part.value;
        if (!(chunk instanceof Uint8Array)) throw new Error('Invalid Docker response chunk');
        size += chunk.length;
        if (size > MAX_BYTES) throw new DockerDiagnosticReadError('too_large');
        chunks.push(Buffer.from(chunk));
      }
      return { bytes: Buffer.concat(chunks), truncated: false };
    } finally {
      await reader.cancel();
    }
  };
}

function numeric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}
function signedNumeric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function time(value: unknown): string | null {
  const parsed = timestamp.safeParse(value);
  return parsed.success && !parsed.data.startsWith('0001-') ? parsed.data : null;
}
function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Only allowlisted classifications escape; raw log text and arbitrary JSON fields never do. */
export function classifyRuntimeLog(message: string): Evidence['code'] | undefined {
  let severe = false;
  if (message.trimStart().startsWith('{')) {
    try {
      const record = JSON.parse(message) as Record<string, unknown>;
      const level = record.level ?? record.severity;
      severe =
        typeof level === 'number'
          ? level >= 40
          : typeof level === 'string' &&
            /^(?:warn(?:ing)?|error|fatal|panic|critical|[4-6]0)$/iu.test(level);
      const body = record.msg ?? record.message;
      message = typeof body === 'string' ? body : '';
    } catch {
      // Truncated JSON still has the plain text fallback.
    }
  }
  if (/out of memory|oom-kill|killed process|memory cgroup out of memory/iu.test(message))
    return 'oom_kill';
  if (/memory pressure|memory allocation failed/iu.test(message)) return 'memory_pressure';
  if (/segfault|general protection fault|kernel panic/iu.test(message)) return 'kernel_fault';
  if (/no space left on device|\bENOSPC\b/iu.test(message)) return 'disk_pressure';
  if (
    /too many open files|\bEMFILE\b|resource temporarily unavailable|pids limit|failed to create new OS thread.*errno=11|fatal error: newosproc/iu.test(
      message,
    )
  )
    return 'resource_limit';
  if (
    /daemon has completed initialization|starting docker application container engine/iu.test(
      message,
    )
  )
    return 'runtime_started';
  if (
    /daemon shutdown complete|processing signal.*(?:terminated|SIGTERM)|stopping docker application container engine/iu.test(
      message,
    )
  )
    return 'runtime_stopped';
  if (
    /WaitPID.*EOF|containerManager.*EOF|sandbox.*(?:disconnect|connection.*closed)/iu.test(message)
  )
    return 'runtime_disconnect';
  if (/runner.*reconcil.*(?:fail|error)|(?:fail|error).*runner.*reconcil/iu.test(message))
    return 'runner_reconcile_failed';
  if (/(?:runsc|sandbox runtime|containerd).*(?:panic|fatal|crash|failed)/iu.test(message))
    return 'runtime_failure';
  if (/(?:image|sandbox|server).*update.*(?:completed|succeeded)/iu.test(message))
    return 'update_completed';
  if (/(?:image|sandbox|server).*update.*(?:failed|error)/iu.test(message)) return 'update_failed';
  if (/(?:image|sandbox|server).*update.*(?:started|starting)/iu.test(message))
    return 'update_started';
  if (severe || /\b(?:error|failed|fatal|panic)\b/iu.test(message)) return 'runtime_error';
  return undefined;
}

function logRecords(
  bytes: Buffer,
  id: string,
  source: Evidence['source'],
  window: { since: string; until: string },
) {
  // Docker uses 8-byte multiplex headers unless the container has a TTY.
  let text = '';
  let offset = 0;
  if (
    bytes.length >= 8 &&
    bytes[0] !== undefined &&
    bytes[0] <= 2 &&
    bytes.subarray(1, 4).every((byte) => byte === 0)
  ) {
    while (offset + 8 <= bytes.length) {
      const length = bytes.readUInt32BE(offset + 4);
      if (offset + 8 + length > bytes.length) break;
      text += bytes.subarray(offset + 8, offset + 8 + length).toString('utf8');
      offset += 8 + length;
    }
  } else text = bytes.toString('utf8');
  const lines = text.split('\n');
  const records: Evidence[] = [];
  for (const line of lines) {
    const match = /^(\S+)\s+(.*)$/u.exec(line);
    if (!match) continue;
    const at = time(match[1]);
    const code = classifyRuntimeLog(match[2] ?? '');
    if (
      at === null ||
      code === undefined ||
      Date.parse(at) < Date.parse(window.since) ||
      Date.parse(at) > Date.parse(window.until)
    )
      continue;
    records.push({ at, source, code, containerId: id });
  }
  return {
    records: records.slice(-100),
    truncated: lines.length >= 201 || records.length > 100 || (offset > 0 && offset < bytes.length),
  };
}

async function readSmallFile(path: string, limit = MAX_BYTES) {
  const file = await open(path, 'r');
  try {
    if (!(await file.stat()).isFile()) throw new Error('Diagnostic source is not a regular file');
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > limit) throw new Error('Diagnostic file exceeded limit');
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await file.close();
  }
}

async function readResources(dataRoot: string) {
  let cgroupRoot: string | undefined;
  try {
    const group = /^0::(\/[^\n]*)$/mu.exec(await readSmallFile('/proc/self/cgroup', 4096))?.[1];
    if (group !== undefined && !group.split('/').includes('..'))
      cgroupRoot = `/sys/fs/cgroup${group === '/' ? '' : group}`;
  } catch {
    /* Cgroup v1 and hidden process metadata remain unavailable. */
  }

  const readCounter = async (path: string) => {
    try {
      if (cgroupRoot === undefined) return null;
      const value = (await readSmallFile(`${cgroupRoot}/${path}`, 4096)).trim();
      return /^\d+$/u.test(value) ? numeric(Number(value)) : null;
    } catch {
      return null;
    }
  };
  const readCounters = async (path: string): Promise<Record<string, number | null>> => {
    try {
      if (cgroupRoot === undefined) return {};
      return Object.fromEntries<number | null>(
        (await readSmallFile(`${cgroupRoot}/${path}`, 4096))
          .trim()
          .split('\n')
          .map((line): [string, number | null] => {
            const [key, value] = line.split(/\s+/u);
            return [key ?? '', numeric(Number(value))];
          }),
      );
    } catch {
      return {};
    }
  };
  let cpuQuotaCores = null;
  if (cgroupRoot !== undefined) {
    try {
      const [quota, period] = (await readSmallFile(`${cgroupRoot}/cpu.max`, 4096))
        .trim()
        .split(/\s+/u);
      if (quota !== 'max' && Number(period) > 0)
        cpuQuotaCores = numeric(Number(quota) / Number(period));
    } catch {
      /* No visible CPU quota. */
    }
  }
  const [currentBytes, peakBytes, limitBytes, events, cpu] = await Promise.all([
    readCounter('memory.current'),
    readCounter('memory.peak'),
    readCounter('memory.max'),
    readCounters('memory.events'),
    readCounters('cpu.stat'),
  ]);
  let disk = null;
  try {
    const stats = await statfs(dataRoot);
    disk = {
      totalBytes: stats.blocks * stats.bsize,
      availableBytes: stats.bavail * stats.bsize,
      freeInodes: stats.ffree,
    };
  } catch {
    /* Unsupported filesystems remain explicit. */
  }
  const memory = process.memoryUsage();
  return {
    scope: 'server_process_and_visible_host' as const,
    uptimeSeconds: process.uptime(),
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    heapLimitBytes: getHeapStatistics().heap_size_limit,
    externalBytes: memory.external,
    arrayBuffersBytes: memory.arrayBuffers,
    constrainedMemoryBytes: process.constrainedMemory() || null,
    totalMemoryBytes: totalmem(),
    freeMemoryBytes: freemem(),
    availableCpus: availableParallelism(),
    loadAverage: loadavg(),
    disk,
    cgroup: {
      currentBytes,
      peakBytes,
      limitBytes,
      oom: events.oom ?? null,
      oomKill: events.oom_kill ?? null,
      high: events.high ?? null,
      max: events.max ?? null,
      cpuThrottledPeriods: cpu.nr_throttled ?? null,
      cpuQuotaCores,
    },
  };
}

export function createRuntimeDiagnostics(deps: {
  dockerBaseUrl?: string | undefined;
  readDocker?: DockerRead;
  serverContainerId?: string | undefined;
  dataRoot?: string | undefined;
  hostSnapshotPath?: string | undefined;
  builderMigrationPath?: string | undefined;
  /** Where the host provisions build admission; reported even when no migration status exists. */
  builderAdmissionDirectory?: string | undefined;
  /** The host storage report build admission reads; gaps are reported, never fatal. */
  buildStorageReportPath?: string | undefined;
  /** Attempts still reserving build storage, as the Server's build storage tracks them. */
  buildStorageReservations?: (() => UnresolvedBuildAttempt[]) | undefined;
  dependencyCapacity?:
    (() => ReturnType<DependencyCapacity['diagnostics']> | undefined) | undefined;
  buildQueue?:
    | (() => {
        holder?: { label: string; projectId?: string; since: number };
        waiting: number;
      })
    | undefined;
  storageReclamation?: (() => Promise<StorageReclamation>) | undefined;
  /** The output tail of a project's last failed devcontainer build. */
  projectBuildFailure?:
    ((projectId: string) => { recordedAt: string; tail: string } | undefined) | undefined;
  readHostSnapshot?: (() => Promise<string>) | undefined;
  /** The same cached readiness the network protection setting shows. */
  projectEgress?: (() => Promise<ProjectEgressHealth>) | undefined;
  now?: () => number;
}) {
  return async (request: {
    window?: RuntimeWindow | undefined;
    projectId?: string | undefined;
    containerName?: string | undefined;
  }): Promise<RuntimeDiagnosticSnapshot> => {
    const readDocker =
      deps.readDocker ??
      (deps.dockerBaseUrl
        ? createDiagnosticDockerRead(deps.dockerBaseUrl, AbortSignal.timeout(30_000))
        : undefined);
    const now = deps.now?.() ?? Date.now();
    const window = resolveRuntimeWindow(request.window, now);
    const resources = await readResources(deps.dataRoot ?? process.cwd());
    const host: RuntimeDiagnosticSnapshot['host'] = {
      state: 'unavailable',
      stale: false,
      reason: 'not_configured',
      snapshot: null,
    };
    if (deps.readHostSnapshot || deps.hostSnapshotPath) {
      host.reason = null;
      try {
        const snapshot = hostDiagnosticSnapshotSchema.parse(
          JSON.parse(await (deps.readHostSnapshot?.() ?? readSmallFile(deps.hostSnapshotPath!))),
        );
        const age = now - Date.parse(snapshot.observedAt);
        host.stale = age > 5 * 60_000 || age < -60_000;
        snapshot.records = snapshot.records.filter(
          (record) =>
            Date.parse(record.at) >= Date.parse(window.since) &&
            Date.parse(record.at) <= Date.parse(window.until),
        );
        host.snapshot = snapshot;
        host.state = 'available';
      } catch (error) {
        if (object(error).code === 'ENOENT') {
          host.state = 'unavailable';
          host.reason = 'snapshot_missing';
          if (deps.hostSnapshotPath) {
            try {
              await stat(dirname(deps.hostSnapshotPath));
            } catch (directoryError) {
              if (object(directoryError).code === 'ENOENT') host.reason = 'directory_missing';
            }
          }
        } else {
          host.state = 'failed';
          host.reason = 'invalid';
        }
      }
    }
    const docker: RuntimeDiagnosticSnapshot['docker'] = {
      state: 'unavailable',
      version: null,
      containers: [],
      truncated: false,
      events: { state: 'unavailable', truncated: false, records: [] },
    };
    if (readDocker) {
      const json = async (path: string) =>
        JSON.parse((await readDocker(path)).bytes.toString('utf8')) as unknown;
      docker.state = 'available';
      let labels: Record<string, unknown> = {};
      let ownId: string | undefined;
      let controlNetworkId: string | undefined;
      try {
        const version = object(await json('/version'));
        const parsed = z
          .string()
          .regex(/^[a-zA-Z0-9.+_-]{1,80}$/u)
          .safeParse(version.Version);
        docker.version = parsed.success ? parsed.data : null;
      } catch {
        docker.state = 'failed';
      }
      if (deps.serverContainerId && containerId.safeParse(deps.serverContainerId).success) {
        try {
          const self = object(
            await json(`/containers/${encodeURIComponent(deps.serverContainerId)}/json`),
          );
          labels = object(object(self.Config).Labels);
          if (containerId.safeParse(self.Id).success) ownId = String(self.Id);
          const controlNetwork = object(
            object(object(self.NetworkSettings).Networks)['verity-net'],
          );
          if (containerId.safeParse(controlNetwork.NetworkID).success)
            controlNetworkId = String(controlNetwork.NetworkID);
        } catch {
          docker.state = 'failed';
        }
      }
      const selected: Array<{ id: string; role: z.infer<typeof containerSchema>['role'] }> = [];
      // The Server's own deployment labels anchor infrastructure scope; never list an unrelated fleet.
      const deployment =
        typeof labels['verity.managed-deployment-id'] === 'string'
          ? labels['verity.managed-deployment-id']
          : undefined;
      let compose =
        typeof labels['com.docker.compose.project'] === 'string'
          ? labels['com.docker.compose.project']
          : undefined;
      // Managed Servers are created outside Compose. Verify the attached control
      // network's identity before using its owning Compose project as another scope.
      if (deployment && !compose && controlNetworkId) {
        try {
          const network = object(await json(`/networks/${controlNetworkId}`));
          const networkLabels = object(network.Labels);
          if (
            network.Id === controlNetworkId &&
            network.Name === 'verity-net' &&
            networkLabels['com.docker.compose.network'] === 'default' &&
            typeof networkLabels['com.docker.compose.project'] === 'string'
          )
            compose = networkLabels['com.docker.compose.project'];
        } catch {
          docker.state = 'failed';
        }
      }
      const scopes = [
        ...(deployment ? [`verity.managed-deployment-id=${deployment}`] : []),
        ...(compose ? [`com.docker.compose.project=${compose}`] : []),
      ];
      const roleFor = (raw: unknown): z.infer<typeof containerSchema>['role'] | undefined => {
        const roles: Record<string, z.infer<typeof containerSchema>['role']> = {
          server: 'server',
          verity: 'server',
          'verity-control-runner': 'runner',
          'verity-updater': 'updater',
          'verity-agent-gateway': 'gateway',
          'verity-managed-gateway': 'gateway',
          'managed-gateway': 'gateway',
          'verity-matrix-connector': 'connector',
          'verity-preview-connector': 'connector',
          'control-plane-runner': 'runner',
          'runner-supervisor': 'runner',
          updater: 'updater',
          'agent-gateway': 'gateway',
          postgres: 'database',
          'matrix-connector': 'connector',
          'preview-connector': 'connector',
        };
        return typeof raw === 'string' ? roles[raw] : undefined;
      };
      if (scopes.length > 0) {
        for (const scope of scopes) {
          try {
            const filters = { label: [scope] };
            const list = z
              .array(z.unknown())
              .parse(
                await json(
                  `/containers/json?all=true&filters=${encodeURIComponent(JSON.stringify(filters))}`,
                ),
              );
            for (const value of list) {
              const item = object(value);
              const ownLabels = object(item.Labels);
              const separator = scope.indexOf('=');
              if (ownLabels[scope.slice(0, separator)] !== scope.slice(separator + 1)) continue;
              const role = roleFor(
                ownLabels['verity.managed-role'] ?? ownLabels['com.docker.compose.service'],
              );
              if (
                role &&
                containerId.safeParse(item.Id).success &&
                !selected.some((entry) => entry.id === item.Id)
              )
                selected.push({ id: String(item.Id), role });
            }
          } catch {
            docker.state = 'failed';
          }
        }
      } else if (ownId !== undefined) selected.push({ id: ownId, role: 'server' });
      if (request.containerName && request.projectId) {
        try {
          const project = object(
            await json(`/containers/${encodeURIComponent(request.containerName)}/json`),
          );
          if (
            object(object(project.Config).Labels)['verity.project-id'] === request.projectId &&
            containerId.safeParse(project.Id).success
          )
            selected.unshift({ id: String(project.Id), role: 'project' });
        } catch {
          docker.state = 'failed';
        }
      }
      docker.truncated = selected.length > 12;
      for (const selectedContainer of selected.slice(0, 12)) {
        try {
          const value = object(await json(`/containers/${selectedContainer.id}/json`));
          const state = object(value.State);
          const config = object(value.HostConfig);
          if (value.Id !== selectedContainer.id) throw new Error('Container identity changed');
          if (
            selectedContainer.role === 'project' &&
            object(object(value.Config).Labels)['verity.project-id'] !== request.projectId
          )
            throw new Error('Project container identity changed');
          const stats: z.infer<typeof containerSchema>['stats'] = {
            state: 'unavailable',
            observedAt: null,
            memoryUsageBytes: null,
            memoryPeakBytes: null,
            memoryLimitBytes: null,
            memoryFailures: null,
            pids: null,
            pidsPressure: 'unknown',
          };
          if (state.Running === true) {
            try {
              const sample = object(
                await json(`/containers/${selectedContainer.id}/stats?stream=false&one-shot=true`),
              );
              const memory = object(sample.memory_stats);
              stats.state = 'available';
              stats.observedAt = time(sample.read);
              stats.memoryUsageBytes = numeric(memory.usage);
              stats.memoryPeakBytes = numeric(memory.max_usage);
              stats.memoryLimitBytes = numeric(memory.limit);
              stats.memoryFailures = numeric(memory.failcnt);
              stats.pids = numeric(object(sample.pids_stats).current);
              const pidsLimit = numeric(config.PidsLimit);
              if (stats.pids !== null && pidsLimit !== null && pidsLimit > 0)
                stats.pidsPressure =
                  stats.pids >= pidsLimit
                    ? 'at_limit'
                    : stats.pids >= pidsLimit * 0.8
                      ? 'near_limit'
                      : 'normal';
            } catch {
              stats.state = 'failed';
            }
          }
          const logs: z.infer<typeof containerSchema>['logs'] = {
            state: 'unavailable',
            truncated: false,
            records: [],
          };
          // Project output can contain transcripts. Technical infrastructure logs are classified only.
          if (selectedContainer.role !== 'project') {
            try {
              const query = new URLSearchParams({
                stdout: '1',
                stderr: '1',
                timestamps: '1',
                tail: '200',
                since: String(Date.parse(window.since) / 1000),
                until: String(Date.parse(window.until) / 1000),
              });
              const output = await readDocker(
                `/containers/${selectedContainer.id}/logs?${query.toString()}`,
              );
              const source =
                selectedContainer.role === 'updater'
                  ? 'updater'
                  : selectedContainer.role === 'runner'
                    ? 'runner'
                    : selectedContainer.role === 'server'
                      ? 'server'
                      : 'runtime';
              Object.assign(logs, logRecords(output.bytes, selectedContainer.id, source, window), {
                state: 'available',
              });
              logs.truncated ||= output.truncated;
            } catch {
              logs.state = 'failed';
            }
          }
          const runtime = z.enum(['runsc', 'runsc-project', 'runc']).safeParse(config.Runtime);
          const status = containerSchema.shape.state.safeParse(state.Status);
          const health = containerSchema.shape.health.safeParse(object(state.Health).Status);
          docker.containers.push({
            ...selectedContainer,
            state: status.success ? status.data : 'unknown',
            imageId: /^sha256:[a-f0-9]{64}$/u.test(String(value.Image))
              ? String(value.Image)
              : null,
            runtime: runtime.success ? runtime.data : config.Runtime ? 'other' : 'unknown',
            startedAt: time(state.StartedAt),
            finishedAt: time(state.FinishedAt),
            exitCode: Number.isInteger(state.ExitCode) ? Number(state.ExitCode) : null,
            oomKilled: typeof state.OOMKilled === 'boolean' ? state.OOMKilled : null,
            restartCount: numeric(value.RestartCount),
            memoryLimitBytes: numeric(config.Memory),
            memorySwapLimitBytes: signedNumeric(config.MemorySwap),
            nanoCpus: numeric(config.NanoCpus),
            pidsLimit: signedNumeric(config.PidsLimit),
            health: health.success ? health.data : state.Health === undefined ? 'none' : 'unknown',
            stats,
            logs,
          });
        } catch {
          docker.state = 'failed';
        }
      }
      const eventScopes = request.projectId ? [`verity.project-id=${request.projectId}`] : scopes;
      if (eventScopes.length > 0) {
        docker.events.state = 'available';
        for (const eventScope of eventScopes) {
          const eventLabels = [eventScope];
          try {
            const query = new URLSearchParams({
              since: String(Math.floor(Date.parse(window.since) / 1000)),
              until: String(Math.floor(Date.parse(window.until) / 1000)),
              filters: JSON.stringify({
                type: ['container'],
                label: eventLabels,
                event: [
                  'create',
                  'start',
                  'die',
                  'destroy',
                  'oom',
                  'kill',
                  'stop',
                  'restart',
                  'pause',
                  'unpause',
                  'health_status',
                ],
              }),
            });
            const output = await readDocker(`/events?${query.toString()}`);
            const lines = output.bytes.toString('utf8').trim().split('\n').filter(Boolean);
            const records: Evidence[] = [];
            for (const line of lines) {
              const event = object(JSON.parse(line));
              if (event.Type !== 'container') continue;
              const actor = object(event.Actor);
              const attributes = object(actor.Attributes);
              const [label, expected] = eventLabels[0]!.split('=');
              if (attributes[label!] !== expected) continue;
              if (
                !request.projectId &&
                !roleFor(
                  attributes['verity.managed-role'] ?? attributes['com.docker.compose.service'],
                )
              )
                continue;
              const rawCode =
                typeof event.Action === 'string' ? event.Action.split(':')[0] : event.status;
              const seconds = numeric(event.time);
              const id = containerId.safeParse(actor.ID ?? event.id);
              const code = runtimeEvidenceSchema.shape.code.safeParse(rawCode);
              if (seconds === null || !id.success || !code.success) continue;
              const at = new Date(seconds * 1000).toISOString();
              if (
                Date.parse(at) < Date.parse(window.since) ||
                Date.parse(at) > Date.parse(window.until)
              )
                continue;
              const exit =
                typeof attributes.exitCode === 'string' && /^-?\d+$/u.test(attributes.exitCode)
                  ? Number(attributes.exitCode)
                  : undefined;
              const signal =
                typeof attributes.signal === 'string' && /^\d+$/u.test(attributes.signal)
                  ? Number(attributes.signal)
                  : undefined;
              records.push({
                at,
                source: 'docker',
                code: code.data,
                containerId: id.data,
                ...(exit !== undefined ? { exitCode: exit } : {}),
                ...(signal !== undefined ? { signal } : {}),
              });
              if (records.length > 256) {
                records.shift();
                docker.events.truncated = true;
              }
            }
            const combined = [...docker.events.records, ...records]
              .filter(
                (record, index, all) =>
                  all.findIndex(
                    (other) =>
                      other.at === record.at &&
                      other.containerId === record.containerId &&
                      other.code === record.code,
                  ) === index,
              )
              .sort((a, b) => a.at.localeCompare(b.at));
            docker.events.truncated ||= output.truncated || combined.length > 256;
            docker.events.records = combined.slice(-256);
          } catch {
            docker.events.state = 'failed';
          }
        }
      }
    }
    let builderMigration: z.infer<typeof builderMigrationSchema> | undefined;
    if (deps.builderMigrationPath !== undefined) {
      try {
        const parsed = builderMigrationSchema.parse(
          JSON.parse(await readSmallFile(deps.builderMigrationPath)),
        );
        const age = now - Date.parse(parsed.observedAt);
        if (age >= -5000 && age <= 120_000) builderMigration = parsed;
      } catch {
        /* Missing or stale host evidence never implies convergence. */
      }
    }
    let builderAdmission: z.infer<typeof builderAdmissionSchema> | undefined;
    if (deps.builderAdmissionDirectory !== undefined) {
      try {
        const admission = readBuilderAdmissionState(deps.builderAdmissionDirectory);
        builderAdmission = { state: admission.state, message: builderAdmissionMessage(admission) };
      } catch {
        builderAdmission = {
          state: 'unreadable',
          message: 'Builder admission state could not be read; builds remain paused.',
        };
      }
    }
    let buildStorageEvidence: z.infer<typeof buildStorageEvidenceSchema> | undefined;
    if (deps.buildStorageReportPath !== undefined) {
      const { problems } = readHostStorageEvidence(
        deps.buildStorageReportPath,
        // Read after the Docker inspection, which can take seconds; the snapshot's
        // own `now` would make a report published meanwhile look future-dated.
        deps.now?.() ?? Date.now(),
      );
      buildStorageEvidence = {
        state: problems.length === 0 ? 'complete' : 'partial',
        problems: problems.slice(0, 10),
      };
    }
    const reservations = deps.buildStorageReservations?.();
    const queue = deps.buildQueue?.();
    const dependencyCapacity = deps.dependencyCapacity?.();
    const buildFailure =
      request.projectId === undefined ? undefined : deps.projectBuildFailure?.(request.projectId);
    let storageReclamation: StorageReclamation | undefined;
    try {
      storageReclamation = await deps.storageReclamation?.();
    } catch {
      /* Missing evidence is not zero usage. */
    }
    let projectEgress: ProjectEgressHealth | undefined;
    try {
      const health = await deps.projectEgress?.();
      // Copy only the public fields; a reason outside the vocabulary drops the
      // section instead of failing the whole snapshot.
      const parsed = projectEgressDiagnosticSchema.safeParse({
        available: health?.available,
        reason: health?.reason,
      });
      if (health !== undefined && parsed.success) projectEgress = parsed.data;
    } catch {
      /* An unanswered readiness probe is reported by its absence, not as unavailable. */
    }
    return runtimeDiagnosticSnapshotSchema.parse({
      ...(dependencyCapacity ? { dependencyCapacity } : {}),
      ...(storageReclamation ? { storageReclamation } : {}),
      ...(builderAdmission === undefined ? {} : { builderAdmission }),
      ...(buildFailure === undefined ? {} : { projectBuildFailure: buildFailure }),
      ...(reservations === undefined || reservations.length === 0
        ? {}
        : {
            buildStorageReservations: reservations.slice(0, 20).map((entry) => ({
              attempt: entry.attempt.slice(0, 80),
              operation: entry.operation,
              ...(entry.startedAt === undefined ? {} : { startedAt: entry.startedAt }),
              reservedBytes: entry.reservedBytes,
              reason: entry.reason.slice(0, 200),
            })),
          }),
      ...(queue === undefined || (queue.holder === undefined && queue.waiting === 0)
        ? {}
        : {
            buildQueue: {
              ...(queue.holder === undefined
                ? {}
                : {
                    holder: {
                      // A read scoped to one project must not name another
                      // project's repository; it learns only that the slot is taken.
                      build:
                        request.projectId === undefined ||
                        queue.holder.projectId === request.projectId
                          ? queue.holder.label.slice(0, 200)
                          : 'another project',
                      since: new Date(queue.holder.since).toISOString(),
                    },
                  }),
              waiting: queue.waiting,
            },
          }),
      ...(buildStorageEvidence === undefined ? {} : { buildStorageEvidence }),
      ...(builderMigration === undefined ? {} : { builderMigration }),
      ...(projectEgress === undefined ? {} : { projectEgress }),
      observedAt: new Date(now).toISOString(),
      window,
      resources,
      docker,
      host,
      limitations: [
        'Memory, load and disk are current samples of the Server and its visible filesystem; they do not establish a historical host peak.',
        'Cgroup counters describe the Server cgroup when visible; null means unavailable, not zero. CPU availability is not a CPU quota.',
        'Docker retains only a bounded recent event history and may lose it on daemon restart. Missing events do not prove no failure occurred.',
        'At most 12 containers, 256 Docker events and 200 log lines per infrastructure container are inspected; project transcripts are excluded.',
        'Host records depend on the installed journal exporter, journal retention and source coverage. Stale or unavailable evidence cannot exclude OOM or runtime failure.',
        'Host reason directory_missing means the Server lacks the snapshot mount; snapshot_missing means the host exporter has not written a snapshot.',
        'Classified log records are evidence, not a root-cause verdict. Exit code 137 alone does not establish an OOM kill.',
        'PID pressure is a current sample, not a historical peak. Under gVisor, Docker counts runtime host threads; near_limit (at least 80%) warns of resource-limit risk.',
      ],
    });
  };
}
