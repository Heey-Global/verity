import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { openWorkspaceSlot } from './workspace-file-slot.js';

export async function uploadFromWorktree(
  worktree: string,
  path: string,
  upload: (source: string, size: number, verify: () => Promise<void>) => Promise<void>,
): Promise<number> {
  const slot = await openWorkspaceSlot(worktree, path);
  try {
    const file = await open(
      join(slot.directoryPath, slot.name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const initial = await file.stat({ bigint: true });
      const size = Number(initial.size);
      if (!initial.isFile() || initial.nlink !== 1n || !Number.isSafeInteger(size))
        throw new Error('The upload source must be a regular workspace file without hard links.');
      const verify = async () => {
        slot.verify();
        const current = await file.stat({ bigint: true });
        if (current.ctimeNs !== initial.ctimeNs || current.nlink !== 1n)
          throw new Error('The workspace file changed during upload.');
      };
      await verify();
      await upload(`/proc/${process.pid}/fd/${file.fd}`, size, verify);
      return size;
    } finally {
      await file.close();
    }
  } finally {
    await slot.close();
  }
}
