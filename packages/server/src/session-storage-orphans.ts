import { dirname, join } from 'node:path';
import type { SessionRecord } from '@verity/store';
import { legacySessionCodePath } from './project-code.js';

// Rebuild eligibility from live registrations on every pass. A checkpoint
// skips earlier attempts and never supplies a path or a grace-period date.
export async function scanOrphans(input: {
  root: string;
  projectId: string;
  now: number;
  grace: number;
  old: Record<string, number>;
  saveReset?: (remaining: Record<string, number>) => Promise<void>;
  sessions: SessionRecord[];
  paths: Iterable<string>;
  visited: Set<string>;
  signal: AbortSignal;
  snapshot?: () => undefined | (() => void);
  onRetry?: (path: string) => void;
  reclaim: (path: string) => Promise<void>;
  blockers: { path: string; reason: string }[];
}) {
  const { root, projectId, now, old, signal, visited } = input;
  const current: Record<string, number> = {};
  const live = new Set(
    input.sessions.flatMap((s) => {
      const code = legacySessionCodePath(s.worktree, s.sessionId);
      return code ? [s.worktree, code] : [s.worktree];
    }),
  );
  // Resume only from a path in the current Git inventory, wrapping around
  // so an overflow marker can change order but never exclude a candidate.
  const paths = [...input.paths];
  // Revoke stale grace before any cancellable reclamation. This write can
  // only remove old timestamps, never grant age to a new registration.
  if (input.saveReset) {
    const registered = new Set(paths);
    const entries = Object.entries(old);
    const remaining = entries.filter(([path]) => registered.has(path) && !live.has(path));
    if (entries.length !== remaining.length) await input.saveReset(Object.fromEntries(remaining));
  }
  const cursor = paths.findIndex((path) =>
    visited.has('resume:' + JSON.stringify([projectId, null, path])),
  );
  for (let offset = 1; offset <= paths.length; offset++) {
    const path = paths[(cursor + offset) % paths.length]!;
    if (signal.aborted) return;
    if (dirname(path) !== join(root, '.verity-sessions') || live.has(path)) continue;
    const since = old[path];
    current[path] = typeof since === 'number' && Number.isFinite(since) && since > 0 ? since : now;
    const key = JSON.stringify([projectId, null, path]);
    if (now - current[path] < input.grace || visited.has(key)) continue;
    const before = input.blockers.length;
    const rollback = input.snapshot?.();
    try {
      if (visited.has(JSON.stringify([projectId, null, path, 'retry']))) input.onRetry?.(path);
      await input.reclaim(path);
    } catch (error) {
      input.blockers.push({ path, reason: error instanceof Error ? error.message : String(error) });
    }
    if (signal.aborted && input.blockers.length > before) {
      const retry = JSON.stringify([projectId, null, path, 'retry']);
      if (!visited.has(retry)) {
        rollback?.();
        visited.add(retry);
        return;
      }
      visited.add(JSON.stringify([projectId, null, null, 'deferred']));
      input.blockers.push({ path, reason: 'Orphan deferred after repeated interruptions' });
    }
    visited.add(key);
    if (signal.aborted) return;
  }
  return current;
}

// A permanently held project must not keep all other sessions in the same
// cycle forever. Count only attempts that made no progress.
export function deferOrphans(
  visited: Set<string>,
  project: string,
  root: string,
  blockers: { path: string; reason: string }[],
) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const key = JSON.stringify([project, null, null, attempt]);
    if (visited.has(key)) continue;
    visited.add(key);
    if (attempt === 3) {
      visited.add(JSON.stringify([project, null]));
      blockers.push({
        path: root,
        reason: 'Orphan scan deferred to next cycle after three blocked attempts',
      });
    }
    return;
  }
}
