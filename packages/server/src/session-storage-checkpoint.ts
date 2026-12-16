import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { InventoryObservation } from './dependency-proof.js';
import { z } from 'zod';
import { readBoundedJson } from './dependency-recovery.js';
import { atomicJson } from './preserved-dependencies.js';
import type { SessionStorageCycle, SessionStorageReport } from './session-storage.js';

const limit = 1024 * 1024;
const count = z.number().int().nonnegative();
const snapshot = z.object({
  version: z.literal(1),
  proofs: z
    .array(
      z.object({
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
      dependenciesRemoved: count,
      worktreesRetired: count,
      dependencyBytesRemoved: count,
    })
    .optional(),
});

// Only scheduling hints live here. Never use a saved entry to authorize a
// mutation or as evidence of inactivity. A missing checkpoint replays work.
export async function restoreSweep(path: string) {
  try {
    const raw = await readBoundedJson(path, limit);
    if (raw && typeof raw === 'object' && 'gzip' in raw && typeof raw.gzip === 'string') {
      const json = await promisify(gunzip)(Buffer.from(raw.gzip, 'base64'), {
        maxOutputLength: 16 * limit,
      });
      return snapshot.parse(JSON.parse(json.toString('utf8')));
    }
    return snapshot.parse(raw);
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
) {
  const cursors = cycle
    ? [...sessions].slice(-256).filter((pair) => Buffer.byteLength(JSON.stringify(pair)) <= 512)
    : [];
  const value = {
    project: cycle && project && project.length < 512 ? project : undefined,
    cursors,
    proofs,
    version: 1,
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
    // Retain the newest scheduling hints. Dropped hints cause rechecks only.
    value.truncated = true;
    value.blockers = [];
    let remaining = limit - Buffer.byteLength(JSON.stringify({ ...value, visited: [] }));
    const recent: string[] = [];
    for (const key of value.visited.reverse()) {
      const bytes = Buffer.byteLength(JSON.stringify(key)) + 1;
      if (bytes > remaining) continue;
      recent.push(key);
      remaining -= bytes;
    }
    value.visited = recent.reverse();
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
  // Skipped layouts are visited on every pass and say nothing about progress.
  cycle.sessionsVisited += report.sessions.visited - (report.sessions.unmanaged ?? 0);
  cycle.dependenciesRemoved += report.dependenciesRemoved.length;
  cycle.worktreesRetired += report.worktreesRetired.length;
  cycle.dependencyBytesRemoved += report.comparedDependencyBytes;
  return cycle;
}
