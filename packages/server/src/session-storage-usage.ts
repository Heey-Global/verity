import type { ProjectRecord, SessionRecord } from '@verity/store';
import { readdir, lstat, opendir, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { SessionStorageReport, SessionStoragePassSummary } from './session-storage.js';

type Sample = { bytes: number; linked: number; complete: boolean };
// Groups may overlap. These are associated worktree sizes, never deletion estimates.
export function blockerUsage(report: SessionStorageReport) {
  const groups = new Map<string, Set<string>>();
  for (const blocker of [...(report.earlierBlockers ?? []), ...report.blockers]) {
    const reason = blocker.reason.slice(0, 500);
    const paths = groups.get(reason) ?? new Set<string>();
    paths.add(blocker.path);
    groups.set(reason, paths);
  }
  return {
    truncated: report.earlierTruncated === true || groups.size > 100,
    groups: [...groups].slice(0, 100).map(([reason, paths]) => {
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
        linkedBytes += sample.linked;
      }
      return {
        reason,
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
) {
  const deadline = AbortSignal.timeout(3000);
  const samples = new Map<string, Sample>();
  report.samples = samples;
  let omitted = 0;
  const linked = new Map<string, boolean>();
  const targets = new Set(
    [...(report.earlierBlockers ?? []), ...report.blockers].map((b) => b.path),
  );
  let dependencies = 0,
    total = 0;
  const walk = async (path: string, inDependencies: boolean, sample: Sample): Promise<void> => {
    deadline.throwIfAborted();
    const stat = await lstat(path, { bigint: true });
    const bytes = Number(stat.blocks) * 512;
    if (!stat.isDirectory() && stat.nlink > 1n) {
      // Count linked names separately, outside all potentially exclusive totals.
      sample.linked += bytes;
      const key = String(stat.dev) + ':' + String(stat.ino);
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
        const startLinked = sample.linked;
        await walk(child, inDependencies || entry.name === 'node_modules', sample);
        if (measure)
          samples.set(child, {
            bytes: sample.bytes - startBytes,
            linked: sample.linked - startLinked,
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
      const root = await lstat(path).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return undefined;
      });
      if (!root) continue;
      if ((await realpath(dirname(path))) !== dirname(path) || !root.isDirectory()) {
        report.usageComplete = false;
        continue;
      }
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
  const roots = new Map(
    projects
      .filter((p) => p.kind !== 'control_plane')
      .map((p) => [p.id, join(resolve(root(p)), '.verity-sessions')]),
  );
  await sampleUsage(
    sessions
      .filter((s) => s.projectId !== null && roots.get(s.projectId) === dirname(s.worktree))
      .map((s) => s.worktree),
    report,
  );
}

export function summarizePass(
  report: SessionStorageReport,
  durationMs: number,
): SessionStoragePassSummary {
  const counts = new Map<string, number>();
  for (const { reason } of report.blockers) counts.set(reason, (counts.get(reason) ?? 0) + 1);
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
