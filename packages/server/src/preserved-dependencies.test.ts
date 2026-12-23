import { execFileSync } from 'node:child_process';
import { watch } from 'node:fs';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { digest } from './dependency-sharing.js';
import {
  compareDependencyTrees,
  dependencyTreeMount,
  reclaimPreservedDependencies,
} from './preserved-dependencies.js';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, watch: vi.fn(actual.watch) };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, lstat: vi.fn(actual.lstat), readFile: vi.fn(actual.readFile) };
});

vi.mock('./dependency-sharing.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./dependency-sharing.js')>();
  return { ...actual, digest: vi.fn(actual.digest) };
});

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'preserved-deps-'));
  roots.push(root);
  const gitDir = join(root, '.git', 'worktrees', 'session');
  const identity = 'a'.repeat(64);
  const copy = join(
    gitDir,
    'verity-dependencies-preserved',
    '11111111-1111-4111-8111-111111111111',
  );
  const central = join(root, '.git', 'verity-dependencies', identity, 'node_modules');
  for (const tree of [copy, central]) {
    await mkdir(join(tree, 'package'), { recursive: true });
    await writeFile(join(tree, 'package', 'file.js'), 'baseline');
    await writeFile(join(tree, '.verity-install.json'), JSON.stringify({ identity }));
  }
  const signal = new AbortController().signal;
  const report = { blockers: [], comparedDependencyBytes: 0, dependenciesRemoved: [] };
  const reclaim = () =>
    reclaimPreservedDependencies(root, gitDir, report, signal, Date.now(), false);
  return { copy, central, signal, report, reclaim };
}

