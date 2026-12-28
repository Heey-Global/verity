import type { Dirent } from 'node:fs';
import { lstat, opendir, readlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { RETIRED_NAME } from './checkout-inventory.js';
import { clonePath } from './checkout-paths.js';
import { REGENERABLE_DIRECTORIES } from './session-storage-usage.js';

/**
 * How many folders below a checkout a package can lie, as in `apps/mobile`.
 * Every level multiplies the cost, and the walk covers every checkout of a clone.
 */
export const PACKAGE_DEPTH = 2;

/** A `node_modules` link: the checkout it lies in, and what it points to. */
export interface PackageLink {
  owner: string;
  target: string;
}

/** The folder vanished, or is none. Any other failure must not pass as "no link". */
function absent(error: unknown): boolean {
  return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
}

async function folders(path: string): Promise<Dirent[]> {
  const found: Dirent[] = [];
  try {
    for await (const entry of await opendir(path)) if (entry.isDirectory()) found.push(entry);
  } catch (error) {
    if (!absent(error)) throw error;
  }
  return found;
}

/** The clone itself, its session checkouts and the repositories opened in sessions. */
async function checkouts(root: string): Promise<string[]> {
  const found = [root];
  const sessions = join(root, '.verity-sessions');
  for (const entry of await folders(sessions))
    if (!RETIRED_NAME.test(entry.name)) found.push(join(sessions, entry.name));
  const repositories = join(root, '.verity-repositories');
  for (const session of await folders(repositories))
    for (const entry of await folders(join(repositories, session.name)))
      found.push(join(repositories, session.name, entry.name));
  return found;
}

/**
 * List the `node_modules` links in every checkout of a clone, down to `depth`
 * folders. Build output is skipped, except that tools put links and whole
 * checkouts into `.cache`.
 */
export async function packageLinks(
  root: string,
  depth: number,
  signal: AbortSignal,
): Promise<PackageLink[]> {
  const links: PackageLink[] = [];
  const pending = (await checkouts(root)).map((path) => ({ path, owner: path, level: 0 }));
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    signal.throwIfAborted();
    const { path, owner, level } = next;
    const target = await readlink(join(path, 'node_modules')).catch((error: unknown) => {
      // `EINVAL`: packages of its own.
      if (absent(error) || (error as NodeJS.ErrnoException).code === 'EINVAL') return undefined;
      throw error;
    });
    if (target !== undefined) links.push({ owner, target: clonePath(root, resolve(path, target)) });
    if (depth === 0) continue;
    for (const { name } of await folders(path)) {
      const child = join(path, name);
      if (name === '.cache') {
        pending.push({ path: child, owner, level: depth });
        for (const entry of await folders(child)) {
          const cached = join(child, entry.name);
          const checkout = await lstat(join(cached, '.git')).then(
            () => true,
            (error: unknown) => {
              if (absent(error)) return false;
              throw error;
            },
          );
          pending.push({ path: cached, owner, level: checkout ? 0 : depth });
        }
      } else if (
        level < depth &&
        name !== '.git' &&
        !REGENERABLE_DIRECTORIES.has(name) &&
        // Verity's own folders; the checkouts in them are listed above.
        !(path === root && name.startsWith('.verity-'))
      )
        pending.push({ path: child, owner, level: level + 1 });
    }
  }
  return links;
}

/** Whether a checkout other than `path` itself uses packages in `path`. */
export function linkedInto(links: PackageLink[], path: string): boolean {
  return links.some(
    ({ owner, target }) => owner !== path && (target === path || target.startsWith(path + '/')),
  );
}
