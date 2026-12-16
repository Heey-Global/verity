import { z } from 'zod';
import { readBoundedJson } from './dependency-recovery.js';
import { atomicJson } from './preserved-dependencies.js';
import type { SessionStorageCycle } from './session-storage.js';

const limit = 1024 * 1024;
const count = z.number().int().nonnegative();
const snapshot = z.object({
  version: z.literal(1),
  visited: z.array(z.string()),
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
) {
  const value = { version: 1, visited: [...visited], cycle };
  if (Buffer.byteLength(JSON.stringify(value)) > limit)
    throw new Error('Storage checkpoint exceeds limit');
  await atomicJson(path, value);
}
