import { restoreRunnerQueue, saveRunnerQueue } from './runner-cache-checkpoint.js';
import { cacheHelperDiagnostic, cacheMaintenanceResponse } from './runner-cache-helper.js';
import { MaintenanceImageError } from './maintenance-image.js';
import { evidenceId, rememberRunnerSample, type RunnerObservation } from './storage-evidence.js';
import { z } from 'zod';

const DEFAULT_MAX_BYTES = 4 * 1024 ** 3;
const MAX_RUNTIMES = 1000;
const MAX_SESSIONS = 512;
const PASS_BUDGET_MS = 60_000;
const bytes = z.number().safe().nonnegative();

// Never copy exception messages or arbitrary peer strings into host diagnostics.
const maintenanceFailure = z.object({
  code: z.enum([
    'runtime-not-idle',
    'maintenance-helper-failed',
    'maintenance-helper-retention-blocked',
    'turn-ownership-unknown',
    'turn-inventory-unavailable',
    'broker-access-denied',
    'broker-unavailable',
    'broker-timeout',
    'broker-invalid-response',
    'broker-rejected',
    'unsupported',
    'supervisor-rejected',
    'invalid-response',
  ]),
  phase: z.enum(['create', 'start', 'wait', 'inspect', 'logs', 'response']).optional(),
  memoryBytes: bytes.optional(),
  pidsLimit: bytes.optional(),
  exitCode: z.number().safe().int().optional(),
  outputBytes: bytes.optional(),
  reason: cacheHelperDiagnostic.optional(),
  counts: z
    .object({
      missingState: bytes.max(1_000_000),
      invalidState: bytes.max(1_000_000),
      unsettledWithoutSession: bytes.max(1_000_000),
    })
    .optional(),
});
// The supervisor raises these from its own turn inventory before any broker
// request or maintenance helper starts. They track runtime state rather than a
// failing helper, so backing off would only hide a cleared refusal for an hour.
export const STATE_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'runtime-not-idle',
  'turn-ownership-unknown',
  'turn-inventory-unavailable',
]);
function isStateRefusal(error: unknown): boolean {
  const record = typeof error === 'object' && error !== null ? error : {};
  const parsed = maintenanceFailure.safeParse(
    'runnerCacheFailure' in record ? record.runnerCacheFailure : undefined,
  );
  return parsed.success && STATE_REFUSAL_CODES.has(parsed.data.code);
}
function primaryFailureReason(error: unknown): string {
  if (error instanceof MaintenanceImageError) return `[${error.code}]`;
  const record = typeof error === 'object' && error !== null ? error : {};
  const parsed = maintenanceFailure.safeParse(
    'runnerCacheFailure' in record ? record.runnerCacheFailure : undefined,
  );
  if (parsed.success) {
    const { code, counts, exitCode, outputBytes, reason, phase, memoryBytes, pidsLimit } =
      parsed.data;
    return `[${code}]${phase === undefined ? '' : ` phase=${phase}`}${memoryBytes === undefined ? '' : ` memoryBytes=${memoryBytes}`}${pidsLimit === undefined ? '' : ` pidsLimit=${pidsLimit}`}${reason === undefined ? '' : ` reason=${reason}`}${exitCode === undefined ? '' : ` exitCode=${exitCode}`}${outputBytes === undefined ? '' : ` outputBytes=${outputBytes}`}${counts === undefined ? '' : ` missingState=${counts.missingState}, invalidState=${counts.invalidState}, unsettledWithoutSession=${counts.unsettledWithoutSession}`}`;
  }
  const code = 'code' in record ? record.code : undefined;
  if (code === 'EACCES' || code === 'EPERM') return '[supervisor-access-denied]';
  if (code === 'ENOENT' || code === 'ECONNREFUSED') return '[supervisor-unavailable]';
  if (code === 'ETIMEDOUT') return '[supervisor-timeout]';
  if (error instanceof z.ZodError) return '[invalid-response]';
  return '[unclassified-failure]';
}
function failureReason(error: unknown): string {
  const cleanupFailed =
    typeof error === 'object' &&
    error !== null &&
    'runnerCacheCleanupFailed' in error &&
    error.runnerCacheCleanupFailed === true;
  return `${primaryFailureReason(error)}${cleanupFailed ? ' cleanupFailed=true' : ''}`;
}

