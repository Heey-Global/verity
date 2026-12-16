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
  sessions: SessionRecord[];
  paths: Iterable<string>;
  visited: Set<string>;
  signal: AbortSignal;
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
  for (const path of input.paths) {
    if (signal.aborted) return;
    if (dirname(path) !== join(root, '.verity-sessions') || live.has(path)) continue;
    const since = old[path];
    current[path] = typeof since === 'number' && Number.isFinite(since) && since > 0 ? since : now;
    const key = JSON.stringify([projectId, null, path]);
    if (now - current[path] < input.grace || visited.has(key)) continue;
    try {
      await input.reclaim(path);
    } catch (error) {
      input.blockers.push({ path, reason: error instanceof Error ? error.message : String(error) });
    }
    visited.add(key);
    if (signal.aborted) {
      input.blockers.push({ path, reason: 'Orphan scan interrupted' });
      return;
    }
  }
  return current;
}
