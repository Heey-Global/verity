import { z } from 'zod';
import { readBoundedJson } from './dependency-recovery.js';
import { atomicJson } from './preserved-dependencies.js';
import type { SessionStorageCycle } from './session-storage.js';

const limit = 1024 * 1024;
const count = z.number().int().nonnegative();
const snapshot = z.object({
  version: z.literal(1),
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
    return snapshot.parse(await readBoundedJson(path, limit));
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
) {
  const value = { version: 1, visited: [...visited], cycle, blockers, truncated };
  if (Buffer.byteLength(JSON.stringify(value)) > limit) {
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