const safeBlockers = new Set([
  'Runner cache maintenance inventory is incomplete',
  'Runner turn ownership is unknown; legacy package caches were retained',
  'Shared cache is busy',
  'session home ownership is unknown',
  'session home is in use',
  'package cache is in use',
  'package cache inventory limit',
  'invalid package cache root',
  'invalid package cache',
  'invalid package cache lease',
  'unsafe package cache entry',
  'unsafe package cache root',
  'unsafe session homes root',
  'unsafe session home',
  'invalid package cache owner result',
  'Retained non-cacache npm cache entries have unknown allocation',
  'Runner sessions have unsettled turns; their legacy package caches were retained',
]);
const withheld = '[unclassified-cache-blocker] Details withheld';
// A journal can supply scheduling hints, never arbitrary diagnostic text.
const restoredReasons = new Set([
  ...safeBlockers,
  withheld,
  ...maintenanceFailure.shape.code.options,
  'scan-pending',
  'session-limit',
  'retry-deferred',
  'usage-incomplete',
  'project-mutation-in-progress',
  'supervisor-access-denied',
  'supervisor-unavailable',
  'supervisor-timeout',
  'unclassified-failure',
  'image-unavailable',
  'image-preparation-failed',
  'image-preparation-timeout',
  'image-preparation-cancelled',
]);
function safeBlocker(blocker: string): string {
  return safeBlockers.has(blocker) ? blocker : withheld;
}

/** An unset environment value leaves the embedded default in force. */
export function runnerCacheTargetFromEnv(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  if (!/^[0-9]+$/u.test(value.trim()))
    throw new Error('VERITY_RUNNER_NPM_CACHE_MAX_BYTES must be a positive safe integer');
  const target = Number(value.trim());
  if (!Number.isSafeInteger(target) || target <= 0)
    throw new Error('VERITY_RUNNER_NPM_CACHE_MAX_BYTES must be a positive safe integer');
  return target;
}

interface RunnerRuntime {
  projectId: string;
  /** Only sessions whose ownership is known; the broker independently checks its live leases. */
  sessionIds: string[];
}

/** Maintenance stays inside the broker: Server paths alone cannot establish idle ownership. */
export class RunnerCacheStorage {
  onPass?: () => void;
  private flight: Promise<void> | undefined;
  scope: { done: string[]; open: string[] } | undefined;
  checkpointFailed = false;
  private resumeAt = 0;
  get resumeDelay() {
    return this.continuationTimer ? Math.max(1, this.resumeAt - Date.now()) : null;
  }
  private report: RunnerObservation | undefined;
  private readonly maxBytes: number;
  private restored = false;
  private nextProject: string | undefined;
  // Alternate a live broker continuation with the ordinary rotation. Never
  // restore this priority across processes: the supervisor needs fresh proof.
  private prioritize = true;
  private focus: string | undefined;
  private credits = 0;
  private readonly bursts = new Map<string, number>();
  private readonly livePending = new Set<string>();
  private readonly pendingProjects = new Set<string>();
  private continuationTimer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private readonly retries = new Map<string, { failures: number; after: number; wake?: boolean }>();
  private lap: { started: number; reached: string[] } | undefined;
  private readonly issues = new Map<string, { reason: string; since: number }>();
  private continueLap = false;
  private issue(project: string, reason: string, now: number) {
    if (!this.issues.has(project) && this.issues.size >= MAX_RUNTIMES)
      this.issues.delete(this.issues.keys().next().value!);
    if (this.issues.get(project)?.reason !== reason)
      this.issues.set(project, { reason, since: now });
  }

  constructor(
    private readonly deps: {
      checkpoint?: string;
      listRuntimes: () => Promise<RunnerRuntime[]>;
      request: (projectId: string, sessionIds: string[], maxBytes: number) => Promise<unknown>;
      maxBytes?: number | undefined;
      now?: () => number;
      onFailure?: (failure: { projectId: string; reason: string; retryAfter?: string }) => void;
    },
  ) {
    this.maxBytes = deps.maxBytes ?? DEFAULT_MAX_BYTES;
    if (!Number.isSafeInteger(this.maxBytes) || this.maxBytes <= 0)
      throw new Error('Runner cache target must be a positive safe integer');
  }

