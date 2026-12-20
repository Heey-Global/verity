import { recoveryResults, type RecoveryResults } from './recovery-witness.js';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { InventoryObservation } from './dependency-proof.js';
import { z } from 'zod';
import { readBoundedJson } from './dependency-recovery.js';
import { atomicJson } from './preserved-dependencies.js';
import type { SessionStorageCycle, SessionStorageReport } from './session-storage.js';

const limit = 1024 * 1024;
const count = z.number().int().nonnegative();
type Mode = { dryRun?: boolean; proofs?: { mode: string } };
function modeKey(mode: Mode) {
  return JSON.stringify([mode.dryRun ?? false, mode.proofs?.mode ?? null]);
}
const snapshot = z.object({
  mode: z.string(),
  version: z.literal(1),
  recoveryAssessment: recoveryResults.optional(),
  proofsTruncated: z.boolean().optional(),
  proofs: z
    .array(
      z.object({
        path: z.string().optional(),
        identity: z.string().max(64),
        reason: z.string().max(80),
        usage: z.object({ allocated: count, linked: count, entries: count, complete: z.boolean() }),
      }),
    )
    .max(500)
    .optional(),
  project: z.string().optional(),
  cursors: z.array(z.tuple([z.string(), z.string()])).optional(),
  visited: z.array(z.string()),
  blockers: z
    .array(z.object({ path: z.string(), reason: z.string() }))
    .max(500)
    .optional(),
  truncated: z.boolean().optional(),
  cycle: z
    .object({
      startedAt: z.string().datetime(),
      passes: count,
      sessionsVisited: count,
      retriedSessions: count.optional(),
      oldestEligibleAt: z.iso.datetime().optional(),
      dependenciesRemoved: count,
      worktreesRetired: count,
      dependencyBytesRemoved: count,
    })
    .optional(),
});

// Only scheduling hints live here. Never use a saved entry to authorize a
// mutation or as evidence of inactivity. A missing checkpoint replays work.
export async function restoreSweep(path: string, mode: Mode = {}) {
  try {
    let raw = await readBoundedJson(path, limit);
    if (raw && typeof raw === 'object' && 'gzip' in raw && typeof raw.gzip === 'string') {
      const json = await promisify(gunzip)(Buffer.from(raw.gzip, 'base64'), {
        maxOutputLength: 16 * limit,
      });
      raw = JSON.parse(json.toString('utf8')) as unknown;
    }
    const saved = snapshot.parse(raw);
    return saved.mode === modeKey(mode) ? saved : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}
export async function saveSweep(
  path: string,
  visited: Set<string>,
  cycle: SessionStorageCycle | undefined,
  blockers: { path: string; reason: string }[],
  truncated: boolean,
  project?: string,
  sessions = new Map<string, string>(),
  proofs: InventoryObservation[] = [],
  proofsTruncated = false,
  mode: Mode = {},
  recoveryAssessment?: RecoveryResults,
) {
  const cursors = cycle
    ? [...sessions].slice(-256).filter((pair) => Buffer.byteLength(JSON.stringify(pair)) <= 512)
    : [];
  const value = {
    project: cycle && project && project.length < 512 ? project : undefined,
    cursors,
    proofs,
    recoveryAssessment,
    proofsTruncated,
    version: 1,
    mode: modeKey(mode),
    visited: [...visited],
    cycle,
    blockers,
    truncated,
  };
  if (Buffer.byteLength(JSON.stringify(value)) > limit) {
    const json = JSON.stringify(value);
    if (Buffer.byteLength(json) <= 16 * limit) {
      const packed = await promisify(gzip)(json);
      if (packed.length < limit * 0.74)
        return atomicJson(path, { gzip: packed.toString('base64') });
    }
    // A partial visited set cannot prove completion. End this cycle explicitly
    // and carry only scheduling cursors into a new one, including on restart.
    const positions = new Map<string, string>();
    let budget = limit / 2;
    for (const raw of value.visited.reverse()) {
      const key = raw.startsWith('resume:') ? raw.slice(7) : raw;
      if (!key.startsWith('[')) continue;
      let entry: unknown;
      try {
        entry = JSON.parse(key);
      } catch {
        continue;
      }
      if (
        !Array.isArray(entry) ||
        entry.length !== 3 ||
        typeof entry[0] !== 'string' ||
        entry[1] !== null ||
        typeof entry[2] !== 'string' ||
        positions.has(entry[0])
      )
        continue;
      const marker = 'resume:' + key;
      const bytes = Buffer.byteLength(JSON.stringify(marker)) + 1;
      if (bytes > budget) continue;
      positions.set(entry[0], marker);
      budget -= bytes;
    }
    const resume = [...positions.values()];
    await atomicJson(path, {
      version: 1,
      mode: modeKey(mode),
      project: value.project,
      cursors,
      visited: resume,
      truncated: true,
      proofsTruncated: proofsTruncated || proofs.length > 0,
    });
    visited.clear();
    for (const marker of resume) visited.add(marker);
    return 'partial' as const;
  }
  await atomicJson(path, value);
}

export function accumulateCycle(
  previous: SessionStorageCycle | undefined,
  report: SessionStorageReport,
) {
  const cycle = previous ?? {
    startedAt: report.observedAt,
    passes: 0,
    sessionsVisited: 0,
    dependenciesRemoved: 0,
    worktreesRetired: 0,
    dependencyBytesRemoved: 0,
  };
  cycle.passes++;
  if (report.coverage?.oldestEligibleAt) cycle.oldestEligibleAt = report.coverage.oldestEligibleAt;
  if (report.retries) cycle.retriedSessions = (cycle.retriedSessions ?? 0) + report.retries;
  // Skipped layouts are visited on every pass and say nothing about progress.
  cycle.sessionsVisited +=
    report.sessions.visited - (report.sessions.unmanaged ?? 0) - (report.retries ?? 0);
  cycle.dependenciesRemoved += report.dependenciesRemoved.length;
  cycle.worktreesRetired += report.worktreesRetired.length;
  cycle.dependencyBytesRemoved += report.comparedDependencyBytes;
  return cycle;
}

/** `items` in a stable order, starting after the one keyed `cursor`. */
export function rotateAfter<T>(
  items: readonly T[],
  key: (item: T) => string,
  cursor?: string,
): T[] {
  const ordered = [...items].sort((a, b) => key(a).localeCompare(key(b)));
  const at = cursor === undefined ? -1 : ordered.findIndex((item) => key(item) === cursor);
  return at < 0 ? ordered : [...ordered.slice(at + 1), ...ordered.slice(0, at + 1)];
}
