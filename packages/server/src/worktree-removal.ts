import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

type RemovalReason =
  | 'worktree_remove'
  | 'worktree_invalid'
  | 'worktree_permission'
  | 'worktree_locked'
  | 'worktree_clone_missing'
  | 'worktree_unregistered'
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
  const rel = relative(root, checkout);
  if (
    !rel ||
    rel.startsWith('..') ||
    dirname(resolve(checkout)) !== resolve(root) ||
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
