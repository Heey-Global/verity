import { z } from 'zod';
import { createHash } from 'node:crypto';
import { proofSummary } from './dependency-proof.js';
import type { ProjectRecord, SessionRecord } from '@verity/store';
import { readdir, lstat, opendir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { withoutRetentionDate } from './unproven-dependencies.js';
import type {
  SessionStorageCycle,
  SessionStorageReport,
  SessionStoragePassSummary,
} from './session-storage.js';

type Sample = { bytes: number; linked: number; links?: Map<string, number>; complete: boolean };
// Groups may overlap. These are associated worktree sizes, never deletion estimates.
export function blockerUsage(report: SessionStorageReport) {
  const reports = new Map<string, number>();
  const groups = new Map<string, Set<string>>();
  for (const blocker of [...(report.earlierBlockers ?? []), ...report.blockers]) {
    const reason = withoutRetentionDate(blocker.reason).slice(0, 500);
    reports.set(reason, (reports.get(reason) ?? 0) + 1);
    const paths = groups.get(reason) ?? new Set<string>();
    paths.add(sampleKey(report, blocker.path));
    groups.set(reason, paths);
  }
  return {
    truncated: report.earlierTruncated === true || groups.size > 100,
    groups: [...groups].slice(0, 100).map(([reason, paths]) => {
      const seen = new Set<string>();
      let measured = 0,
        sampledBytes = 0,
        linkedBytes = 0;
      for (const path of paths) {
        const sample = report.samples?.get(path);
        if (!sample) continue;
        if (sample.complete) measured++;
        // Coverage counts paths, but a parent measurement includes its children.
        let parent = dirname(path);
        while (parent !== dirname(parent) && !(paths.has(parent) && report.samples?.has(parent)))
          parent = dirname(parent);
        if (paths.has(parent) && report.samples?.has(parent) && parent !== path) continue;
        sampledBytes += sample.bytes;
        const links = (sample as Sample).links;
        if (!links) linkedBytes += sample.linked;
        else
          for (const [key, bytes] of links)
            if (!seen.has(key)) {
              seen.add(key);
              linkedBytes += bytes;
            }
      }
      return {
        reason,
        reports: reports.get(reason)!,
        count: paths.size,
        measured,
        unknown: paths.size - measured,
        sampledBytes,
        linkedBytes,
      };
    }),
  };
}
export async function sampleUsage(
  paths: string[],
  report: SessionStorageReport,
  linkedLimit = 100000,
  deadline = AbortSignal.timeout(3000),
) {
  const samples = new Map<string, Sample>();
  report.samples = samples;
  let omitted = 0;
  const linked = new Map<string, boolean>();
  const targets = new Set(
    [...(report.earlierBlockers ?? []), ...report.blockers].map((b) => sampleKey(report, b.path)),
  );
  let dependencies = 0,
    total = 0;
  let entries = 0;
  const active: Sample[] = [];
  const walk = async (path: string, inDependencies: boolean, sample: Sample): Promise<void> => {
    deadline.throwIfAborted();
    const stat = await lstat(path, { bigint: true });
    const bytes = Number(stat.blocks) * 512;
    if (!stat.isDirectory() && stat.nlink > 1n) {
      const key = String(stat.dev) + ':' + String(stat.ino);
      for (const target of active) {
        target.links ??= new Map();
        if (target.links.has(key)) continue;
        if (entries >= linkedLimit) {
          omitted++;
          report.usageComplete = false;
          break;
        }
        entries++;
        target.links.set(key, bytes);
        target.linked += bytes;
      }
      const counted = linked.get(key);
      if (counted !== undefined) {
        if (inDependencies && !counted) {
          dependencies += bytes;
          linked.set(key, true);
        }
        return;
      }
      if (linked.size >= linkedLimit) {
        omitted++;
        report.usageComplete = false;
        return;
      }
      linked.set(key, inDependencies);
    } else sample.bytes += bytes;
    total += bytes;

    if (inDependencies) dependencies += bytes;
    if (stat.isDirectory()) {
      const directory = await opendir(path);
      for await (const entry of directory) {
        const child = join(path, entry.name);
        const measure = targets.has(child);
        const startBytes = sample.bytes;
        const startOmitted = omitted;
        if (measure) active.push({ bytes: 0, linked: 0, complete: false });
        await walk(child, inDependencies || entry.name === 'node_modules', sample);
        if (measure)
          samples.set(child, {
            ...active.pop()!,
            bytes: sample.bytes - startBytes,
            complete: startOmitted === omitted,
          });
      }
    }
  };
  report.usageComplete = true;
  for (const path of new Set(paths)) {
    if (deadline.aborted) {
      report.usageComplete = false;
      break;
    }
    const before = omitted;
    const sample = { bytes: 0, linked: 0, complete: false };
    samples.set(path, sample);
    try {
      // Retired sessions keep their rows. Only an absent root is expected;
      // a disappearing descendant still makes the sample incomplete.
      const parent = await realpath(dirname(path)).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      });
      if (!parent) continue;
      if (parent !== dirname(path)) {
        report.usageComplete = false;
        continue;
      }
      const root = await lstat(path).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return undefined;
      });
      if (!root) continue;
      if (!root.isDirectory()) {
        report.usageComplete = false;
        continue;
      }
      active.length = 0;
      active.push(sample);
      await walk(path, false, sample);
      sample.complete = before === omitted;
    } catch {
      report.usageComplete = false;
    }
  }
  report.worktreeSampledBytes = total;
  report.dependencySampledBytes = dependencies;
}

