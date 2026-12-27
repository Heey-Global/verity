import { basename, dirname, join, relative } from 'node:path';

/** Every sandbox mounts its project's clone here, whatever the server calls it. */
const SANDBOX_CLONE_ROOT = '/work';

const below = (root: string, path: string) => path === root || path.startsWith(root + '/');

/**
 * Translate a normalized path that Git recorded inside a sandbox. Paths outside
 * the clone are returned unchanged: nothing here proves what they refer to.
 */
export function clonePath(root: string, path: string): string {
  return !below(root, path) && below(SANDBOX_CLONE_ROOT, path)
    ? join(root, relative(SANDBOX_CLONE_ROOT, path))
    : path;
}

const sandboxPath = (root: string, path: string) => join(SANDBOX_CLONE_ROOT, relative(root, path));

/** Whether a checkout's `.git` file names its registration, from either mount. */
export function matchesPointer(text: string, checkout: string, admin: string): boolean {
  const root = dirname(dirname(dirname(admin)));
  return [admin, relative(checkout, admin), sandboxPath(root, admin)].some(
    (target) => text === 'gitdir: ' + target,
  );
}

/** Whether a registration's `gitdir` names its checkout, from either mount. */
export function matchesBacklink(text: string, root: string, checkout: string): boolean {
  const pointer = join(checkout, '.git');
  return text === pointer || text === sandboxPath(root, pointer);
}

/**
 * Whether a registration that cannot be read may belong to a checkout. Git names
 * registrations after the checkout and appends a number when the name is taken.
 */
export function mayRegister(registration: string, checkout: string): boolean {
  const name = basename(checkout);
  return registration.startsWith(name) && /^\d*$/.test(registration.slice(name.length));
}
