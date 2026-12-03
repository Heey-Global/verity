import { execFile } from 'node:child_process';
import { constants, realpathSync } from 'node:fs';
import { lstat, mkdtemp, open, readdir, realpath, rm, statfs, unlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

import { assertProjectTransportAuthority } from './project-transport-authority.js';
import { ControlPlaneSessionToolError } from './session-handoff-tool.js';
import { openWorkspaceSlot } from './workspace-file-slot.js';

const exec = promisify(execFile);
export const WORKSPACE_DOWNLOAD_STAGING_PREFIX = '.verity-download-';
/** Running downloads, each holding a full-size slot against the disk reserve. */
let downloadsInFlight = 0;
let reservedExtraBytes = 0n;
const INITIAL_RESERVATION = 100_000_000;
/** Space that must stay free on the data volume after a full-size download. */
const DOWNLOAD_FREE_SPACE_RESERVE = 2_000_000_000;
/** A hard link is one metadata operation; anything slower is a hung volume. */
export const LINK_TIMEOUT_MS = 10_000;
/** Longer than any download may run, so only spools of a crashed server match. */
const STALE_STAGING_MS = 6 * 60 * 60 * 1000;

/** Removes spools a server crash left behind; they can hold up to 100 MB each. */
export async function reapStaleStaging(directory: string, now = Date.now()): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(WORKSPACE_DOWNLOAD_STAGING_PREFIX)) continue;
    const path = join(directory, entry.name);
    const info = await lstat(path).catch(() => undefined);
    if (info && now - info.mtimeMs > STALE_STAGING_MS)
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function downloadToWorktree(
  worktree: string,
  workspacePath: string,
  download: (stagingFile: string, reserve: (size: number) => Promise<void>) => Promise<number>,
  signal?: AbortSignal,
  authorizePublication?: () => Promise<void>,
): Promise<{ path: string; size: number }> {
  const segments = workspacePath.split('/');
  if (
    /[\\\0]/u.test(workspacePath) ||
    segments.some(
      (segment) =>
        ['', '.', '..', '.git', '.verity-sessions'].includes(segment.toLowerCase()) ||
        segment.startsWith(WORKSPACE_DOWNLOAD_STAGING_PREFIX),
    )
  )
    throw new ControlPlaneSessionToolError('workspacePath must be relative to the workspace.');

  // An empty or relative worktree would resolve against the server's own
  // working directory and publish the download there.
  if (typeof worktree !== 'string' || !isAbsolute(worktree))
    throw new ControlPlaneSessionToolError('This session has no workspace for downloads.');
  await assertProjectTransportAuthority();
  // O_NOFOLLOW refuses a symlink substituted for the checkout itself, so it
  // cannot become the trusted root.
  const parent = await open(
    resolve(worktree),
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  ).catch(() => undefined);
  if (!parent)
    throw new ControlPlaneSessionToolError('workspacePath needs an existing workspace directory.');

  // Pin directory and file descriptors so swapping a pathname during the transfer cannot
  // redirect writes. smbclient opens the server's file descriptor from a separate process.
  const parentFd = `/proc/${process.pid}/fd/${parent.fd}`;
  let pinnedTarget = join(parentFd, workspacePath);
  let slot: Awaited<ReturnType<typeof openWorkspaceSlot>> | undefined;
  // Code runners mount the whole project clone, so `.verity-sessions` and the
  // session directory are agent-writable and may have been swapped for
  // symlinks. Only directories above that mount are trusted to be resolved:
  // the expected root is their canonical path plus the literal names below.
  // Standalone sessions mount only the workspace, so its parent is trusted.
  const configured = resolve(worktree);
  const sessions = dirname(configured);
  const codeRunnerLayout = basename(sessions) === '.verity-sessions';
  const trustedAncestor = codeRunnerLayout ? dirname(sessions) : sessions;
  let root = '';
  let stagingParent: string;
  const verifyParent = async () => {
    slot?.verify();
    if ((await realpath(parentFd)) !== root || (await realpath(worktree)) !== root)
      throw new ControlPlaneSessionToolError('workspacePath must stay inside the workspace.');
  };
  const stillAtRoot = async () =>
    verifyParent().then(
      () => true,
      () => false,
    );
  let claimed = false;
  let extra = 0n;
  try {
    const trusted = await realpath(trustedAncestor);
    root = codeRunnerLayout
      ? join(trusted, '.verity-sessions', basename(configured))
      : join(trusted, basename(configured));
    // Stage above the runner's mount, where the agent cannot see the bytes
    // before the final grant check.
    stagingParent = codeRunnerLayout ? dirname(trusted) : trusted;
    if (segments.length > 1) {
      slot = await openWorkspaceSlot(worktree, workspacePath).catch(() => {
        throw new ControlPlaneSessionToolError(
          'workspacePath must use existing workspace directories without symlinks.',
        );
      });
      pinnedTarget = join(
        slot.directoryPath.replace('/proc/self/', `/proc/${process.pid}/`),
        slot.name,
      );
    }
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
    // Downloads need no approval, so neither a looping agent nor parallel calls
    // may fill the volume other sessions and projects share. Each running
    // download claims a full-size slot, before any await, so calls started
    // together still count each other.
    downloadsInFlight += 1;
    claimed = true;
    const slots = downloadsInFlight;
    // In the background: a slow sweep must not eat into the tool call's deadline.
    void reapStaleStaging(stagingParent).catch(() => undefined);
    const { bavail, bsize } = await statfs(stagingParent, { bigint: true });
    if (
      bavail * bsize <
      BigInt(DOWNLOAD_FREE_SPACE_RESERVE + slots * INITIAL_RESERVATION) + reservedExtraBytes
    )
      throw new ControlPlaneSessionToolError(
        'The server is low on disk space for downloads. Try again later or ask an administrator.',
      );
    const staging = await mkdtemp(join(stagingParent, WORKSPACE_DOWNLOAD_STAGING_PREFIX));
    try {
      const handle = await open(join(staging, 'payload'), 'wx', 0o644);
      try {
        const pinnedFile = `/proc/${process.pid}/fd/${handle.fd}`;
        const size = await download(pinnedFile, async (bytes) => {
          const wanted = BigInt(Math.max(0, bytes - INITIAL_RESERVATION));
          reservedExtraBytes += wanted - extra;
          extra = wanted;
          const space = await statfs(stagingParent, { bigint: true });
          if (
            space.bavail * space.bsize <
            BigInt(DOWNLOAD_FREE_SPACE_RESERVE + downloadsInFlight * INITIAL_RESERVATION) +
              reservedExtraBytes
          )
            throw new ControlPlaneSessionToolError('Insufficient disk space for the NAS download.');
        });
        if ((await handle.stat()).size !== size)
          throw new ControlPlaneSessionToolError('The workspace download staging file changed.');
        await verifyParent();
        await assertProjectTransportAuthority();
        await authorizePublication?.();
        // Keep this check synchronous so notification of cancellation or other JS
        // callbacks cannot intervene before entering the publication operation.
        slot?.verify();
        if (realpathSync(parentFd) !== root || realpathSync(worktree) !== root)
          throw new ControlPlaneSessionToolError('workspacePath must stay inside the workspace.');
        signal?.throwIfAborted();
        // GNU ln -L uses linkat with AT_SYMLINK_FOLLOW; Node's link would link
        // the procfs symlink instead of the inode pinned by the descriptor.
        try {
          // LC_ALL=C keeps the cross-device message below independent of the locale.
          await exec('ln', ['-LT', '--', pinnedFile, pinnedTarget], {
            env: { ...process.env, LC_ALL: 'C' },
            timeout: LINK_TIMEOUT_MS,
          });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT')
            throw new ControlPlaneSessionToolError('Publishing a download requires GNU ln.');
          if (/Invalid cross-device link/u.test(String((error as { stderr?: unknown }).stderr)))
            throw new ControlPlaneSessionToolError(
              'Downloads need the session workspace and its parent directory on one filesystem.',
            );
          const existing = await lstat(pinnedTarget).catch(() => undefined);
          const downloaded = await handle.stat();
          // ln can fail or be killed after linkat succeeded; then the file there
          // is ours and the download is published, not a conflict.
          if (existing?.dev !== downloaded.dev || existing.ino !== downloaded.ino) {
            if (existing) throw new ControlPlaneSessionToolError('workspacePath already exists.');
            throw new ControlPlaneSessionToolError(
              'The download could not be published in the workspace.',
            );
          }
        }
        // The pinned descriptor keeps the link inside the verified directory
        // inode, but a rename between the check above and linkat could move that
        // directory away from the session path. Re-verify after publication and
        // withdraw our own link so a moved workspace never keeps the download.
        if (!(await stillAtRoot())) {
          const published = await lstat(pinnedTarget).catch(() => undefined);
          const downloaded = await handle.stat();
          if (published?.dev === downloaded.dev && published.ino === downloaded.ino)
            await unlink(pinnedTarget).catch(() => undefined);
          throw new ControlPlaneSessionToolError('workspacePath must stay inside the workspace.');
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
        'The server has insufficient disk space for the download.',
      );
    // Raw filesystem errors carry host paths; agents get a stable message instead.
    if (typeof code === 'string' && typeof (error as NodeJS.ErrnoException).syscall === 'string')
      throw new ControlPlaneSessionToolError(
        `The download could not be prepared on the server (${code}).`,
      );
    throw error;
  } finally {
    if (claimed) downloadsInFlight -= 1;
    reservedExtraBytes -= extra;
    await slot?.close();
    await parent.close();
  }
}