export async function measure(
  root: (project: ProjectRecord) => string,
  report: SessionStorageReport,
  projects: ProjectRecord[],
  sessions: SessionRecord[],
) {
  const deadline = AbortSignal.timeout(3000);
  const owners = new Map(projects.filter((p) => p.kind !== 'control_plane').map((p) => [p.id, p]));
  const roots = new Map<string, string>();
  async function canonicalRoot(path: string) {
    const cached = roots.get(path);
    if (cached !== undefined) return cached;
    const base = await realpath(path).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path;
      throw error;
    });
    roots.set(path, base);
    return base;
  }
  const aliases = new Map<string, string>();
  const paths = new Set<string>();
  let complete = true;
  for (const session of sessions) {
    if (deadline.aborted) {
      complete = false;
      break;
    }
    const owner = session.projectId && owners.get(session.projectId);
    if (!owner || basename(dirname(resolve(session.worktree))) === '.verity-document-sessions')
      continue;
    try {
      // Only a project root may be an alias. Derive measurement paths
      // from its verified canonical location, never from a saved blocker.
      const base = await canonicalRoot(resolve(root(owner)));
      const managed = join(base, '.verity-sessions');
      const parent = dirname(session.worktree);
      if (
        basename(parent) !== '.verity-sessions' ||
        (await canonicalRoot(dirname(parent))) !== base
      ) {
        complete = false;
        continue;
      }
      const path = join(managed, basename(session.worktree));
      if (dirname(path) !== managed) {
        complete = false;
        continue;
      }
      paths.add(path);
      if (session.worktree !== path) aliases.set(session.worktree, path);
    } catch {
      complete = false;
    }
  }
  report.aliases = aliases;
  await sampleUsage([...paths], report, 100000, deadline);
  report.usageComplete &&= complete;
}

export function summarizePass(
  report: SessionStorageReport,
  durationMs: number,
): SessionStoragePassSummary {
  const counts = new Map<string, number>();
  for (const { reason } of report.blockers) {
    const text = withoutRetentionDate(reason);
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return {
    durationMs,
    completed: report.completed === true,
    dependenciesRemoved: report.dependenciesRemoved.length,
    worktreesRetired: report.worktreesRetired.length,
    blockers: report.blockers.length,
    sessions: { ...report.sessions },
    topBlockers: [...counts]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([reason, count]) => ({ reason, count })),
  };
}

/** Whether a `node_modules` holds nothing but package links, as
 *  `linkWorkspacePackages` creates them (scoped ones one level down). */