  get lastReport(): RunnerObservation | undefined {
    return this.report;
  }

  stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.continuationTimer);
    this.continuationTimer = undefined;
    return this.flight ?? Promise.resolve();
  }

  runOnce(): Promise<void> {
    return this.run(false);
  }

  private run(automatic: boolean): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.flight) return this.flight;
    clearTimeout(this.continuationTimer);
    this.continuationTimer = undefined;
    this.continueLap = false;
    this.flight = this.collect(automatic).finally(() => {
      this.flight = undefined;
      const now = (this.deps.now ?? Date.now)();
      const visited = this.report?.coverage?.visited ?? 0;
      let delay = (this.pendingProjects.size && visited) || this.continueLap ? 1000 : Infinity;
      for (const retry of this.retries.values())
        if (retry.wake && (retry.after > now || visited))
          delay = Math.min(delay, Math.max(1000, retry.after - now));
      if (!this.stopped && Number.isFinite(delay)) {
        this.resumeAt = Date.now() + delay;
        this.continuationTimer = setTimeout(() => {
          this.continuationTimer = undefined;
          void this.run(true).catch(() => undefined);
        }, delay);
        this.continuationTimer.unref();
      }
      this.onPass?.();
    });
    return this.flight;
  }

  private async collect(automatic: boolean): Promise<void> {
    const now = this.deps.now ?? Date.now;
    const startedAt = now();
    const deadline = startedAt + PASS_BUDGET_MS;
    const report: RunnerObservation = {
      observedAt: new Date(startedAt).toISOString(),
      sharedBytes: 0,
      legacyBytes: 0,
      removedBytes: 0,
      legacyCachesRemoved: 0,
      sharedCachesPruned: 0,
      usageComplete: true,
      blockers: [],
    };
    const coverage: NonNullable<RunnerObservation['coverage']> = {
      endedAt: report.observedAt,
      visited: 0,
      deferred: 0,
      pending: null,
      retried: 0,
      interrupted: false,
      cursor: null,
      samples: [],
      omitted: 0,
      retryAfter: [],
    };
    const previousScope = this.scope;
    this.scope = undefined;
    const remaining = new Set<string>(),
      done: string[] = [];
    const publish = () => {
      if (coverage.total !== undefined && coverage.total === remaining.size + done.length)
        this.scope = { done, open: [...remaining] };
      coverage.endedAt = new Date(now()).toISOString();
      coverage.cursor = this.nextProject ? evidenceId(this.nextProject) : null;
      for (const [project, retry] of [...this.retries].sort((a, b) => a[1].after - b[1].after)) {
        if (coverage.retryAfter.length >= 100) break;
        coverage.retryAfter.push({
          project: evidenceId(project),
          at: new Date(retry.after).toISOString(),
        });
      }
      // An unreached project may also have an older unresolved failure.
      const issues = [...this.issues];
      if (this.lap && this.scope)
        for (const key of remaining)
          issues.push([
            key,
            { reason: 'not-reached', since: Math.min(startedAt, this.lap.started) },
          ]);
      issues.sort((a, b) => a[1].since - b[1].since);
      coverage.outstanding = issues.slice(0, 100).map(([project, { reason, since }]) => ({
        project,
        reason,
        ageMs: Math.max(0, now() - since),
      }));
      coverage.outstandingOmitted = Math.max(0, issues.length - 100);
      this.report = { ...report, coverage };
    };
    const incomplete = (reason: string) => {
      report.usageComplete = false;
      report.sharedBytes = null;
      report.legacyBytes = null;
      if (report.blockers.length < 100) report.blockers.push(reason);
    };
    this.checkpointFailed = false;
    const checkpoint = this.deps.checkpoint;
    if (checkpoint && !this.restored) {
      try {
        const saved = await restoreRunnerQueue(checkpoint);
        this.nextProject = saved?.next;
        this.lap = saved?.lap;

        for (const { project, reason, since } of saved?.issues ?? []) {
          this.issue(
            project,
            restoredReasons.has(reason) ? reason : 'unclassified-failure',
            Math.min(startedAt, since),
          );
        }
        for (const id of saved?.pending ?? []) this.pendingProjects.add(id);
      } catch {
        this.checkpointFailed = true;
        incomplete('Runner cache checkpoint unavailable; caches retained.');
        try {
          await saveRunnerQueue(checkpoint, undefined, new Set());
          this.restored = true;
        } catch {
          incomplete('Cannot reset runner cache checkpoint.');
        }
        publish();
        return;
      }
      this.restored = true;
    }
    try {
      const runtimes = await this.deps.listRuntimes();
      coverage.total = coverage.pending = runtimes.length;
      if (runtimes.length > MAX_RUNTIMES) {
        incomplete(
          'Runner cache inventory exceeds the per-pass runtime limit; remaining caches retained.',
        );
      }
      {
        const seen = new Set<string>();
        const duplicates = new Set<string>();
        for (const { projectId } of runtimes) {
          if (seen.has(projectId)) duplicates.add(projectId);
          seen.add(projectId);
        }
        const ordered = runtimes
          .filter(
            ({ projectId }) =>
              !duplicates.has(projectId) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(projectId),
          )
          .sort((a, b) => a.projectId.localeCompare(b.projectId));
        if (ordered.length <= MAX_RUNTIMES)
          for (const r of ordered) remaining.add(evidenceId(r.projectId));
        if (ordered.length !== runtimes.length)
          incomplete('Runner cache inventory has ambiguous project ownership; caches retained.');
        const start =
          this.nextProject === undefined
            ? 0
            : Math.max(
                0,
                ordered.findIndex((r) => r.projectId.localeCompare(this.nextProject!) >= 0),
              );
        const rotated = [...ordered.slice(start), ...ordered.slice(0, start)];
        const present = new Set(ordered.map((runtime) => runtime.projectId));
        const bounded = ordered.length === runtimes.length && ordered.length <= MAX_RUNTIMES;
        const currentKeys = bounded ? remaining : new Set([...seen].map(evidenceId));
        for (const key of this.issues.keys()) if (!currentKeys.has(key)) this.issues.delete(key);
        const lap = bounded
          ? (this.lap ?? (automatic ? undefined : { started: startedAt, reached: [] }))
          : undefined;
        // A targeted retry after a finished lap does not reopen the whole inventory.
        for (const key of lap?.reached ?? (automatic ? previousScope?.done : undefined) ?? [])
          if (remaining.delete(key)) done.push(key);
        const initial = done.length;
        for (const projectId of this.pendingProjects)
          if (!present.has(projectId)) this.pendingProjects.delete(projectId);
        for (const projectId of this.retries.keys())
          if (!present.has(projectId)) this.retries.delete(projectId);
        for (const id of this.livePending) if (!present.has(id)) this.livePending.delete(id);
        // Lengthen consecutive continuation bursts after a rotation. At saturation
        // a single round-robin lap may exceed the broker lease. Ordinary work
        // still gets every other pass, even if a broker never finishes.
        for (const id of this.bursts.keys()) if (!this.livePending.has(id)) this.bursts.delete(id);
        const first =
          this.focus && this.credits > 0 && this.livePending.has(this.focus)
            ? this.focus
            : this.livePending.values().next().value;
        const priority = this.prioritize ? rotated.find((r) => r.projectId === first) : undefined;
        this.prioritize = !priority;
        this.nextProject = rotated[0]?.projectId;
        const queue = priority ? [priority, ...rotated.filter((r) => r !== priority)] : rotated;
        // Without a bounded lap, keep alternating live scans with ordinary rotation.
        // A targeted retry alone must never move that rotation past skipped projects.
        const rotateOverflow = !bounded && this.pendingProjects.size > 0;
        const work = queue.filter(({ projectId }) => {
          const retry = this.retries.get(projectId);
          return (
            rotateOverflow ||
            (!automatic && !initial) ||
            (lap && remaining.has(evidenceId(projectId))) ||
            this.pendingProjects.has(projectId) ||
            (retry?.wake && retry.after <= now())
          );
        });
        if (work.length < ordered.length)
          incomplete('Runner cache continuation covers only outstanding projects.');
        for (const runtime of work.slice(0, MAX_RUNTIMES)) {
          if (this.stopped || now() >= deadline) {
            coverage.interrupted = true;
            incomplete(
              'Runner cache collection deadline reached or stopped; remaining caches retained.',
            );
            break;
          }
          if (runtime === priority) {
            if (this.focus !== first || !this.credits) {
              this.focus = runtime.projectId;
              this.credits = this.bursts.get(runtime.projectId) ?? 1;
              this.bursts.set(runtime.projectId, Math.min(1024, this.credits * 2));
            }
            this.credits--;
          }
          if (
            (!automatic || lap || rotateOverflow) &&
            (runtime !== priority || runtime === rotated[0])
          )
            this.nextProject = rotated[(rotated.indexOf(runtime) + 1) % rotated.length]?.projectId;
          const key = evidenceId(runtime.projectId);
          // Coverage records a scheduling decision, independent of cleanup success.
          if (remaining.delete(key)) done.push(key);
          const sessionIds = [...new Set(runtime.sessionIds)];
          if (sessionIds.length > MAX_SESSIONS) {
            this.issue(key, 'session-limit', now());
            this.retries.delete(runtime.projectId);
            this.pendingProjects.delete(runtime.projectId);
            this.livePending.delete(runtime.projectId);
            incomplete(
              `Project ${runtime.projectId}: runner cache session limit exceeded; caches retained.`,
            );
            continue;
          }
          const retry = this.retries.get(runtime.projectId);
          if (retry && retry.after > now()) {
            if (!this.issues.has(key)) this.issue(key, 'retry-deferred', now());
            coverage.deferred = (coverage.deferred ?? 0) + 1;
            incomplete(
              `Project ${runtime.projectId}: runner cache maintenance retry deferred until ${new Date(retry.after).toISOString()}; caches retained where unverified.`,
            );
            continue;
          }
          try {
            coverage.visited++;
            if (retry || this.livePending.has(runtime.projectId)) coverage.retried++;
            const response = cacheMaintenanceResponse.parse(
              await this.deps.request(runtime.projectId, sessionIds, this.maxBytes),
            );
            const project = response.report;
            const sharedBytes =
              report.sharedBytes === null || project.sharedBytes === null
                ? null
                : report.sharedBytes + project.sharedBytes;
            const legacyBytes =
              report.legacyBytes === null || project.legacyBytes === null
                ? null
                : report.legacyBytes + project.legacyBytes;
            const removedBytes = report.removedBytes + project.removedBytes;
            const legacyCachesRemoved = report.legacyCachesRemoved + project.legacyCachesRemoved;
            if (
              ![sharedBytes, legacyBytes, removedBytes, legacyCachesRemoved].every(
                (value) => value === null || Number.isSafeInteger(value),
              )
            ) {
              // Never publish rounded totals as measured bytes.
              throw new Error('Runner cache accounting exceeds safe integer range');
            }
            this.retries.delete(runtime.projectId);
            if (response.maintenancePending) {
              this.pendingProjects.add(runtime.projectId);
              // Move each serviced project to the back of the live continuation queue.
              this.livePending.delete(runtime.projectId);
              this.livePending.add(runtime.projectId);
            } else {
              this.pendingProjects.delete(runtime.projectId);
              this.livePending.delete(runtime.projectId);
            }
            if (!response.maintenancePending) {
              coverage.pending--;
            }
            rememberRunnerSample(coverage, {
              project: evidenceId(runtime.projectId),
              sharedBytes: project.sharedBytes,
              legacyBytes: project.legacyBytes,
              observedAt: project.observedAt,
              ...(project.unownedHomeUsage === undefined
                ? {}
                : { unownedHomes: project.unownedHomeUsage }),
              complete:
                !response.maintenancePending &&
                project.usageComplete &&
                project.sharedBytes !== null &&
                project.legacyBytes !== null,
            });
            report.sharedBytes = sharedBytes;
            report.legacyBytes = legacyBytes;
            report.removedBytes = removedBytes;
            report.legacyCachesRemoved = legacyCachesRemoved;
            report.sharedCachesPruned += Number(project.sharedCachePruned);
            report.usageComplete &&=
              project.usageComplete && project.sharedBytes !== null && project.legacyBytes !== null;
            const counts = project.turnOwnershipCounts;
            const unknownTurn = counts && Object.values(counts).some((n) => n > 0);
            const reports = new Map<string, number>();
            const turnReason =
              'Runner turn ownership is unknown; legacy package caches were retained';
            const homeReason = 'session home ownership is unknown';
            for (const raw of project.blockers) {
              const reason = safeBlocker(raw);
              reports.set(reason, (reports.get(reason) ?? 0) + 1);
            }
            if (project.unownedSessionHomes && !reports.has(homeReason)) reports.set(homeReason, 0);
            if (unknownTurn && !reports.has(turnReason)) reports.set(turnReason, 0);
            const reason = response.maintenancePending
              ? 'scan-pending'
              : unknownTurn
                ? 'turn-ownership-unknown'
                : (reports.keys().next().value ??
                  (!project.usageComplete ||
                  project.sharedBytes === null ||
                  project.legacyBytes === null
                    ? 'usage-incomplete'
                    : undefined));
            if (reason) this.issue(key, reason, now());
            else this.issues.delete(key);
            for (const [blocker, total] of reports) {
              if (report.blockers.length >= 100) break;
              const detail =
                blocker === turnReason && unknownTurn
                  ? `[turn-ownership-unknown] missingState=${counts.missingState}, invalidState=${counts.invalidState}, unsettledWithoutSession=${counts.unsettledWithoutSession}`
                  : blocker === homeReason && project.unownedSessionHomes !== undefined
                    ? `${blocker} (${project.unownedSessionHomes} session homes retained)`
                    : blocker;
              const ownership =
                blocker === turnReason ||
                blocker === homeReason ||
                blocker.startsWith('Runner sessions have unsettled turns');
              const complete =
                project.usageComplete &&
                project.sharedBytes !== null &&
                project.legacyBytes !== null;
              const coverage = ownership
                ? ` reports=${total} blockedBytes=unknown projectSharedBytes=${project.sharedBytes ?? 'unknown'} projectLegacyBytes=${project.legacyBytes ?? 'unknown'} usageComplete=${complete}`
                : total > 1
                  ? ` reports=${total}`
                  : '';
              report.blockers.push(
                `Project ${runtime.projectId}: ${detail}${coverage}`.slice(0, 500),
              );
            }
          } catch (error) {
            this.livePending.delete(runtime.projectId);
            const conflict =
              error instanceof Error &&
              error.name === 'ProvisioningError' &&
              error.message === `project ${runtime.projectId} already has a mutation in progress`;
            const reason = conflict ? '[project-mutation-in-progress]' : failureReason(error);
            this.issue(key, reason.split(']')[0]!.slice(1), now());
            if (isStateRefusal(error)) this.retries.delete(runtime.projectId);
            else {
              const failures = Math.min((retry?.failures ?? 0) + 1, 10);
              const wake = conflict && failures === 1;
              this.retries.set(runtime.projectId, {
                wake,
                failures,
                after:
                  now() + (wake ? 15_000 : Math.min(5 * 60_000 * 2 ** (failures - 1), 60 * 60_000)),
              });
            }
            this.pendingProjects.delete(runtime.projectId);
            this.deps.onFailure?.({
              projectId: runtime.projectId,
              reason,
              ...(this.retries.has(runtime.projectId)
                ? { retryAfter: new Date(this.retries.get(runtime.projectId)!.after).toISOString() }
                : {}),
            });
            incomplete(
              `Project ${runtime.projectId}: ${reason} runner cache maintenance unavailable or invalid; caches retained where unverified.`,
            );
          }
        }
        this.lap = lap && remaining.size ? { started: lap.started, reached: done } : undefined;
        // A priority scan can finish just as the deadline expires, leaving the ordinary tail intact.
        this.continueLap = !!this.lap && (done.length > initial || coverage.visited > 0);
      }
    } catch {
      this.pendingProjects.clear();
      this.livePending.clear();
      this.restored = false;
      incomplete('Runner cache inventory is unavailable; caches retained.');
    }
    if (checkpoint && this.restored) {
      try {
        const lap = this.lap;
        const issues = [...this.issues].map(([project, issue]) => ({ project, ...issue }));
        await saveRunnerQueue(checkpoint, this.nextProject, this.pendingProjects, lap, issues);
        if (this.pendingProjects.size > MAX_RUNTIMES) {
          this.checkpointFailed = true;
          incomplete('Runner cache checkpoint pending list truncated; rotation preserved.');
        }
      } catch {
        this.checkpointFailed = true;
        incomplete('Cannot save runner cache checkpoint.');
      }
    }
    publish();
  }
}
