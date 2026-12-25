import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

// Recovery copies stay beside the checkouts they came from, where Git, builds and
// backups already treat the directory as Verity's. They are not checkouts.
export const RETIRED_PREFIX = '.retired-';
export const RETIRED_NAME = /^\.retired-[A-Za-z0-9]{6}$/;

export interface InventoryBudget {
  remaining: number;
  deadline: number;
  incomplete: boolean;
}

async function* entries(path: string, budget: InventoryBudget) {
  try {
    // Check components before realpath: a dangling link also yields ENOENT.
    for (const dir of [dirname(dirname(path)), dirname(path), path]) {
      if (!(await lstat(dir)).isDirectory()) throw new Error('alias');
    }
    if ((await realpath(path)) !== path) throw new Error('alias');
    for await (const entry of await opendir(path)) {
      if (--budget.remaining < 0 || Date.now() >= budget.deadline) {
        budget.incomplete = true;
        return;
      }
      if (!entry.isDirectory()) {
        budget.incomplete = true;
        continue;
      }
      yield entry.name;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') budget.incomplete = true;
  }
}

export async function backlink(admin: string) {
  const file = await open(
    join(admin, 'gitdir'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 4096) return;
    const buffer = Buffer.alloc(4097);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead !== stat.size) return;
    const value = buffer.toString('utf8', 0, bytesRead).replace(/\r?\n$/, '');
    if (!value || /[\0\r\n]/.test(value)) return;
    return resolve(admin, value);
  } finally {
    await file.close();
  }
}

export async function inspectClone(root: string, budget: InventoryBudget) {
  const base = join(root, '.verity-sessions');
  const paths = new Map<string, number>();
  const registrations = new Map<string, boolean | null>();
  const unmatched: { name: string; locked: boolean | null }[] = [];
  const local: InventoryBudget = { ...budget, incomplete: false };
  // The clone is required. Its session and registration directories are optional.
  try {
    if (!(await lstat(root)).isDirectory() || (await realpath(root)) !== root)
      throw new Error('invalid clone');
  } catch {
    budget.incomplete = true;
    return { paths, registrations, unmatched, incomplete: true };
  }
  for await (const name of entries(base, local)) {
    if (RETIRED_NAME.test(name)) continue;
    const path = join(base, name);
    const stat = await lstat(path).catch(() => undefined);
    if (!stat?.isDirectory()) {
      local.incomplete = true;
      continue;
    }
    paths.set(path, Math.floor(stat.mtimeMs));
  }
  // Secondary clones live in hashed session/repository slots. Stop at
  // the slot directory, even when its owner cannot be established.
  const modules = join(root, '.verity-repositories');
  const slot = /^[a-f0-9]{20}$/;
  for await (const session of entries(modules, local)) {
    if (!slot.test(session)) {
      local.incomplete = true;
      continue;
    }
    const parent = join(modules, session);
    for await (const repo of entries(parent, local)) {
      if (!slot.test(repo)) {
        local.incomplete = true;
        continue;
      }
      const path = join(parent, repo);
      const stat = await lstat(path).catch(() => undefined);
      if (!stat?.isDirectory()) {
        local.incomplete = true;
        continue;
      }
      paths.set(path, Math.floor(stat.mtimeMs));
    }
  }
  const git = join(root, '.git', 'worktrees');
  for await (const name of entries(git, local)) {
    const admin = join(git, name);
    try {
      if ((await realpath(admin)) !== admin) throw new Error('alias');
      const target = await backlink(admin);
      const locked = await lstat(join(admin, 'locked')).then(
        () => true,
        (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? false : null),
      );
      if (locked === null) local.incomplete = true;
      if (!target || basename(target) !== '.git' || dirname(dirname(target)) !== base) {
        // Never assign a foreign mount by matching a leaf name.
        local.incomplete = true;
        unmatched.push({ name, locked });
        continue;
      }
      const path = dirname(target);
      if (!paths.has(path)) unmatched.push({ name, locked });
      if (registrations.has(path)) {
        local.incomplete = true;
        registrations.set(path, null);
      } else registrations.set(path, locked);
    } catch {
      local.incomplete = true;
      unmatched.push({ name, locked: null });
    }
  }
  budget.remaining = local.remaining;
  budget.incomplete ||= local.incomplete;
  return { paths, registrations, unmatched, incomplete: local.incomplete };
}
