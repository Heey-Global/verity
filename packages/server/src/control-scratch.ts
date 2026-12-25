import { lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { WorktreeRemovalError, checkoutPresent } from './worktree-removal.js';

// Control uses the server scratch provisioner when VERITY_REPO_DIR is empty.
// The standalone server uses the temporary root, embedded deployments use
// workspacesDir. Never move or remove an entry at a different root on retry.
export function formerControlScratchAbsent(path: string, current: string): boolean {
  const legacy = join(tmpdir(), 'verity-sessions');
  const name = basename(path);
  if (
    resolve(current) === legacy ||
    dirname(path) !== legacy ||
    path !== join(legacy, name) ||
    !/^agent-(?:[a-z0-9-]+-)?[a-f0-9]{8}$/.test(name)
  )
    return false;
  for (const root of [legacy, current]) {
    if (realpathSync(dirname(root)) !== resolve(dirname(root))) return false;
    const entry = lstatSync(root, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) return false;
    if (checkoutPresent(root, join(root, name))) return false;
  }
  return true;
}

// /work is a per-runner mount shared as a spelling by unrelated projects.
// Only a persisted server path identifies the Control clone.
export function controlCheckout(root: string, path: string) {
  const repoDir = join(root, 'verity-control');
  const worktreeRoot = join(repoDir, '.verity-sessions');
  if (dirname(path) !== worktreeRoot) return undefined;
  if (
    resolve(repoDir) !== repoDir ||
    realpathSync(repoDir) !== repoDir ||
    !/^agent-(?:[a-z0-9-]+-)?[a-f0-9]{8}$/.test(basename(path))
  )
    throw new WorktreeRemovalError('worktree_invalid');
  checkoutPresent(worktreeRoot, path);
  return { repoDir, worktreeRoot, strictRemoval: true };
}
