import { lstatSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { RETIRED_NAME } from './checkout-inventory.js';
import { PURGE_LIST } from './checkout-purge.js';
import { matchesBacklink, matchesPointer } from './checkout-paths.js';

const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false });

function control(path: string): string | undefined {
  const stat = entry(path);
  return stat?.isFile() && stat.size <= 4096 ? readFileSync(path, 'utf8').trim() : undefined;
}

/**
 * Undo retirements that a crash cut short. Between its first and last rename a
 * retirement leaves a registration or a `.git` file naming a path that is gone,
 * and restore refuses every backup taken in that state.
 *
 * Startup only: at any other time the retirement may still be running. No
 * checkout content is ever deleted here.
 */
export function restoreInterruptedRetirements(root: string): void {
  const sessions = join(root, '.verity-sessions');
  if (!entry(sessions)?.isDirectory()) return;
  for (const name of readdirSync(sessions)) {
    if (!RETIRED_NAME.test(name)) continue;
    try {
      restore(root, sessions, join(sessions, name));
    } catch {
      // One copy that cannot be repaired must not keep the others broken.
    }
  }
}

function restore(root: string, sessions: string, recovery: string): void {
  // The registration moves last, so its presence means the retirement finished.
  if (!entry(recovery)?.isDirectory() || entry(join(recovery, 'admin'))) return;
  const checkout = join(recovery, 'checkout');
  const discard = () => {
    rmSync(join(recovery, PURGE_LIST), { force: true });
    rmdirSync(recovery);
  };
  if (!entry(checkout)) return discard();
  const live = join(checkout, '.git');
  const parked = join(recovery, 'git-pointer');
  const detached = !!entry(parked);
  const pointer = control(detached ? parked : live);
  const name = basename(pointer ?? '');
  const original = join(sessions, name);
  const admin = join(root, '.git', 'worktrees', name);
  if (
    pointer &&
    matchesPointer(pointer, original, admin) &&
    entry(admin)?.isDirectory() &&
    matchesBacklink(control(join(admin, 'gitdir')) ?? '', root, original) &&
    !entry(original)
  ) {
    if (detached) renameSync(parked, live);
    renameSync(checkout, original);
    discard();
  } else if (!detached && entry(live)) {
    // Its registration or its place is taken. Keep the files, drop the claim.
    renameSync(live, parked);
  }
}