export async function linksOnly(modules: string): Promise<boolean> {
  for (const entry of await readdir(modules, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    if (!entry.isDirectory() || !entry.name.startsWith('@')) return false;
    for (const scoped of await readdir(join(modules, entry.name), { withFileTypes: true }))
      if (!scoped.isSymbolicLink()) return false;
  }
  return true;
}
/** The bounded projection of a pass that runtime diagnostics expose. */
export function sessionStorageDiagnostics(report: SessionStorageReport) {
  const inventoryProofs = proofSummary(report.inventoryProofs ?? []);
  inventoryProofs.truncated ||= report.proofsTruncated === true;
  return {
    observedAt: report.observedAt,
    ...(report.coverage ? { coverage: report.coverage } : {}),
    completed: report.completed === true,
    sessions: { ...report.sessions },
    ...(report.cycle ? { cycle: { ...report.cycle } } : {}),
    dependenciesRemoved: report.dependenciesRemoved.length,
    worktreesRetired: report.worktreesRetired.length,
    comparedDependencyBytes: report.comparedDependencyBytes,
    sharedDependencyBytes: report.sharedDependencyBytes,
    recoveryHolds: report.recoveryHolds,
    recoveryAssessment: report.recoveryAssessment,
    ...(report.unprovenRemovals ? { unprovenRemovals: { ...report.unprovenRemovals } } : {}),
    dependencyCopies: report.dependencyCopies,
    blockerUsage: blockerUsage(report),
    inventoryProofs,
    worktreeSampledBytes: report.worktreeSampledBytes,
    dependencySampledBytes: report.dependencySampledBytes,
    usageComplete: report.usageComplete,
    dryRun: report.dryRun,
    blockers: report.blockers
      .slice(0, 100)
      .map((b) => ({ path: b.path, reason: b.reason.slice(0, 500) })),
  };
}

function sampleKey(report: SessionStorageReport, path: string) {
  if (!report.aliases?.size) return path;
  let current = path;
  while (current !== dirname(current)) {
    const target = report.aliases.get(current);
    if (target) return target + path.slice(current.length);
    current = dirname(current);
  }
  return path;
}

const count = z.number().int().nonnegative();
export const coverageSchema = z.object({
  cycleId: z.string().datetime(),
  passEndedAt: z.string().datetime(),
  sessionCursor: z.string().max(64).nullable(),
  uniqueSessions: count,
  pendingSessions: count,
  retriedSessions: count,
  deferredProjects: count.optional(),
  interrupted: z.boolean(),
  oldestEligibleAt: z.string().datetime().nullable(),
});
export type Coverage = z.infer<typeof coverageSchema>;

export const reportScopes = new WeakMap<SessionStorageReport, { done: string[]; open: string[] }>();
export function observeCoverage(
  report: SessionStorageReport,
  projects: ProjectRecord[],
  sessions: SessionRecord[],
  visited: Set<string>,
) {
  const owners = new Set(projects.filter((p) => p.kind !== 'control_plane').map((p) => p.id));
  const keys = new Set(
    sessions
      .filter((s) => s.projectId !== null && owners.has(s.projectId))
      .map((s) => JSON.stringify([s.projectId, s.sessionId])),
  );
  report.sessions.total = keys.size;
  let oldest = Infinity;
  function finish(cycle: SessionStorageCycle | undefined, signal: AbortSignal, end: number) {
    let uniqueSessions = 0,
      pendingSessions = 0;
    const scope: { done: string[]; open: string[] } = { done: [], open: [] };
    if (keys.size <= 1024) reportScopes.set(report, scope);
    for (const key of keys) {
      const done = visited.has(key);
      if (keys.size <= 1024)
        (done ? scope.done : scope.open).push(
          createHash('sha256').update(key).digest('hex').slice(0, 16),
        );

      if (done || visited.has('retry:' + key)) uniqueSessions++;
      if (!done) pendingSessions++;
    }
    report.coverage = {
      cycleId: cycle?.startedAt ?? report.observedAt,
      passEndedAt: new Date(end).toISOString(),
      sessionCursor: finish.cursor
        ? createHash('sha256').update(finish.cursor).digest('hex')
        : null,
      uniqueSessions,
      pendingSessions,
      deferredProjects: [...owners].filter(
        (id) =>
          visited.has(JSON.stringify([id, null, null, 3])) ||
          visited.has(JSON.stringify([id, null, null, 'deferred'])),
      ).length,
      retriedSessions: (cycle?.retriedSessions ?? 0) + (report.retries ?? 0),
      interrupted: signal.aborted,
      oldestEligibleAt:
        [
          cycle?.oldestEligibleAt,
          ...(Number.isFinite(oldest) ? [new Date(oldest).toISOString()] : []),
        ]
          .filter((v): v is string => !!v)
          .sort()[0] ?? null,
    };
  }
  finish.cursor = '';
  // A passed age threshold alone never establishes eligibility. Only include
  // verified session removals or simulations for which activity was known.
  finish.eligible = (at: number) => {
    if (Number.isFinite(new Date(at).getTime())) oldest = Math.min(oldest, at);
  };
  return finish;
}

// An interrupted simulation leaves every candidate on disk for the retry.
export function dryRunSnapshot(report: SessionStorageReport) {
  if (!report.dryRun) return;
  const deps = report.dependenciesRemoved.length,
    trees = report.worktreesRetired.length,
    bytes = report.comparedDependencyBytes;
  return () => {
    report.dependenciesRemoved.length = deps;
    report.worktreesRetired.length = trees;
    report.comparedDependencyBytes = bytes;
  };
}

/** Ignored paths a build or install recreates from tracked sources. Anything
 *  else ignored (an `.env`, local notes, data) still keeps a worktree. */
export const REGENERABLE_DIRECTORIES: ReadonlySet<string> = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.turbo',
  '.next',
  '.nuxt',
  '.vite',
  '.cache',
  '.expo',
]);
export function regenerableOutput(path: string): boolean {
  if (path.endsWith('.tsbuildinfo')) return true;
  return path
    .split('/')
    .slice(0, -1)
    .some((part) => REGENERABLE_DIRECTORIES.has(part));
}
