import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import { dirname, isAbsolute, join, win32 } from 'node:path';

import { assertProjectTransportAuthority } from './project-transport-authority.js';
import { ControlPlaneSessionToolError } from './session-handoff-tool.js';

const exec = promisify(execFile);

export async function downloadToWorktree(
  worktree: string,
  workspacePath: string,
  download: (stagingFile: string) => Promise<number>,
  signal?: AbortSignal,
): Promise<{ path: string; size: number }> {
  const segments = workspacePath.split('/');
  if (
    isAbsolute(workspacePath) ||
    win32.isAbsolute(workspacePath) ||
    workspacePath.includes('\\') ||
    workspacePath.includes('\0') ||
    segments.some((segment) => ['', '.', '..', '.git'].includes(segment.toLowerCase()))
  )
    throw new ControlPlaneSessionToolError('workspacePath must name a file inside the workspace.');

  await assertProjectTransportAuthority();
  const root = await realpath(worktree);
  const target = join(root, workspacePath);
  const parentPath = dirname(target);
  const parent = await open(
    parentPath,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  ).catch(() => undefined);
  if (!parent)
    throw new ControlPlaneSessionToolError('workspacePath needs an existing workspace directory.');

  // Pin directory and file descriptors so swapping a pathname during the transfer cannot
  // redirect writes. smbclient opens the server's file descriptor from a separate process.
  const parentFd = `/proc/${process.pid}/fd/${parent.fd}`;
  const pinnedTarget = join(parentFd, segments[segments.length - 1]!);
  const verifyParent = async () => {
    if ((await realpath(parentFd)) !== parentPath || (await realpath(worktree)) !== root)
      throw new ControlPlaneSessionToolError('workspacePath must stay inside the workspace.');
  };
  try {
    await verifyParent();
    await lstat(pinnedTarget).then(
      () => {
        throw new ControlPlaneSessionToolError('workspacePath already exists.');
      },
      (error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      },
    );
    signal?.throwIfAborted();
    const staging = await mkdtemp(join(parentFd, '.verity-download-'));
    const stagingDirectory = await open(
      staging,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    const pinnedStaging = `/proc/self/fd/${stagingDirectory.fd}`;
    const file = join(pinnedStaging, 'payload');
    try {
      const handle = await open(file, 'wx', 0o644);
      try {
        const pinnedFile = `/proc/${process.pid}/fd/${handle.fd}`;
        const size = await download(pinnedFile);
        await assertProjectTransportAuthority();
        if ((await handle.stat()).size !== size)
          throw new ControlPlaneSessionToolError('The workspace download staging file changed.');
        await verifyParent();
        signal?.throwIfAborted();
        // GNU ln -L uses linkat with AT_SYMLINK_FOLLOW; Node's link would link
        // the procfs symlink instead of the inode pinned by the descriptor.
        try {
          await exec('ln', ['-LT', '--', pinnedFile, pinnedTarget]);
        } catch {
          if (await lstat(pinnedTarget).catch(() => undefined))
            throw new ControlPlaneSessionToolError('workspacePath already exists.');
          throw new ControlPlaneSessionToolError(
            'The download could not be published in the workspace.',
          );
        }
        try {
          await verifyParent();
        } catch (error) {
          const published = await lstat(pinnedTarget).catch(() => undefined);
          const downloaded = await handle.stat();
          if (published?.dev === downloaded.dev && published.ino === downloaded.ino)
            await unlink(pinnedTarget);
          throw error;
        }
        return { path: workspacePath, size };
      } finally {
        try {
          const original = await handle.stat();
          const current = await lstat(file).catch(() => undefined);
          if (current?.dev === original.dev && current.ino === original.ino) await unlink(file);
        } finally {
          await handle.close();
        }
      }
    } finally {
      try {
        const opened = await stagingDirectory.stat();
        const current = await lstat(staging).catch(() => undefined);
        if (current?.dev === opened.dev && current.ino === opened.ino)
          await rmdir(staging).catch(() => undefined);
      } finally {
        await stagingDirectory.close();
      }
    }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EEXIST') throw new ControlPlaneSessionToolError('workspacePath already exists.');
    if (code === 'ENOSPC' || code === 'EDQUOT')
      throw new ControlPlaneSessionToolError(
        'The workspace has insufficient space for the download.',
      );
    throw error;
  } finally {
    await parent.close();
  }
}
