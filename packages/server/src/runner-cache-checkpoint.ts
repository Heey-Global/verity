import { lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { readBoundedJson } from './dependency-recovery.js';
import { atomicJson } from './preserved-dependencies.js';

const project = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u);
const queue = z.strictObject({
  version: z.literal(1),
  next: project.optional(),
  pending: z.array(project).max(1000),
});

// Only a rotation hint. Session IDs, leases and broker scans must always be fresh.
export async function restoreRunnerQueue(path: string) {
  if (!(await lstat(dirname(path))).isDirectory()) throw new Error('Invalid runner journal root');
  try {
    return queue.parse(await readBoundedJson(path, 160 * 1024));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
export async function saveRunnerQueue(
  path: string,
  next: string | undefined,
  pending: Set<string>,
) {
  await atomicJson(path, queue.parse({ version: 1, next, pending: [...pending].slice(0, 1000) }));
}
