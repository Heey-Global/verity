import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { env, fixture, helper } from './dependency-fixture.js';

describe('dependency package selection', () => {
  it('prepares a standalone npm package selected from either the repository or package directory', () => {
    const f = fixture();
    const app = join(f.worktree, 'app');
    mkdirSync(app);
    rmSync(join(f.worktree, 'package.json'));
    rmSync(join(f.worktree, 'package-lock.json'));
    writeFileSync(join(app, 'package.json'), '{"name":"app","version":"1.0.0"}');
    writeFileSync(
      join(app, 'package-lock.json'),
      '{"lockfileVersion":3,"packages":{"node_modules/private":{"version":"1.0.0"}}}',
    );

    const example = join(app, 'example');
    mkdirSync(example);
    cpSync(join(app, 'package.json'), join(example, 'package.json'));
    const installed = f.run('install');
    expect(installed.status, installed.stderr).toBe(0);
    expect(installed.stdout).toContain('Using package directory "app".');
    expect(existsSync(join(app, 'node_modules', 'private', 'package.json'))).toBe(true);
    expect(existsSync(join(f.worktree, 'node_modules'))).toBe(false);
    const status = spawnSync(process.execPath, [helper, 'status'], {
      cwd: example,
      env: { ...env, PATH: `${join(f.root, 'bin')}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    expect(status.status, status.stderr).toBe(0);

    mkdirSync(join(f.worktree, 'another'));
    cpSync(join(app, 'package.json'), join(f.worktree, 'another', 'package.json'));
    cpSync(join(app, 'package-lock.json'), join(f.worktree, 'another', 'package-lock.json'));
    const installedPackage = join(f.worktree, 'node_modules', 'external');
    mkdirSync(installedPackage, { recursive: true });
    cpSync(join(app, 'package.json'), join(installedPackage, 'package.json'));
    cpSync(join(app, 'package-lock.json'), join(installedPackage, 'npm-shrinkwrap.json'));
    const ambiguous = f.run('install');
    expect(ambiguous.status).toBe(1);
    expect(ambiguous.stderr).toContain('Use --package with one of: "another", "app"');
    expect(f.run('status', {}, '--package', 'app').status).toBe(0);
    expect(f.run('status', {}, '--package', '../..').status).toBe(1);
    symlinkSync(f.root, join(f.worktree, 'outside'));
    expect(f.run('status', {}, '--package', 'outside').status).toBe(1);

    const nativePrefix = { TEST_REAL_NPM_PREFIX: process.env.PATH ?? '' };
    writeFileSync(
      join(app, 'package.json'),
      JSON.stringify({ name: 'app', workspaces: ['!!/example'] }),
    );
    cpSync(join(app, 'package-lock.json'), join(example, 'package-lock.json'));
    expect(f.run('status', nativePrefix).stderr).toContain(
      'Use --package with one of: "another", "app"',
    );
    rmSync(join(example, 'package-lock.json'));
    cpSync(join(f.worktree, 'another', 'package.json'), join(app, 'package.json'));

    writeFileSync(
      join(f.worktree, 'package.json'),
      JSON.stringify({ name: 'root', workspaces: ['/a*', '!app'] }),
    );
    expect(f.run('status', nativePrefix, '--package', 'app').status).toBe(0);
    expect(f.run('status', nativePrefix, '--package', 'another').stderr).toContain(
      'Use the enclosing npm workspace with --package "."',
    );
    writeFileSync(join(f.worktree, '.gitignore'), '/app/package-lock.json\n');
    expect(f.run('install', {}, '--package', 'app').stderr).toContain('ignored by Git');
    writeFileSync(join(f.worktree, '.gitignore'), '/app/.npmrc\n');
    expect(f.run('install', {}, '--package', 'app').stderr).toContain(
      '.npmrc in "app" is ignored by Git',
    );
    writeFileSync(join(app, '.npmrc'), 'min-release-age=3d\n');
    expect(f.run('install', {}, '--package', 'app').stderr).toContain(
      '.npmrc in "app" is ignored by Git',
    );
    rmSync(join(app, '.npmrc'));
    rmSync(join(f.worktree, '.gitignore'));

    rmSync(join(app, 'package-lock.json'));
    expect(f.run('install', {}, '--package', 'app').stderr).toContain(
      'Missing npm lockfile in "app"',
    );
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
  });
  it('rejects independent activation of a package owned by an ancestor lockfile', () => {
    const f = fixture();
    const app = join(f.worktree, 'app');
    mkdirSync(app);
    cpSync(join(f.worktree, 'package.json'), join(app, 'package.json'));
    cpSync(join(f.worktree, 'package-lock.json'), join(app, 'package-lock.json'));
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/app': { resolved: 'app', link: true } },
      }),
    );
    const install = f.run('install', {}, '--package', 'app');
    expect(install.status).toBe(1);
    expect(install.stderr).toContain('owns this lockfile entry with --package "."');
    expect(existsSync(f.called)).toBe(false);
  });

  it('treats install help and unsupported flags as read-only', () => {
    const f = fixture();
    const help = f.run('install', {}, '--help');
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('Usage: verity dependencies');
    expect(f.run('install', {}, '--unknown').status).toBe(1);
    expect(existsSync(f.called)).toBe(false);
    expect(existsSync(join(f.worktree, 'node_modules'))).toBe(false);
  });
});
