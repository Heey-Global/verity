import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { env, fixture, helper } from './dependency-fixture.js';

const copyIds = (directory: string) =>
  readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

function installation() {
  const f = fixture();
  const gitDir = join(f.root, '.git', 'worktrees', 'test');
  const preserved = join(gitDir, 'verity-dependencies-preserved');
  const central = join(f.root, '.git', 'verity-dependencies');
  const modules = join(f.worktree, 'node_modules');
  const prepare = (
    version: string,
    workspace: boolean | 'two' = false,
    extraEnv: NodeJS.ProcessEnv = {},
  ) => {
    const packages = {
      'node_modules/private': { version },
      ...(workspace
        ? {
            'packages/source': { name: 'source' },
            'node_modules/source': { link: true, resolved: 'packages/source' },
            'packages/source/node_modules/nested': { version },
          }
        : {}),
      ...(workspace === 'two'
        ? {
            'packages/second': { name: 'second' },
            'node_modules/second': { link: true, resolved: 'packages/second' },
            'packages/second/node_modules/nested': { version },
          }
        : {}),
    };
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({ lockfileVersion: 3, packages }),
    );
    return f.run('install', extraEnv);
  };
  const install = (version: string, workspace: boolean | 'two' = false) => {
    const result = prepare(version, workspace);
    expect(result.status, result.stderr).toBe(0);
  };
  return { ...f, preserved, central, modules, install, prepare };
}

