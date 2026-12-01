import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';

import { assertProjectTransportAuthority } from './project-transport-authority.js';
import { ControlPlaneSessionToolError } from './session-handoff-tool.js';

const exec = promisify(execFile);

export async function downloadToWorktree(
  worktree: string,
  workspacePath: string,
  download: (stagingFile: string) => Promise<number>,
  signal?: AbortSignal,
  authorizePublication?: () => Promise<void>,
): Promise<{ path: string; size: number }> {
  if (
    workspacePath.includes('/') ||
    workspacePath.includes('\\') ||
    workspacePath.includes('\0') ||
    ['', '.', '..', '.git'].includes(workspacePath.toLowerCase())
  )
    throw new ControlPlaneSessionToolError(
      'workspacePath must be a filename in the workspace root.',
    );

  await assertProjectTransportAuthority();
  const root = await realpath(worktree);
  // The runner is given the worktree as its mount root. It can rearrange
  // descendants but cannot rename that root in the host's session directory.
  const parent = await open(
    root,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  ).catch(() => undefined);
  if (!parent)
    throw new ControlPlaneSessionToolError('workspacePath needs an existing workspace directory.');

  // Pin directory and file descriptors so swapping a pathname during the transfer cannot
  // redirect writes. smbclient opens the server's file descriptor from a separate process.
  const parentFd = `/proc/${process.pid}/fd/${parent.fd}`;
  const pinnedTarget = join(parentFd, workspacePath);
  const verifyParent = async () => {
    if ((await realpath(parentFd)) !== root || (await realpath(worktree)) !== root)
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
    // Stage alongside the worktree on the same filesystem, outside the
    // runner mount. The runner must not see the bytes before the final grant check.
    const staging = await mkdtemp(join(dirname(root), '.verity-download-'));
    try {
      const handle = await open(join(staging, 'payload'), 'wx', 0o644);
      try {
        const pinnedFile = `/proc/${process.pid}/fd/${handle.fd}`;
        const size = await download(pinnedFile);
        if ((await handle.stat()).size !== size)
          throw new ControlPlaneSessionToolError('The workspace download staging file changed.');
        await verifyParent();
        await assertProjectTransportAuthority();
        await authorizePublication?.();
        signal?.throwIfAborted();
        // GNU ln -L uses linkat with AT_SYMLINK_FOLLOW; Node's link would link
        // the procfs symlink instead of the inode pinned by the descriptor.
        try {
          await exec('ln', ['-LT', '--', pinnedFile, pinnedTarget]);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT')
            throw new ControlPlaneSessionToolError('Publishing a download requires GNU ln.');
          if (await lstat(pinnedTarget).catch(() => undefined))
            throw new ControlPlaneSessionToolError('workspacePath already exists.');
          throw new ControlPlaneSessionToolError(
            'The download could not be published in the workspace.',
          );
        }
        return { path: workspacePath, size };
      } finally {
        await handle.close();
      }
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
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