it('reclaims a preserved copy with extra root tool caches and keeps active comparison strict', async () => {
  const f = await fixture();
  await mkdir(join(f.copy, '.vite'));
  await writeFile(join(f.copy, '.vite', 'generated'), 'cache');
  await mkdir(join(f.central, '.cache'));
  await expect(compareDependencyTrees(f.copy, f.central, f.signal)).rejects.toThrow(
    'entries differ',
  );
  await f.reclaim();
  expect(f.report.blockers).toEqual([]);
  expect(f.report.dependenciesRemoved).toEqual([f.copy]);
  await expect(readFile(join(f.copy, 'package', 'file.js'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

it.each([
  'edited package',
  'added entry',
  'removed entry',
  'cache symlink',
  'directory named like an npm receipt',
  'edited npm receipt',
  'directory permissions',
])('keeps a preserved copy with an extra cache and a genuine difference (%s)', async (change) => {
  const f = await fixture();
  await mkdir(join(f.copy, '.vite'));
  if (change === 'edited package') await writeFile(join(f.copy, 'package', 'file.js'), 'modified');
  if (change === 'added entry') await mkdir(join(f.copy, 'package', '.cache'));
  if (change === 'removed entry') await rm(join(f.copy, 'package', 'file.js'));
  if (change === 'cache symlink') await symlink('package', join(f.copy, '.vitest-cache'));
  if (change === 'directory permissions') {
    await chmod(f.central, 0o755);
    await chmod(f.copy, 0o700);
  }
  if (change === 'edited npm receipt') {
    await writeFile(join(f.central, '.package-lock.json'), '{"local":false}');
    await writeFile(join(f.copy, '.package-lock.json'), '{"local":true}');
  }
  if (change === 'directory named like an npm receipt') {
    await writeFile(join(f.central, '.package-lock.json'), '{}');
    await mkdir(join(f.copy, '.package-lock.json'));
    await writeFile(join(f.copy, '.package-lock.json', 'local.js'), 'local code');
  }
  await f.reclaim();
  expect(f.report.dependenciesRemoved).toEqual([]);
  expect(f.report.blockers).toEqual([
    {
      path: f.copy,
      reason: expect.stringMatching(
        /^Dependency (has local edits|directory (entries|permissions) differ)/u,
      ),
    },
  ]);
});

it('retains a retargeted dependency command link', async () => {
  const f = await fixture();
  for (const tree of [f.central, f.copy]) await mkdir(join(tree, '.bin'));
  await symlink('../package/file.js', join(f.central, '.bin', 'example'));
  await symlink('../package/local.js', join(f.copy, '.bin', 'example'));
  await f.reclaim();
  expect(f.report.dependenciesRemoved).toEqual([]);
  expect(f.report.blockers).toEqual([{ path: f.copy, reason: 'Dependency link differs' }]);
});

it('retains an ordinary link retargeted after the recorded placement', async () => {
  const f = await fixture();
  await symlink('package/file.js', join(f.central, 'package-link'));
  const root = await lstat(f.copy, { bigint: true });
  const activation = {
    key: `${root.dev}:${root.ino}`,
    below: String(root.ctimeNs),
    identity: 'a'.repeat(64),
    treePath: 'node_modules',
  };
  const evidence = dirname(f.copy) + '-activation';
  await mkdir(evidence);
  await writeFile(join(evidence, basename(f.copy) + '.json'), JSON.stringify(activation));
  await symlink('package/local.js', join(f.copy, 'package-link'));
  await f.reclaim();
  expect(f.report.dependenciesRemoved).toEqual([]);
  expect(f.report.blockers).toEqual([{ path: f.copy, reason: 'Dependency link differs' }]);
});

it('retains a package file changed after hashing while the copy is compared', async () => {
  const f = await fixture();
  const file = join(f.copy, 'package', 'file.js');
  const actual =
    await vi.importActual<typeof import('./dependency-sharing.js')>('./dependency-sharing.js');
  vi.mocked(digest).mockImplementation(async (path, signal) => {
    const hash = await actual.digest(path, signal);
    if (path === file) await writeFile(file, 'local patch after hashing');
    return hash;
  });
  try {
    await f.reclaim();
    expect(f.report.dependenciesRemoved).toEqual([]);
    expect(f.report.blockers).toEqual([
      { path: f.copy, reason: 'Dependency entry changed during comparison' },
    ]);
    await expect(readFile(file, 'utf8')).resolves.toBe('local patch after hashing');
  } finally {
    vi.mocked(digest).mockImplementation(actual.digest);
  }
});

it('retains a file added at the recovery root during final validation', async () => {
  const f = await fixture();
  const file = join(f.copy, 'package', 'file.js');
  const added = join(f.copy, 'extra.js');
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  let visits = 0;
  vi.mocked(lstat).mockImplementation(async (path, options) => {
    const stat = await actual.lstat(path, options);
    if (path === file && ++visits === 2) await writeFile(added, 'late local file');
    return stat;
  });
  try {
    await f.reclaim();
    expect(f.report.dependenciesRemoved).toEqual([]);
    expect(f.report.blockers).toEqual([
      { path: f.copy, reason: 'Dependency entry changed during comparison' },
    ]);
    await expect(readFile(added, 'utf8')).resolves.toBe('late local file');
  } finally {
    vi.mocked(lstat).mockImplementation(actual.lstat);
  }
});

it.each([false, true])(
  'retains a shared-inode edit at the inventory timestamp (restore read-only: %s)',
  async (restoreReadOnly) => {
    const f = await fixture();
    // Keep the write distinguishable from inventory creation on coarse clocks.
    await utimes(join(f.central, '.verity-install.json'), 1, 1);
    const file = join(f.copy, 'package', 'file.js');
    await rm(file);
    await link(join(f.central, 'package', 'file.js'), file);
    await chmod(file, 0o644);
    await writeFile(file, 'local patch through the shared inode');
    const inventoryTime = new Date('2026-01-01T00:00:00Z');
    await utimes(join(f.central, '.verity-install.json'), inventoryTime, inventoryTime);
    await utimes(file, inventoryTime, inventoryTime);
    if (restoreReadOnly) await chmod(file, 0o444);
    await f.reclaim();
    expect(f.report.dependenciesRemoved).toEqual([]);
    expect(f.report.blockers).toEqual([
      {
        path: f.copy,
        reason: 'Dependency shares a file that may have changed since central installation',
      },
    ]);
    await expect(readFile(file, 'utf8')).resolves.toBe('local patch through the shared inode');
  },
);

it.each([false, true])(
  'retains a late edit to an already revalidated file (watch quota exhausted: %s)',
  async (exhausted) => {
    const f = await fixture();
    const file = join(f.copy, 'package', 'file.js');
    const tail = join(f.copy, 'package', 'tail.js');
    await writeFile(tail, 'second file');
    await writeFile(join(f.central, 'package', 'tail.js'), 'second file');
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let visits = 0;
    if (exhausted)
      vi.mocked(watch).mockImplementationOnce(() => {
        throw Object.assign(new Error('watch quota exhausted'), { code: 'ENOSPC' });
      });
    vi.mocked(lstat).mockImplementation(async (path, options) => {
      const stat = await actual.lstat(path, options);
      if (path === tail && ++visits === 2) await writeFile(file, 'late local edit');
      return stat;
    });
    try {
      await f.reclaim();
      expect(f.report.dependenciesRemoved).toEqual([]);
      expect(f.report.blockers).toEqual([
        { path: f.copy, reason: 'Dependency entry changed during comparison' },
      ]);
      await expect(readFile(file, 'utf8')).resolves.toBe('late local edit');
    } finally {
      vi.mocked(lstat).mockImplementation(actual.lstat);
    }
  },
);

it.skipIf(process.platform !== 'linux')(
  'rechecks ignored caches for mounts immediately before removal',
  async () => {
    const f = await fixture();
    const file = join(f.copy, 'package', 'file.js');
    const mount = join(f.copy, '.cache', 'bind');
    await mkdir(mount, { recursive: true });
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let visits = 0;
    let attached = false;
    vi.mocked(lstat).mockImplementation(async (path, options) => {
      const stat = await actual.lstat(path, options);
      if (path === file && ++visits === 2) attached = true;
      return stat;
    });
    vi.mocked(readFile).mockImplementation(async (path, options) => {
      if (path === '/proc/self/mountinfo' && attached)
        return `45 22 0:42 / ${mount} rw - tmpfs tmpfs rw`;
      return actual.readFile(path, options);
    });
    try {
      await f.reclaim();
      expect(f.report.dependenciesRemoved).toEqual([]);
      expect(f.report.blockers).toEqual([
        { path: f.copy, reason: 'Dependency tree contains a mount: ' + mount },
      ]);
    } finally {
      vi.mocked(lstat).mockImplementation(actual.lstat);
      vi.mocked(readFile).mockImplementation(actual.readFile);
    }
  },
);

it('uses a workspace recovery reference to release an unchanged copy and its inventory', async () => {
  const f = await fixture();
  const treePath = 'packages/source/node_modules';
  const centralWorkspace = join(dirname(f.central), treePath);
  await mkdir(join(centralWorkspace, 'package'), { recursive: true });
  await writeFile(join(centralWorkspace, 'package', 'file.js'), 'baseline');
  await rm(join(f.copy, '.verity-install.json'));
  await mkdir(join(f.copy, '.vite'));
  const directory = dirname(f.copy) + '-activation';
  await mkdir(directory);
  const marker = join(directory, basename(f.copy) + '.json');
  await writeFile(marker, JSON.stringify({ identity: 'a'.repeat(64), treePath }));
  await f.reclaim();
  expect(f.report.blockers).toEqual([]);
  expect(f.report.dependenciesRemoved).toEqual([f.copy]);
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
});

/** The project root's own installation, identical to the fixture's package content. */
async function rootInstallation(f: Awaited<ReturnType<typeof fixture>>, content = 'baseline') {
  const modules = join(dirname(dirname(dirname(dirname(dirname(f.copy))))), 'node_modules');
  await mkdir(join(modules, 'package'), { recursive: true });
  await writeFile(join(modules, 'package', 'file.js'), content);
  return modules;
}

it('releases a receipt-less copy identical to the root installation', async () => {
  const f = await fixture();
  await rm(join(f.copy, '.verity-install.json'));
  await rm(dirname(f.central), { recursive: true });
  await rootInstallation(f);
  await f.reclaim();
  expect(f.report.blockers).toEqual([]);
  expect(f.report.dependenciesRemoved).toEqual([f.copy]);
});

it('releases a receipt-less copy identical to a sealed central inventory', async () => {
  const f = await fixture();
  await rm(join(f.copy, '.verity-install.json'));
  await rootInstallation(f, 'a different root installation');
  await f.reclaim();
  expect(f.report.blockers).toEqual([]);
  expect(f.report.dependenciesRemoved).toEqual([f.copy]);
});

it('holds a receipt-less copy that matches no reference by name', async () => {
  const f = await fixture();
  await rm(join(f.copy, '.verity-install.json'));
  await writeFile(join(f.copy, 'package', 'file.js'), 'local patch');
  await rootInstallation(f);
  await f.reclaim();
  expect(f.report.dependenciesRemoved).toEqual([]);
  expect(f.report.blockers).toEqual([
    {
      path: f.copy,
      reason:
        'Preserved dependencies have no installation receipt and match no reference; removal log unavailable, retained',
    },
  ]);
  expect(await readFile(join(f.copy, 'package', 'file.js'), 'utf8')).toBe('local patch');
});

it('compares only the newest sealed inventories with a receipt-less copy', async () => {
  const f = await fixture();
  await rm(join(f.copy, '.verity-install.json'));
  const old = new Date(Date.now() - 86_400_000);
  await utimes(join(f.central, '.verity-install.json'), old, old);
  for (let i = 0; i < 8; i++) {
    const identity = String(i).repeat(64);
    const modules = join(dirname(dirname(f.central)), identity, 'node_modules');
    await mkdir(join(modules, 'package'), { recursive: true });
    await writeFile(join(modules, 'package', 'file.js'), 'another version');
    await writeFile(join(modules, '.verity-install.json'), JSON.stringify({ identity }));
  }
  await f.reclaim();
  expect(f.report.dependenciesRemoved).toEqual([]);
  expect(f.report.blockers).toEqual([
    {
      path: f.copy,
      reason:
        'Preserved dependencies have no installation receipt and match no reference; removal log unavailable, retained',
    },
  ]);
});

it('falls back to the root installation when the receipted inventory is gone', async () => {
  const f = await fixture();
  await rm(dirname(f.central), { recursive: true });
  await rootInstallation(f);
  await f.reclaim();
  expect(f.report.blockers).toEqual([]);
  expect(f.report.dependenciesRemoved).toEqual([f.copy]);
});

it.each([false, true])(
  'holds a copy by name when its inventory and the root installation are gone (nested=%s)',
  async (nested) => {
    const f = await fixture();
    if (nested) {
      // The sidecar's workspace tree remains while the inventory's own tree is gone.
      const treePath = 'packages/source/node_modules';
      await mkdir(join(dirname(f.central), treePath), { recursive: true });
      await rm(join(f.copy, '.verity-install.json'));
      const directory = dirname(f.copy) + '-activation';
      await mkdir(directory);
      await writeFile(
        join(directory, basename(f.copy) + '.json'),
        JSON.stringify({ identity: 'a'.repeat(64), treePath }),
      );
    }
    await rm(f.central, { recursive: true });
    await f.reclaim();
    expect(f.report.dependenciesRemoved).toEqual([]);
    expect(f.report.blockers).toEqual([
      {
        path: f.copy,
        reason:
          'Central installation for preserved dependencies is unavailable and no other reference matches; removal log unavailable, retained',
      },
    ]);
    expect(await readFile(join(f.copy, 'package', 'file.js'), 'utf8')).toBe('baseline');
  },
);

it('records successful collection when the diagnostic marker cannot be removed', async () => {
  const f = await fixture();
  const marker = join(dirname(f.copy) + '-activation', basename(f.copy) + '.json');
  await mkdir(marker, { recursive: true });
  await f.reclaim();
  expect(f.report.dependenciesRemoved).toEqual([f.copy]);
  expect(f.report.blockers).toEqual([]);
});

it('can reclaim an unchanged copy when the watcher quota is exhausted', async () => {
  const f = await fixture();
  vi.mocked(watch).mockImplementationOnce(() => {
    throw Object.assign(new Error('watch quota exhausted'), { code: 'ENOSPC' });
  });
  await f.reclaim();
  expect(f.report.dependenciesRemoved).toEqual([f.copy]);
  expect(f.report.blockers).toEqual([]);
});

it('keeps the tool cache names in sync with the agent activation check', async () => {
  const sources = await Promise.all([
    readFile('agent-seed/bin/verity-dependency-storage.mjs', 'utf8'),
    readFile('packages/server/src/preserved-dependencies.ts', 'utf8'),
  ]);
  const lists = sources.map((source) => {
    const declaration = /const DEPENDENCY_CACHE_DIRECTORIES = \[([^\]]+)\]/u.exec(source);
    expect(declaration).not.toBeNull();
    return declaration?.[1]?.match(/'[^']+'/gu);
  });
  expect(lists[0]).toEqual(lists[1]);
});

it('identifies nested bind mounts without confusing neighboring recovery trees', () => {
  const tree = '/workspace/recovery copy';
  const neighbor = String.raw`45 22 0:42 / /workspace/recovery\040copy-other rw - tmpfs tmpfs rw`;
  const nested = String.raw`46 22 0:42 /cache /workspace/recovery\040copy/.vite/bind rw - tmpfs tmpfs rw`;
  const input = [neighbor, neighbor + '\n' + nested];
  const expected = [undefined, tree + '/.vite/bind'];
  expect(input.map((mountinfo) => dependencyTreeMount(tree, mountinfo))).toEqual(expected);
  const fromAgent = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { dependencyTreeMount } from './agent-seed/bin/verity-dependency-storage.mjs';
       const [tree, mountinfo] = JSON.parse(process.argv[1]);
       console.log(JSON.stringify(mountinfo.map((entry) => dependencyTreeMount(tree, entry))));`,
      JSON.stringify([tree, input]),
    ],
    { encoding: 'utf8' },
  );
  expect(JSON.parse(fromAgent)).toEqual([null, expected[1]]);
});

it.skipIf(process.platform !== 'linux')(
  'looks up mount targets through a symlinked workspace parent',
  async () => {
    const f = await fixture();
    const actual = join(dirname(f.copy), 'workspace');
    const alias = join(dirname(f.copy), 'alias');
    await mkdir(join(actual, 'node_modules'), { recursive: true });
    await symlink(actual, alias);
    const target = join(actual, 'node_modules', '.cache');
    const result = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import fs from 'node:fs';
       import { syncBuiltinESMExports } from 'node:module';
       const [tree, mountinfo] = JSON.parse(process.argv[1]);
       const readFile = fs.readFileSync;
       fs.readFileSync = (path, ...args) =>
         path === '/proc/self/mountinfo' ? mountinfo : readFile(path, ...args);
       syncBuiltinESMExports();
       const { assertNoDependencyMounts } = await import('./agent-seed/bin/verity-dependency-storage.mjs');
       try { assertNoDependencyMounts(tree); }
       catch (error) { console.log(error.message); }`,
        JSON.stringify([join(alias, 'node_modules'), `45 22 0:42 / ${target} rw - tmpfs tmpfs rw`]),
      ],
      { encoding: 'utf8' },
    );
    expect(result.trim()).toBe('Dependency tree contains a mount: ' + target);
  },
);

it('refuses inventory rotation through a symlinked activation evidence directory', async () => {
  const f = await fixture();
  const evidence = dirname(f.copy) + '-activation';
  await symlink(dirname(f.copy), evidence);
  const result = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { protectedDependencyIdentities } from './agent-seed/bin/verity-dependency-storage.mjs';
       try { protectedDependencyIdentities(process.argv[1]); }
       catch (error) { console.log(error.message); }`,
      dirname(dirname(dirname(dirname(f.copy)))),
    ],
    { encoding: 'utf8' },
  );
  expect(result.trim()).toContain(`Cannot inspect recovery copies in ${f.copy}`);
});
