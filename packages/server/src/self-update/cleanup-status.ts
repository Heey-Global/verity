import { constants } from 'node:fs';
import { open, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';

export async function boundedText(path: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > limit || info.size === 0) return;
    const data = Buffer.alloc(info.size + 1);
    if ((await file.read(data)).bytesRead !== info.size) return;
    return new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, info.size));
  } finally {
    await file.close();
  }
}

const fileName = 'seed-cleanup.json';
const outcome = z.enum(['completed', 'ambiguous-mount', 'inventory-unavailable', 'helper-failed']);
export const cleanupStatus = z.object({ at: z.string().datetime(), outcome });
const record = cleanupStatus.extend({ updateId: z.string().min(1).max(256) });
export async function lastCleanup(root: string) {
  try {
    const raw = await boundedText(join(root, fileName), 1024);
    return raw ? record.parse(JSON.parse(raw)) : undefined;
  } catch {
    return undefined;
  }
}

export async function runSeedCleanup(
  root: string,
  updateId: string,
  run: () => Promise<void>,
  now = Date.now,
) {
  const last = await lastCleanup(root);
  if (
    last &&
    last.updateId === updateId &&
    (last.outcome === 'completed' ||
      (now() >= Date.parse(last.at) && now() - Date.parse(last.at) < 30 * 60_000))
  )
    return;
  let result: z.infer<typeof outcome> = 'completed';
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    result =
      message === 'ambiguous-mount'
        ? 'ambiguous-mount'
        : message === 'inventory unavailable'
          ? 'inventory-unavailable'
          : 'helper-failed';
    console.warn('agent-seed cleanup skipped:', result);
  }
  const path = join(root, fileName);
  const tmp = path + '.' + randomUUID();
  try {
    await writeFile(
      tmp,
      JSON.stringify({ updateId, at: new Date(now()).toISOString(), outcome: result }),
      { mode: 0o600, flag: 'wx' },
    );
    await rename(tmp, path);
  } catch {
    await rm(tmp, { force: true }).catch(() => undefined);
    console.warn('Could not persist seed cleanup status');
  }
}
