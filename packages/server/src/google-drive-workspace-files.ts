import { chmodSync, constants, linkSync, lstatSync, realpathSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, rm, statfs, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { GOOGLE_DRIVE_TRANSFER_MAX_BYTES } from './google-drive-request.js';
import { reapStaleStaging, WORKSPACE_DOWNLOAD_STAGING_PREFIX } from './network-share-download.js';
import { hiddenSessionFileNames, openKnowledgeFileSlot } from './session-files.js';

// Match the reserve used by network-share downloads on the shared data volume.
const DOWNLOAD_FREE_SPACE_RESERVE = 2_000_000_000n;
const DOWNLOAD_RESERVATION = BigInt(GOOGLE_DRIVE_TRANSFER_MAX_BYTES);
const MAX_RESERVED_DOWNLOAD_BYTES = 4n * DOWNLOAD_RESERVATION;
let reservedDownloadBytes = 0n;

export function checkDriveTransferSize(size: number): void {
  if (size > GOOGLE_DRIVE_TRANSFER_MAX_BYTES)
    throw new Error('Google Drive workspace transfers are limited to 10 MB per file');
}

async function openWorkspaceSlot(worktree: string, path: string) {
  const segments = path.split('/');
  if (
    /^[A-Za-z]:|[\\\0]/.test(path) ||
    segments.some(
      (segment) =>
        !segment ||
        segment === '.' ||
        segment === '..' ||
        hiddenSessionFileNames('worktree', '').includes(segment),
    )
  ) {
    throw new Error('Expected a relative workspace file path without traversal or managed names');
  }
  if (!isAbsolute(worktree)) throw new Error('The session has no available workspace');
  const workspaceParent = dirname(worktree);
  const parentName = basename(workspaceParent);
  // Runner-owned session directories can themselves be replaced by symlinks.
  const managed = ['.verity-sessions', '.verity-document-sessions'].includes(parentName);
  const trusted = await realpath(managed ? dirname(workspaceParent) : workspaceParent);
  const expectedRoot = join(trusted, ...(managed ? [parentName] : []), basename(worktree));
  const slot = await openKnowledgeFileSlot({ root: 'worktree', dir: expectedRoot }, path);
  try {
    const expectedParent = resolve(expectedRoot, dirname(path));
    const verify = () => {
      if (realpathSync(slot.directoryPath) !== expectedParent)
        throw new Error('Workspace file paths must stay inside the session workspace');
    };
    verify();
    // A managed runner may write within the project clone, including its session parent.
    return { ...slot, verify, stagingParent: managed ? dirname(trusted) : trusted };
  } catch (error) {
    await slot.close();
    throw error;
  }
}

export async function readDriveWorkspaceFile(worktree: string, path: string): Promise<Buffer> {
  const slot = await openWorkspaceSlot(worktree, path);
  try {
    const file = await open(
      join(slot.directoryPath, slot.name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stats = await file.stat();
      if (!stats.isFile()) throw new Error('Drive upload source must be a regular file');
      if (stats.nlink !== 1) throw new Error('Drive upload source must not be hard-linked');
      checkDriveTransferSize(stats.size);
      const buffer = Buffer.allocUnsafe(stats.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      checkDriveTransferSize(offset);
      const current = await file.stat();
      if (offset !== stats.size || current.nlink !== 1 || current.ctimeMs !== stats.ctimeMs)
        throw new Error('Workspace file changed during upload; retry with a stable file');
      slot.verify();
      return buffer.subarray(0, offset);
    } finally {
      await file.close();
    }
  } finally {
    await slot.close();
  }
}

export async function saveDriveWorkspaceFile(
  worktree: string,
  path: string,
  download: () => Promise<Uint8Array>,
  authorizePublication: () => Promise<void>,
  signal: AbortSignal,
): Promise<{ path: string; size: number }> {
  const slot = await openWorkspaceSlot(worktree, path);
  try {
    const target = join(slot.directoryPath, slot.name);
    if (lstatSync(target, { throwIfNoEntry: false }))
      throw new Error('Workspace download destination already exists');
    if (reservedDownloadBytes >= MAX_RESERVED_DOWNLOAD_BYTES)
      throw new Error('The server is busy with workspace downloads. Try again shortly.');
    reservedDownloadBytes += DOWNLOAD_RESERVATION;
    try {
      const { bavail, bsize } = await statfs(slot.stagingParent, { bigint: true });
      if (bavail * bsize < DOWNLOAD_FREE_SPACE_RESERVE + reservedDownloadBytes)
        throw new Error('The server is low on disk space for downloads');
      signal.throwIfAborted();
      const stagingRoot = join(slot.stagingParent, '.verity-drive-downloads');
      await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
      const root = await lstat(stagingRoot);
      if (!root.isDirectory() || root.uid !== process.getuid?.() || (root.mode & 0o077) !== 0)
        throw new Error('The server could not secure the Drive download staging directory');
      void reapStaleStaging(stagingRoot).catch(() => undefined);
      const staging = await mkdtemp(join(stagingRoot, WORKSPACE_DOWNLOAD_STAGING_PREFIX));
      const temporary = join(staging, 'download');
      try {
        const bytes = await download();
        checkDriveTransferSize(bytes.byteLength);
        signal.throwIfAborted();
        // The file is unreadable until its directory entry is verified in the workspace.
        await writeFile(temporary, bytes, { flag: 'wx', mode: 0o000 });
        await authorizePublication();
        slot.verify();
        signal.throwIfAborted();
        // Linking publishes the complete file and atomically refuses every existing target.
        try {
          linkSync(temporary, target);
        } catch (error) {
          const { code } = error as NodeJS.ErrnoException;
          if (code === 'EEXIST')
            throw new Error('Workspace download destination already exists', { cause: error });
          if (code === 'EXDEV')
            throw new Error('The workspace and its download staging area must share a filesystem', {
              cause: error,
            });
          throw error;
        }
        // If the directory moved, keep the linked inode unreadable. Unlinking the
        // destination pathname here could delete a concurrent writer's replacement.
        slot.verify();
        chmodSync(temporary, 0o644);
        return { path: slot.rel, size: bytes.byteLength };
      } finally {
        // Cleanup must not change the result of an already published download.
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      }
    } finally {
      reservedDownloadBytes -= DOWNLOAD_RESERVATION;
    }
  } finally {
    await slot.close();
  }
}
