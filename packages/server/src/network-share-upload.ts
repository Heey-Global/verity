import { constants, createWriteStream } from 'node:fs';
import { mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { ControlPlaneSessionToolError } from './session-handoff-tool.js';
import { join } from 'node:path';
import { openWorkspaceSlot } from './workspace-file-slot.js';

import {
  reapStaleStaging,
  trackTransferStaging,
  WORKSPACE_UPLOAD_STAGING_PREFIX,
} from './network-share-download.js';
import { reserveNetworkShareStaging } from './network-share-staging-space.js';

export async function uploadFromWorktree(
  worktree: string,
  path: string,
  upload: (source: string, size: number, verify: () => Promise<void>) => Promise<void>,
  signal?: AbortSignal,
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
        throw new ControlPlaneSessionToolError(
          'The upload source must be a regular workspace file without hard links.',
        );
      const verify = async () => {
        slot.verify();
        const current = await file.stat({ bigint: true });
        if (current.ctimeNs !== initial.ctimeNs || current.nlink !== 1n)
          throw new ControlPlaneSessionToolError('The workspace file changed during upload.');
      };
      await verify();
      void reapStaleStaging(slot.stagingParent).catch(() => undefined);
      const reservation = await reserveNetworkShareStaging(
        slot.stagingParent,
        initial.size,
        2_000_000_000n,
      );
      let staging: string | undefined;
      let untrack: (() => void) | undefined;
      try {
        signal?.throwIfAborted();
        staging = await mkdtemp(join(slot.stagingParent, WORKSPACE_UPLOAD_STAGING_PREFIX));
        untrack = trackTransferStaging(staging);
        const snapshot = join(staging, 'payload');
        if (size === 0) await writeFile(snapshot, '', { flag: 'wx', mode: 0o600 });
        else {
          await pipeline(
            file.createReadStream({ start: 0, end: size - 1, autoClose: false }),
            createWriteStream(snapshot, { flags: 'wx', mode: 0o600 }),
            { ...(signal ? { signal } : {}) },
          );
        }
        if ((await stat(snapshot)).size !== size)
          throw new ControlPlaneSessionToolError('The workspace file changed during upload.');
        await verify();
        const staged = await open(snapshot, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          await upload(`/proc/${process.pid}/fd/${staged.fd}`, size, verify);
        } finally {
          await staged.close();
        }
        return size;
      } finally {
        if (staging) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        untrack?.();
        reservation.release();
      }
    } finally {
      await file.close();
    }
  } finally {
    await slot.close();
  }
}