describe('dependency recovery', () => {
  it('discards an old activation containing only extra tool caches', () => {
    const f = installation();
    f.install('1.0.0');
    mkdirSync(join(f.modules, '.vite-temp'));
    writeFileSync(join(f.modules, '.vite-temp', 'cache.js'), 'generated');
    f.install('2.0.0');
    expect(copyIds(f.preserved)).toEqual([]);
  });

  it.each([
    'edit',
    'add',
    'remove',
    'remove link',
    'cache symlink',
    'nested cache',
    'root permissions',
  ])('preserves a package change (%s) even with extra caches', (change) => {
    const f = installation();
    f.install('1.0.0');
    mkdirSync(join(f.modules, '.vitest-cache'));
    const file = join(f.modules, 'private', 'cli.js');
    if (change === 'edit') writeFileSync(file, 'local patch');
    if (change === 'add') writeFileSync(join(f.modules, 'private', 'local.js'), 'local patch');
    if (change === 'remove') rmSync(file);
    if (change === 'remove link') rmSync(join(f.modules, '.bin', 'private'));
    if (change === 'cache symlink') symlinkSync('private', join(f.modules, '.vite'));
    if (change === 'nested cache') mkdirSync(join(f.modules, 'private', '.cache'));
    if (change === 'root permissions')
      chmodSync(f.modules, (statSync(f.modules).mode ^ 0o020) & 0o777);
    f.install('2.0.0');
    const [id] = copyIds(f.preserved);
    expect(id).toBeDefined();
    const listing = f.run('recovery');
    expect(listing.status, listing.stderr).toBe(0);
    expect(listing.stdout).toMatch(
      new RegExp(id + ': \\d+ allocated bytes; package changes detected'),
    );
  });

  it('keeps the central reference for a preserved copy in another worktree', () => {
    const f = installation();
    f.install('1.0.0');
    const first = readdirSync(f.central).find((name) => /^[a-f0-9]{64}$/u.test(name))!;
    utimesSync(join(f.central, first, 'receipt.json'), new Date(1000), new Date(1000));
    f.install('2.0.0');
    f.sibling();
    const siblingRecovery = join(
      f.root,
      '.git',
      'worktrees',
      'sibling',
      'verity-dependencies-preserved',
    );
    mkdirSync(f.preserved, { recursive: true });
    symlinkSync(f.preserved, siblingRecovery);
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '3.0.0' } },
      }),
    );
    const rejected = f.run('install');
    expect(rejected.status).toBe(1);
    expect(rejected.stderr).toContain(`Cannot inspect recovery copies in ${siblingRecovery}`);
    expect(existsSync(join(f.central, first))).toBe(true);
    rmSync(siblingRecovery);
    const held = join(siblingRecovery, '11111111-1111-4111-8111-111111111111');
    mkdirSync(held, { recursive: true });
    writeFileSync(join(held, '.verity-install.json'), JSON.stringify({ identity: first }));
    const inaccessible = join(held, '..', '33333333-3333-4333-8333-333333333333');
    mkdirSync(inaccessible);
    const receipt = join(inaccessible, '.verity-install.json');
    writeFileSync(receipt, '{}');
    if (process.getuid?.() !== 0) {
      chmodSync(receipt, 0);
      const unreadable = f.run('install');
      expect(unreadable.status).toBe(1);
      expect(unreadable.stderr).toContain(`Cannot inspect recovery copies in ${inaccessible}`);
      expect(existsSync(join(f.central, first))).toBe(true);
      chmodSync(receipt, 0o600);
    }
    f.install('3.0.0');
    expect(existsSync(join(f.central, first))).toBe(true);
    expect(readdirSync(f.central).filter((name) => /^[a-f0-9]{64}$/u.test(name))).toHaveLength(3);
    rmSync(held, { recursive: true });
    f.install('4.0.0');
    expect(existsSync(join(f.central, first))).toBe(false);
  });

  it('retains the inventory for a workspace dropped from the lockfile', () => {
    const f = installation();
    const workspace = join(f.worktree, 'packages', 'source');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'package.json'), '{"name":"source"}');
    f.install('1.0.0', true);
    const first = readdirSync(f.central).find((name) => /^[a-f0-9]{64}$/u.test(name))!;
    utimesSync(join(f.central, first, 'receipt.json'), new Date(1000), new Date(1000));
    writeFileSync(join(workspace, 'node_modules', 'nested', 'patch.js'), 'local patch');
    f.install('2.0.0');
    f.install('3.0.0');
    f.install('4.0.0');
    expect(existsSync(join(f.central, first))).toBe(true);
    expect(readFileSync(join(workspace, 'node_modules', 'nested', 'patch.js'), 'utf8')).toBe(
      'local patch',
    );
    rmSync(join(workspace, 'node_modules'), { recursive: true });
    f.install('5.0.0');
    f.install('6.0.0');
    expect(existsSync(join(f.central, first))).toBe(false);
  }, 200_000);

  it('retains the inventory for an edited workspace tree with no root receipt', () => {
    const f = installation();
    const workspace = join(f.worktree, 'packages', 'source');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'package.json'), '{"name":"source"}');
    f.install('1.0.0', true);
    const first = readdirSync(f.central).find((name) => /^[a-f0-9]{64}$/u.test(name))!;
    utimesSync(join(f.central, first, 'receipt.json'), new Date(1000), new Date(1000));
    writeFileSync(join(workspace, 'node_modules', 'nested', 'patch.js'), 'local patch');
    f.install('2.0.0', true);
    const [copy] = copyIds(f.preserved);
    expect(existsSync(join(f.preserved, copy!, 'nested', 'patch.js'))).toBe(true);
    expect(existsSync(join(f.preserved, copy!, '.verity-install.json'))).toBe(false);
    symlinkSync('missing', join(f.preserved, copy!, '.verity-install.json'));
    const sibling = f.sibling();
    const siblingSource = join(sibling, 'packages', 'source');
    mkdirSync(siblingSource, { recursive: true });
    writeFileSync(join(siblingSource, 'package.json'), '{"name":"source"}');
    const lockfile = join(f.worktree, 'package-lock.json');
    const lock = readFileSync(lockfile, 'utf8').replaceAll('2.0.0', '3.0.0');
    writeFileSync(join(sibling, 'package-lock.json'), lock);
    const rotated = spawnSync(process.execPath, [helper, 'install'], {
      cwd: sibling,
      env: { ...env, PATH: `${join(f.root, 'bin')}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    expect(rotated.status, rotated.stderr).toBe(0);
    expect(existsSync(join(f.central, first))).toBe(true);
  });

  it('retains an edit written to the old tree after it was moved out of the way', () => {
    const f = installation();
    f.install('1.0.0');
    const injection = join(f.root, 'bin', 'edit-during-activation.mjs');
    writeFileSync(
      injection,
      `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, relative } from 'node:path';
if (process.argv[1] === ${JSON.stringify(helper)}) {
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    rename(from, to);
    if (to !== ${JSON.stringify(f.modules)}) return;
    const recovery = ${JSON.stringify(f.preserved)};
    const [copy] = fs.readdirSync(recovery);
    fs.writeFileSync(join(recovery, copy, 'private', 'patch.js'), 'late local edit');
  };
  syncBuiltinESMExports();
}
`,
    );
    const result = f.prepare('2.0.0', false, {
      NODE_OPTIONS: '--import=' + pathToFileURL(injection).href,
    });
    expect(result.status, result.stderr).toBe(0);
    const [copy] = copyIds(f.preserved);
    expect(copy).toBeDefined();
    expect(readFileSync(join(f.preserved, copy!, 'private', 'patch.js'), 'utf8')).toBe(
      'late local edit',
    );
  });

  it('identifies an unreadable active receipt without recording a shared failure', () => {
    const f = installation();
    f.install('1.0.0');
    f.install('2.0.0');
    const receipt = join(f.modules, '.verity-install.json');
    const validReceipt = readFileSync(receipt, 'utf8');
    rmSync(join(f.root, '.git', 'worktrees', 'test', 'verity-dependencies-activation.json'));
    rmSync(receipt);
    symlinkSync('missing', receipt);
    const blocked = f.prepare('3.0.0');
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toContain(`Cannot read the active dependency receipt at ${receipt}`);
    expect(existsSync(join(f.modules, 'private', 'package.json'))).toBe(true);
    expect(readdirSync(f.central).some((name) => name.endsWith('.failed.json'))).toBe(false);
    rmSync(receipt);
    writeFileSync(receipt, validReceipt);
    f.install('3.0.0');
  });

  it('retains a withdrawn legacy activation for content comparison', () => {
    const f = installation();
    f.install('1.0.0');
    const gitDir = join(f.root, '.git', 'worktrees', 'test');
    const marker = join(gitDir, 'verity-dependencies-activation.json');
    const legacy = JSON.parse(readFileSync(marker, 'utf8'));
    const files = readdirSync(f.modules, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return relative(f.modules, path) + '\0' + lstatSync(path, { bigint: true }).ino;
      });
    legacy.version = 2;
    legacy.trees.node_modules.files = createHash('sha256')
      .update(files.sort().join('\n'))
      .digest('hex');
    writeFileSync(marker, JSON.stringify(legacy));
    f.install('2.0.0');
    expect(copyIds(f.preserved)).toHaveLength(1);
  });

  it('refuses to withdraw an unchanged tree into a symlinked recovery directory', () => {
    const f = installation();
    f.install('1.0.0');
    const target = join(f.root, 'outside-recovery');
    mkdirSync(target);
    symlinkSync(target, f.preserved);
    const rejected = f.prepare('2.0.0');
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toContain('Unsafe dependency recovery directory');
    expect(existsSync(join(f.modules, 'private', 'package.json'))).toBe(true);
    expect(readdirSync(target)).toEqual([]);
  });

  it('checks a mounted root before withdrawing any workspace tree', () => {
    const f = installation();
    const workspace = join(f.worktree, 'packages', 'source');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'package.json'), '{"name":"source"}');
    f.install('1.0.0', true);
    const patch = join(workspace, 'node_modules', 'nested', 'patch.js');
    writeFileSync(patch, 'local patch');
    const injection = join(f.root, 'bin', 'mounted-dependencies.mjs');
    writeFileSync(
      injection,
      `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
if (process.argv[1] === ${JSON.stringify(helper)}) {
  const read = fs.readFileSync;
  fs.readFileSync = (path, ...args) =>
    path === '/proc/self/mountinfo'
      ? ${JSON.stringify(`45 22 0:42 / ${f.modules}/.cache/bind rw - tmpfs tmpfs rw\n`)}
      : read(path, ...args);
  syncBuiltinESMExports();
}
`,
    );
    const rejected = f.prepare('2.0.0', true, {
      NODE_OPTIONS: '--import=' + pathToFileURL(injection).href,
    });
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toContain('Dependency tree contains a mount');
    expect(readFileSync(patch, 'utf8')).toBe('local patch');
  });

  it('leaves a workspace copy in place when its central reference cannot be recorded', () => {
    const f = installation();
    const workspace = join(f.worktree, 'packages', 'source');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'package.json'), '{"name":"source"}');
    f.install('1.0.0', true);
    const patch = join(workspace, 'node_modules', 'nested', 'patch.js');
    writeFileSync(patch, 'local patch');
    writeFileSync(f.preserved + '-activation', 'blocks the evidence directory');
    const blocked = f.prepare('2.0.0', true);
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toContain('Could not record the central reference');
    expect(readFileSync(patch, 'utf8')).toBe('local patch');
    expect(copyIds(f.preserved)).toEqual([]);
  });

  it('restores a withdrawn workspace tree if a later recovery record cannot be written', () => {
    const f = installation();
    for (const name of ['source', 'second']) {
      const workspace = join(f.worktree, 'packages', name);
      mkdirSync(workspace, { recursive: true });
      writeFileSync(join(workspace, 'package.json'), JSON.stringify({ name }));
    }
    f.install('1.0.0', 'two');
    const first = join(f.worktree, 'packages', 'source', 'node_modules', 'nested', 'patch.js');
    const second = join(f.worktree, 'packages', 'second', 'node_modules', 'nested', 'patch.js');
    writeFileSync(first, 'first patch');
    writeFileSync(second, 'second patch');
    const injection = join(f.root, 'bin', 'fail-second-recovery-record.mjs');
    writeFileSync(
      injection,
      `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
if (process.argv[1] === ${JSON.stringify(helper)}) {
  const write = fs.writeFileSync;
  fs.writeFileSync = (path, data, ...rest) => {
    if (typeof path === 'string' && path.includes('verity-dependencies-preserved-activation/')
      && JSON.parse(data).treePath === 'packages/second/node_modules')
      throw Object.assign(new Error('no free inodes'), { code: 'ENOSPC' });
    return write(path, data, ...rest);
  };
  syncBuiltinESMExports();
}
`,
    );
    const rejected = f.prepare('2.0.0', 'two', {
      NODE_OPTIONS: '--import=' + pathToFileURL(injection).href,
    });
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toContain('Could not record the central reference');
    expect(readFileSync(first, 'utf8')).toBe('first patch');
    expect(readFileSync(second, 'utf8')).toBe('second patch');
    expect(copyIds(f.preserved)).toEqual([]);
  });

  it('lists and discards a preserved symlink without touching its target', () => {
    const f = installation();
    const id = '33333333-3333-4333-8333-333333333333';
    const target = join(f.worktree, 'linked-dependencies');
    mkdirSync(target);
    writeFileSync(join(target, 'package.json'), '{}');
    mkdirSync(f.preserved, { recursive: true });
    const copy = join(f.preserved, id);
    symlinkSync(target, copy);
    expect(f.run('recovery').stdout).toContain(id + ': symbolic link');
    expect(f.run('recovery', {}, 'discard', id).status).toBe(0);
    expect(existsSync(copy)).toBe(false);
    expect(readFileSync(join(target, 'package.json'), 'utf8')).toBe('{}');
  });

  it('discards only the selected copy and reports unknown evidence for a legacy orphan', () => {
    const f = installation();
    const id = '11111111-1111-4111-8111-111111111111';
    const sibling = '22222222-2222-4222-8222-222222222222';
    for (const name of [id, sibling]) mkdirSync(join(f.preserved, name), { recursive: true });
    const listing = f.run('recovery');
    expect(listing.status, listing.stderr).toBe(0);
    expect(listing.stdout).toContain(id + ':');
    expect(listing.stdout).toContain('unknown (no activation evidence)');
    expect(f.run('recovery', {}, 'discard', '../' + id).status).toBe(1);
    expect(copyIds(f.preserved).sort()).toEqual([id, sibling]);
    const discarded = f.run('recovery', {}, 'discard', id);
    expect(discarded.status, discarded.stderr).toBe(0);
    expect(copyIds(f.preserved)).toEqual([sibling]);
  });
});
