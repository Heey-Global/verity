import { backlink } from './checkout-inventory.js';
import { opendir } from 'node:fs/promises';
import { lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

type RemovalReason =
  | 'worktree_remove'
  | 'worktree_invalid'
  | 'worktree_root_mismatch'
  | 'worktree_metadata_invalid'
  | 'worktree_permission'
  | 'worktree_locked'
  | 'worktree_clone_missing'
  | 'worktree_unregistered'
  | 'worktree_registered'
  | 'worktree_remaining';

export class WorktreeRemovalError extends Error {
  constructor(
    readonly reason: RemovalReason,
    message: string = reason,
  ) {
    super(message);
  }
}

// Never propagate Git stderr, pathnames, lock contents or arbitrary error codes.
export function worktreeRemovalReason(error: unknown): RemovalReason {
  if (error instanceof WorktreeRemovalError) return error.reason;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') return 'worktree_permission';
  return 'worktree_remove';
}

export function checkoutPresent(root: string, checkout: string): boolean {
  // Provisioned names are single segments. Follow neither a replaced root nor a
  // dangling checkout link. Unlike existsSync, lstat propagates access errors.
  if (dirname(resolve(checkout)) !== resolve(root))
    throw new WorktreeRemovalError(
      'worktree_root_mismatch',
      'refusing to remove an invalid or symlinked worktree path',
    );
  const rel = relative(root, checkout);
  if (
    !rel ||
    rel.startsWith('..') ||
    resolve(checkout) !== checkout ||
    lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink()
  )
    throw new WorktreeRemovalError(
      'worktree_invalid',
      'refusing to remove an invalid or symlinked worktree path',
    );
  const entry = lstatSync(checkout, { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isDirectory()) throw new WorktreeRemovalError('worktree_invalid');
  return true;
}

export function checkRemovalLock(repo: string, adminName: string | undefined): string {
  const git = join(repo, '.git');
  const metadata = lstatSync(git, { throwIfNoEntry: false });
  if (!metadata) throw new WorktreeRemovalError('worktree_clone_missing');
  if (!metadata.isDirectory()) throw new WorktreeRemovalError('worktree_invalid');
  if (!adminName) throw new WorktreeRemovalError('worktree_unregistered');
  const admin = join(git, 'worktrees', adminName);
  if (
    lstatSync(join(git, 'worktrees'), { throwIfNoEntry: false })?.isSymbolicLink() ||
    lstatSync(admin, { throwIfNoEntry: false })?.isSymbolicLink()
  )
    throw new WorktreeRemovalError('worktree_invalid');
  const lock = join(admin, 'locked');
  const file = lstatSync(lock, { throwIfNoEntry: false });
  if (
    file &&
    (!file.isFile() ||
      file.size > 128 ||
      readFileSync(lock, 'utf8').trim() !== 'Verity session: managed by server')
  )
    throw new WorktreeRemovalError('worktree_locked');
  return admin;
}

// A missing checkout can still reserve its branch in Git. Never prune the
// clone or unlock a registration whose checkout cannot prove ownership.
export async function assertRegistrationAbsent(
  repo: string,
  checkout: string,
  signal?: AbortSignal,
): Promise<void> {
  const git = join(repo, '.git');
  const registrations = join(git, 'worktrees');
  for (const dir of [git, registrations]) {
    const entry = lstatSync(dir, { throwIfNoEntry: false });
    if (!entry) return;
    if (!entry.isDirectory()) throw new WorktreeRemovalError('worktree_invalid');
  }
  let remaining = 1024;
  for await (const entry of await opendir(registrations)) {
    signal?.throwIfAborted();
    if (--remaining < 0) throw new WorktreeRemovalError('worktree_metadata_invalid');
    // A regular file cannot hold Git metadata. Directories with unreadable
    // backlinks and symlinks remain ambiguous even under a different name.
    if (entry.isFile() && entry.name !== basename(checkout)) continue;
    if (!entry.isDirectory()) throw new WorktreeRemovalError('worktree_metadata_invalid');
    const admin = join(registrations, entry.name);
    const target = await backlink(admin).catch(() => undefined);
    if (!target) throw new WorktreeRemovalError('worktree_metadata_invalid');
    // Also recognize the other mount namespace by the session-root suffix.
    if (
      target === join(checkout, '.git') ||
      target.endsWith('/' + join(basename(dirname(checkout)), basename(checkout), '.git'))
    )
      throw new WorktreeRemovalError('worktree_registered');
  }
}
