import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  readlinkSync,
  utimesSync,
  openSync,
  closeSync,
  chmodSync,
  cpSync,
  rmSync,
  symlinkSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { env, fixture, helper } from './dependency-fixture.js';

// Policy fixtures exercise managed verification independently of broker leases,
// which have their own admission/descriptor integration suite.
function policyHelperSource(trusted: string): string {
  const storage = pathToFileURL(resolve('agent-seed/bin/verity-dependency-storage.mjs')).href;
  writeFileSync(
    join(trusted, 'policy-storage.mjs'),
    `export * from ${JSON.stringify(storage)};
import { beginCapacityLease as begin } from ${JSON.stringify(storage)};
export const beginCapacityLease = (kind, growth) => begin(kind, growth, { environment: {} });
`,
  );
  return readFileSync(helper, 'utf8')
    .replace(
      "const directory = '/usr/local/lib/verity';",
      `const directory = ${JSON.stringify(trusted)};`,
    )
    .replace(
      "from './verity-dependency-storage.mjs'",
      `from ${JSON.stringify(pathToFileURL(join(trusted, 'policy-storage.mjs')).href)}`,
    );
}

describe('shared dependency reuse', () => {
  it('reuses compatible ancestor dependencies without installing private copies', () => {
    const f = fixture();
    mkdirSync(join(f.worktree, 'node_modules', '@first-party'), { recursive: true });
    expect(f.run('status').status).toBe(0);
    expect(f.run('install').status).toBe(0);
    expect(existsSync(f.called)).toBe(false);
    expect(existsSync(join(f.worktree, 'node_modules', '.package-lock.json'))).toBe(false);
  });
  it('reuses a compatible managed private installation on repeated install requests', () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '1.0.0' } },
      }),
    );
    expect(f.run('install').status).toBe(0);
    expect(f.run('status').status).toBe(0);
    expect(f.run('install').status).toBe(0);
    expect(f.run('install').status).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
  });
  it('prepares divergent lockfiles centrally without installing in either checkout', () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      '{"lockfileVersion":3,"packages":{"node_modules/private":{"version":"1.0.0"}}}',
    );
    expect(f.run('status').status).toBe(1);
    expect(f.run('install').status).toBe(0);
    const invocation = readFileSync(f.called, 'utf8');
    expect(invocation.split('\n')[0]).toMatch(/\/verity-dependencies\/[a-f0-9]{64}\.prepare$/u);
    expect(invocation).toContain('\nci\n--ignore-scripts');
    expect(invocation).not.toContain(`${f.worktree}\n`);
    expect(invocation).not.toContain(`${f.root}\n`);
  });
  it('rejects unlocked preparation without falling back to npm install in the session', () => {
    const f = fixture();
    rmSync(join(f.worktree, 'package-lock.json'));
    const result = f.run('install');
    expect(result.status).toBe(1);
    expect(existsSync(f.called)).toBe(false);
    expect(existsSync(join(f.worktree, 'node_modules'))).toBe(false);
  });
  it('does not activate dependencies when central publication cannot acquire its lock', () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '2.0.0' } },
      }),
    );
    const cache = join(f.root, '.git', 'verity-dependencies');
    mkdirSync(join(cache, 'publication.lock'), { recursive: true });
    const result = f.run('install');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('EISDIR');
    expect(result.stderr).not.toContain('Timed out');
    expect(existsSync(join(f.worktree, 'node_modules', '.verity-install.json'))).toBe(false);
    expect(readdirSync(cache).filter((name) => /^[a-f0-9]{64}$/.test(name))).toEqual([]);
  });
  it('blocks npm prefix redirection before central installation', () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '2.0.0' } },
      }),
    );
    writeFileSync(join(f.root, 'bin', '.npm-prefix-redirect'), 'redirect');
    const result = f.run('install');
    expect(result.status).toBe(1);
    expect(existsSync(f.called)).toBe(false);
    expect(existsSync(join(f.worktree, 'node_modules', '.verity-install.json'))).toBe(false);
  });
  it('resolves a relative user configuration before central preparation', () => {
    const f = fixture();
    writeFileSync(join(f.worktree, 'user.npmrc'), 'engine-strict=true\n');
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '2.0.0' } },
      }),
    );
    const result = f.run('install', {
      NPM_CONFIG_USERCONFIG: 'user.npmrc',
      TEST_EXPECTED_USERCONFIG_CONTENT: 'engine-strict=true\n',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(f.run('status', { NPM_CONFIG_USERCONFIG: 'user.npmrc' }).status).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
  });
  it('preserves a relative certificate path during central preparation', () => {
    const f = fixture();
    mkdirSync(join(f.worktree, 'certs'));
    const certificate = join(f.worktree, 'certs', 'registry.pem');
    writeFileSync(certificate, 'certificate');
    writeFileSync(join(f.worktree, '.npmrc'), 'cafile=certs/registry.pem\n');
    const result = f.run('install', { TEST_EXPECTED_CAFILE: certificate });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
  });
  it('does not mistake an empty workspace skeleton for installed dependencies', () => {
    const f = fixture();
    rmSync(join(f.root, 'node_modules', '.package-lock.json'));
    mkdirSync(join(f.worktree, 'node_modules'));
    expect(f.run('status').status).toBe(1);
  });
  it('rejects an untracked workspace manifest and preserves private installs', () => {
    const f = fixture();
    mkdirSync(join(f.worktree, 'packages', 'extra'), { recursive: true });
    writeFileSync(join(f.worktree, 'packages', 'extra', 'package.json'), '{}');
    expect(f.run('status').status).toBe(1);
    mkdirSync(join(f.worktree, 'node_modules'));
    writeFileSync(join(f.worktree, 'node_modules', '.package-lock.json'), '{"packages":{}}');
    expect(f.run('status').status).toBe(1);
    expect(f.run('install').status).toBe(0);
    expect(f.run('status').status).toBe(0);
  });
  it('does not install again for release metadata or script-only changes', () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package.json'),
      '{"name":"test","version":"2.0.0","scripts":{"lint":"custom"}}',
    );
    expect(f.run('status').status).toBe(0);
  });
  it('rejects stale installed receipts even when source manifests agree', () => {
    const f = fixture();
    const lock = '{"lockfileVersion":3,"packages":{"node_modules/required":{"version":"1.0.0"}}}';
    writeFileSync(join(f.root, 'package-lock.json'), lock);
    writeFileSync(join(f.worktree, 'package-lock.json'), lock);
    expect(f.run('status').status).toBe(1);
  });
  it('rejects stale private packages shadowing a compatible shared installation', () => {
    const f = fixture();
    mkdirSync(join(f.worktree, 'node_modules', 'stale'), { recursive: true });
    writeFileSync(join(f.worktree, 'node_modules', 'stale', 'package.json'), '{"version":"old"}');
    expect(f.run('status').status).toBe(1);
    expect(f.run('install').status).toBe(0);
    expect(existsSync(f.called)).toBe(false);
    const preserved = join(f.root, '.git', 'worktrees', 'test', 'verity-dependencies-preserved');
    expect(
      readFileSync(join(preserved, readdirSync(preserved)[0]!, 'stale', 'package.json'), 'utf8'),
    ).toContain('old');
  });
  it('rejects unprepared npm v1 locks without a private installation fallback', () => {
    const f = fixture();
    for (const root of [f.root, f.worktree])
      writeFileSync(
        join(root, 'package-lock.json'),
        JSON.stringify({
          lockfileVersion: 1,
          dependencies: { dep: { version: '1.0.0', integrity: 'hash' } },
        }),
      );
    mkdirSync(join(f.root, 'node_modules', 'dep'));
    writeFileSync(join(f.root, 'node_modules', 'dep', 'package.json'), '{"version":"1.0.0"}');
    writeFileSync(
      join(f.root, 'node_modules', '.package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/dep': { version: '1.0.0', integrity: 'hash' } },
      }),
    );
    expect(f.run('status').status).toBe(1);
    expect(f.run('install').status).toBe(1);
    expect(existsSync(f.called)).toBe(false);
    expect(f.run('status').status).toBe(1);
  });
  it.each([false, true])('recognizes pnpm 12 project locks (boot document: %s)', (boot) => {
    const f = fixture();
    writeFileSync(join(f.worktree, 'package.json'), '{"packageManager":"pnpm@12.3.4"}');
    const project =
      "lockfileVersion: '9.0'\n\nimporters:\n  .:\n    dependencies:\n      dep:\n        specifier: ^1.0.0\n        version: 1.0.0\n";
    const prefix = boot
      ? "---\nlockfileVersion: '9.0'\nimporters:\n  .:\n    packageManagerDependencies:\n      pnpm:\n        specifier: 12.3.4\n        version: 12.3.4\n---\n"
      : '';
    writeFileSync(join(f.worktree, 'pnpm-lock.yaml'), prefix + project);
    const store = join(f.worktree, 'node_modules', '.pnpm');
    mkdirSync(store, { recursive: true });
    writeFileSync(join(f.worktree, 'node_modules', '.modules.yaml'), 'layoutVersion: 5');
    const current = join(store, 'lock.yaml');
    writeFileSync(current, project);
    expect(f.run('status').status).toBe(0);
    expect(f.run('install').status).toBe(0);
    expect(existsSync(f.called)).toBe(false);
    writeFileSync(current, project.replace('version: 1.0.0', 'version: 0.9.0'));
    expect(f.run('status').status).toBe(1);
    expect(f.run('install').status).toBe(1);
    rmSync(current);
    expect(f.run('status').status).toBe(1);
    expect(existsSync(f.called)).toBe(false);
  });
  it.each(['yarn', 'pnpm'])(
    'recognizes an existing %s install without switching package managers',
    (manager) => {
      const f = fixture();
      writeFileSync(
        join(f.worktree, 'package.json'),
        JSON.stringify({ packageManager: `${manager}@1.0.0` }),
      );
      mkdirSync(join(f.worktree, 'node_modules'), { recursive: true });
      if (manager === 'yarn') {
        writeFileSync(
          join(f.root, 'bin', 'yarn'),
          '#!/bin/sh\n[ "$*" = "check --integrity --offline" ] && [ ! -f stale ]\n',
          { mode: 0o755 },
        );
        writeFileSync(
          join(f.worktree, 'node_modules', '.yarn-integrity'),
          JSON.stringify({ topLevelPatterns: [], lockfileEntries: {} }),
        );
      } else {
        writeFileSync(join(f.worktree, 'pnpm-lock.yaml'), 'lockfileVersion: 9');
        writeFileSync(join(f.worktree, 'node_modules', '.modules.yaml'), 'layoutVersion: 5');
        mkdirSync(join(f.worktree, 'node_modules', '.pnpm'));
        writeFileSync(join(f.worktree, 'node_modules', '.pnpm', 'lock.yaml'), 'lockfileVersion: 9');
      }
      expect(f.run('status').status).toBe(0);
      expect(f.run('install').status).toBe(0);
      expect(existsSync(f.called)).toBe(false);
      if (manager === 'yarn') {
        writeFileSync(join(f.worktree, 'stale'), 'native integrity check fails');
        expect(f.run('status').status).toBe(1);
        expect(f.run('install').status).toBe(1);
        expect(existsSync(f.called)).toBe(false);
      }
      rmSync(join(f.worktree, 'node_modules'), { recursive: true });
      expect(f.run('install').status).toBe(1);
      expect(existsSync(f.called)).toBe(false);
    },
  );
  it('requires npm workspace links to exist and target their declared workspace', () => {
    const f = fixture();
    mkdirSync(join(f.worktree, 'packages', 'source'), { recursive: true });
    mkdirSync(join(f.worktree, 'packages', 'other'), { recursive: true });
    for (const name of ['source', 'other'])
      writeFileSync(join(f.worktree, 'packages', name, 'package.json'), '{}');
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/source': { link: true, resolved: 'packages/source' } },
      }),
    );
    mkdirSync(join(f.worktree, 'node_modules'));
    writeFileSync(join(f.worktree, 'node_modules', '.package-lock.json'), '{"packages":{}}');
    expect(f.run('status').status).toBe(1);
    symlinkSync('../packages/other', join(f.worktree, 'node_modules', 'source'));
    expect(f.run('status').status).toBe(1);
    rmSync(join(f.worktree, 'node_modules', 'source'));
    symlinkSync('../packages/source', join(f.worktree, 'node_modules', 'source'));
    expect(f.run('status').status).toBe(1);
    expect(f.run('install').status).toBe(0);
    expect(f.run('status').status).toBe(0);
  });
  it('rejects preparation of local npm links outside the checkout', () => {
    const f = fixture();
    const target = resolve(f.worktree, '../shared');
    mkdirSync(target);
    writeFileSync(join(target, 'package.json'), '{"name":"shared"}');
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/shared': { link: true, resolved: '../shared' } },
      }),
    );
    mkdirSync(join(f.worktree, 'node_modules'));
    writeFileSync(join(f.worktree, 'node_modules', '.package-lock.json'), '{"packages":{}}');
    symlinkSync(target, join(f.worktree, 'node_modules', 'shared'));
    expect(f.run('status').status).toBe(1);
    expect(f.run('install').status).toBe(1);
    expect(existsSync(f.called)).toBe(false);
    expect(realpathSync(join(f.worktree, 'node_modules', 'shared'))).toBe(target);
  });
  it('reuses a prepared divergent installation across sessions with independent files', () => {
    const f = fixture();
    const sibling = f.sibling();
    const lock = JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/private': { version: '2.0.0' } },
    });
    writeFileSync(join(f.worktree, 'package-lock.json'), lock);
    writeFileSync(join(sibling, 'package-lock.json'), lock);
    expect(f.run('install').status).toBe(0);
    const child = spawnSync(process.execPath, [helper, 'install'], {
      cwd: sibling,
      env: { ...env, PATH: `${join(f.root, 'bin')}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    expect(child.status, child.stderr).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
    expect(readlinkSync(join(sibling, 'node_modules', '.bin', 'private'))).toBe(
      '../private/cli.js',
    );
    expect(realpathSync(join(sibling, 'node_modules', '.bin', 'private'))).toBe(
      join(sibling, 'node_modules', 'private', 'cli.js'),
    );
    // Shared read-only: one session's write must never reach another session.
    const write = () =>
      writeFileSync(join(sibling, 'node_modules', 'private', 'package.json'), '{"patched":true}');
    // Root gets private copies instead: its write must stay in its own session.
    if (process.getuid?.() !== 0) expect(write).toThrow(/EACCES/u);
    else write();
    expect(
      readFileSync(join(f.worktree, 'node_modules', 'private', 'package.json'), 'utf8'),
    ).toContain('2.0.0');
  });
  it('reuses a central inventory across sessions with private npm log directories', () => {
    // Each session sets its own npm_config_logs_dir. If that path entered the
    // identity, every session would prepare its own inventory: reuse would stop
    // without any check failing, only npm ci would quietly run once per session.
    const f = fixture();
    const sibling = f.sibling();
    const lock = JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/private': { version: '2.0.0' } },
    });
    writeFileSync(join(f.worktree, 'package-lock.json'), lock);
    writeFileSync(join(sibling, 'package-lock.json'), lock);
    expect(
      f.run('install', { npm_config_logs_dir: join(f.root, 'home-a', 'cache', '_logs') }).status,
    ).toBe(0);
    const child = spawnSync(process.execPath, [helper, 'install'], {
      cwd: sibling,
      env: {
        ...env,
        PATH: `${join(f.root, 'bin')}:${process.env.PATH}`,
        npm_config_logs_dir: join(f.root, 'home-b', 'cache', '_logs'),
      },
      encoding: 'utf8',
    });
    expect(child.status, child.stderr).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
  });
  it('rewires cached workspace links to the receiving session', () => {
    const f = fixture();
    const sibling = f.sibling();
    const lock = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        'node_modules/private': { version: '2.0.0' },
        'node_modules/source': { link: true, resolved: 'packages/source' },
      },
    });
    for (const directory of [f.worktree, sibling]) {
      mkdirSync(join(directory, 'packages', 'source'), { recursive: true });
      writeFileSync(join(directory, 'packages', 'source', 'package.json'), '{"name":"source"}');
      writeFileSync(join(directory, 'package-lock.json'), lock);
    }
    expect(f.run('install').status).toBe(0);
    const child = spawnSync(process.execPath, [helper, 'install'], {
      cwd: sibling,
      env: { ...env, PATH: `${join(f.root, 'bin')}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    expect(child.status, child.stderr).toBe(0);
    expect(realpathSync(join(sibling, 'node_modules', 'source'))).toBe(
      join(sibling, 'packages', 'source'),
    );
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
  });
  it('prepares and independently activates workspace-nested packages across sessions', () => {
    const f = fixture();
    const sibling = f.sibling();
    const nested = 'packages/source/node_modules/private/package.json';
    for (const directory of [f.worktree, sibling]) {
      mkdirSync(join(directory, 'packages/source'), { recursive: true });
      writeFileSync(join(directory, 'packages/source/package.json'), '{"name":"source"}');
      mkdirSync(join(directory, 'packages/other'), { recursive: true });
      writeFileSync(
        join(directory, 'packages/other/package.json'),
        JSON.stringify({ name: 'other', bin: { 'other-cli': 'cli.js' } }),
      );
      writeFileSync(
        join(directory, 'packages/other/cli.js'),
        '#!/usr/bin/env node\nconsole.log("other-cli");\n',
      );
      writeFileSync(
        join(directory, 'package-lock.json'),
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            'node_modules/hoisted': { version: '2.0.0' },
            'packages/source': {},
            'packages/other': {},
            'packages/source/node_modules/private/node_modules/other': {
              link: true,
              resolved: 'packages/other',
            },
            'node_modules/source': { link: true, resolved: 'packages/source' },
            'packages/source/node_modules/private': { version: '2.0.0' },
            'packages/source/node_modules/private/node_modules/kept': { version: '3.0.0' },
          },
        }),
      );
    }
    const first = f.run('install');
    expect(first.status, first.stderr).toBe(0);
    expect(f.run('status').status).toBe(0);
    for (const path of ['hoisted', 'private/node_modules/hoisted', '@scope/hoisted']) {
      const shadow = join(f.worktree, 'packages/source/node_modules', path);
      mkdirSync(shadow, { recursive: true });
      writeFileSync(join(shadow, 'package.json'), '{"version":"1.0.0"}');
      expect(f.run('status').status, path).toBe(1);
      expect(f.run('install').status).toBe(0);
      expect(existsSync(shadow)).toBe(false);
      expect(f.run('status').status).toBe(0);
      // Resolve this fixture's prior shadow before testing an independent repair.
      rmSync(join(f.root, '.git/worktrees/test/verity-dependencies-preserved'), {
        recursive: true,
        force: true,
      });
    }
    const second = spawnSync(process.execPath, [helper, 'install'], {
      cwd: sibling,
      env: { ...env, PATH: `${join(f.root, 'bin')}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    expect(second.status, second.stderr).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
    expect(
      realpathSync(join(sibling, 'packages/source/node_modules/private/node_modules/other')),
    ).toBe(join(sibling, 'packages/other'));
    const command = join(
      sibling,
      'packages/source/node_modules/private/node_modules/.bin/other-cli',
    );
    expect(realpathSync(command)).toBe(join(sibling, 'packages/other/cli.js'));
    expect(spawnSync(command, [], { encoding: 'utf8' }).stdout.trim()).toBe('other-cli');
    expect(JSON.parse(readFileSync(join(sibling, nested), 'utf8')).version).toBe('2.0.0');
    const write = () => writeFileSync(join(f.worktree, nested), '{"version":"patched"}');
    if (process.getuid?.() !== 0) expect(write).toThrow(/EACCES/u);
    else write();
    expect(JSON.parse(readFileSync(join(sibling, nested), 'utf8')).version).toBe('2.0.0');
    const patch = join(f.worktree, 'packages/source/node_modules/local-patch.txt');
    writeFileSync(patch, 'keep local patch');
    rmSync(join(f.worktree, nested));
    expect(f.run('status').status).toBe(1);
    expect(f.run('install').status).toBe(0);
    expect(f.run('status').status).toBe(0);
    const preserved = join(f.root, '.git/worktrees/test/verity-dependencies-preserved');
    expect(
      readdirSync(preserved).some(
        (entry) =>
          existsSync(join(preserved, entry, 'local-patch.txt')) &&
          readFileSync(join(preserved, entry, 'local-patch.txt'), 'utf8') === 'keep local patch',
      ),
    ).toBe(true);
  }, 60_000);
  it('discards an activated tree unchanged since activation and keeps an edited one', () => {
    // Each identity change used to keep another full copy, and the copy could no
    // longer be compared once its central identity was retired.
    const f = fixture();
    const install = () => {
      const result = f.run('install');
      expect(result.status, result.stderr).toBe(0);
    };
    const preserved = join(f.root, '.git', 'worktrees', 'test', 'verity-dependencies-preserved');
    const copies = () => (existsSync(preserved) ? readdirSync(preserved) : []);
    const lock = (version: string) =>
      writeFileSync(
        join(f.worktree, 'package-lock.json'),
        JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/private': { version } } }),
      );
    for (const version of ['1.0.0', '2.0.0', '3.0.0']) {
      lock(version);
      const result = f.run('install');
      expect(result.status, result.stderr).toBe(0);
      // A run that changes nothing must not count as a local edit.
      if (version === '1.0.0') install();
    }
    expect(copies()).toEqual([]);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(3);
    const manifest = join(f.worktree, 'node_modules', 'private', 'package.json');
    const original = readFileSync(manifest, 'utf8');
    // Shared files are read-only; an edit has to make the file writable first.
    chmodSync(manifest, 0o644);
    writeFileSync(manifest, original.replace('3.0.0', '3.0.9'));
    lock('4.0.0');
    install();
    expect(copies()).toHaveLength(1);
    expect(
      readFileSync(join(preserved, copies()[0]!, 'private', 'package.json'), 'utf8'),
    ).toContain('3.0.9');
    // Each case owns its fixture recovery; the capacity suite covers accumulation refusal.
    rmSync(join(preserved, copies()[0]!), { recursive: true });
    writeFileSync(join(f.worktree, 'node_modules', 'private', 'patch.txt'), 'local edit');
    // A later status change of the record must not move its cutoff past the edit.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
    chmodSync(
      join(f.root, '.git', 'worktrees', 'test', 'verity-dependencies-activation.json'),
      0o600,
    );
    lock('4.1.0');
    install();
    expect(copies()).toHaveLength(1);
    rmSync(join(preserved, copies()[0]!), { recursive: true });
    // A tree that is not the recorded one is never claimed unmodified.
    rmSync(join(f.worktree, 'node_modules'), { recursive: true });
    mkdirSync(join(f.worktree, 'node_modules', 'private'), { recursive: true });
    writeFileSync(join(f.worktree, 'node_modules', 'private', 'package.json'), '{}');
    lock('5.0.0');
    install();
    expect(copies()).toHaveLength(1);
  }, 120_000);
  it('preserves stale workspace dependency trees before activating hoisted packages', () => {
    const f = fixture();
    const workspace = join(f.worktree, 'packages', 'source');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'package.json'), '{"name":"source"}');
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          'packages/source': { name: 'source' },
          'node_modules/source': { link: true, resolved: 'packages/source' },
          'node_modules/private': { version: '2.0.0' },
        },
      }),
    );
    expect(f.run('install').status).toBe(0);
    // A valid root receipt must not conceal a stale workspace resolution path.
    mkdirSync(join(workspace, 'node_modules', 'private'), { recursive: true });
    writeFileSync(
      join(workspace, 'node_modules', 'private', 'package.json'),
      '{"version":"1.0.0"}',
    );
    writeFileSync(join(workspace, 'node_modules', 'patch.txt'), 'keep workspace patch');
    expect(f.run('status').status).toBe(1);
    const activated = f.run('install');
    expect(activated.status, activated.stderr).toBe(0);
    expect(existsSync(join(workspace, 'node_modules'))).toBe(false);
    const loaded = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import { createRequire } from 'node:module'; console.log(createRequire(process.cwd() + '/probe.js')('private/package.json').version);",
      ],
      { cwd: workspace, encoding: 'utf8' },
    );
    expect(loaded.trim()).toBe('2.0.0');
    const preserved = join(f.root, '.git', 'worktrees', 'test', 'verity-dependencies-preserved');
    expect(
      readdirSync(preserved).some(
        (entry) =>
          existsSync(join(preserved, entry, 'patch.txt')) &&
          readFileSync(join(preserved, entry, 'patch.txt'), 'utf8') === 'keep workspace patch',
      ),
    ).toBe(true);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
    expect(f.run('status').status).toBe(0);
  });
  it('restores workspace command links to each receiving session', () => {
    const f = fixture();
    const sibling = f.sibling();
    const lock = JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/source': { link: true, resolved: 'packages/source' } },
    });
    for (const [directory, output] of [
      [f.worktree, 'first'],
      [sibling, 'second'],
    ] as const) {
      mkdirSync(join(directory, 'packages', 'source'), { recursive: true });
      writeFileSync(
        join(directory, 'packages', 'source', 'package.json'),
        JSON.stringify({ name: 'source', bin: { 'workspace-cli': 'cli.js' } }),
      );
      writeFileSync(
        join(directory, 'packages', 'source', 'cli.js'),
        `#!${process.execPath}${output === 'second' ? '\r\n' : '\n'}console.log(${JSON.stringify(output)});\n`,
        { mode: 0o644 },
      );
      chmodSync(join(directory, 'packages', 'source', 'cli.js'), 0o644);
      writeFileSync(join(directory, 'package-lock.json'), lock);
    }
    expect(f.run('install').status).toBe(0);
    const second = spawnSync(process.execPath, [helper, 'install'], {
      cwd: sibling,
      env: { ...env, PATH: `${join(f.root, 'bin')}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    expect(second.status, second.stderr).toBe(0);
    for (const [directory, output] of [
      [f.worktree, 'first'],
      [sibling, 'second'],
    ] as const) {
      const command = join(directory, 'node_modules', '.bin', 'workspace-cli');
      expect(realpathSync(command)).toBe(join(directory, 'packages', 'source', 'cli.js'));
      const result = spawnSync(command, [], { cwd: directory, encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe(output);
    }
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
  });
  it('rejects workspace commands that link to executable sources outside the session', () => {
    const f = fixture();
    const external = join(f.root, 'bin', 'external-cli.js');
    const source = `#!${process.execPath}\r\nconsole.log('external');\n`;
    writeFileSync(external, source, { mode: 0o644 });
    chmodSync(external, 0o644);
    mkdirSync(join(f.worktree, 'packages', 'source'), { recursive: true });
    writeFileSync(
      join(f.worktree, 'packages', 'source', 'package.json'),
      JSON.stringify({ name: 'source', bin: { 'external-cli': 'cli.js' } }),
    );
    symlinkSync(external, join(f.worktree, 'packages', 'source', 'cli.js'));
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/source': { link: true, resolved: 'packages/source' } },
      }),
    );
    const result = f.run('install');
    expect(result.status).toBe(1);
    expect(readFileSync(external, 'utf8')).toBe(source);
    expect(statSync(external).mode & 0o777).toBe(0o644);
    expect(existsSync(join(f.worktree, 'node_modules', '.verity-install.json'))).toBe(false);
  });
  it('keeps failed central preparations inactive and preserves session patches on retry', () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '2.0.0' } },
      }),
    );
    mkdirSync(join(f.worktree, 'node_modules'));
    writeFileSync(join(f.worktree, 'node_modules', 'patch.txt'), 'keep');
    writeFileSync(join(f.root, 'bin', '.npm-fail'), 'fail');
    const failed = f.run('install');
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('failed (42)');
    expect(f.run('status').status).toBe(1);
    expect(readFileSync(join(f.worktree, 'node_modules', 'patch.txt'), 'utf8')).toBe('keep');
    expect(existsSync(join(f.worktree, 'node_modules', '.verity-install.json'))).toBe(false);
    rmSync(join(f.root, 'bin', '.npm-fail'));
    expect(f.run('install').status).toBe(0);
    expect(f.run('status').status).toBe(0);
    const preserved = join(f.root, '.git', 'worktrees', 'test', 'verity-dependencies-preserved');
    expect(
      readdirSync(preserved).some((entry) => existsSync(join(preserved, entry, 'patch.txt'))),
    ).toBe(true);
  });
  it('does not trust a managed receipt after install configuration changes', () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '2.0.0' } },
      }),
    );
    expect(f.run('install').status).toBe(0);
    writeFileSync(join(f.worktree, '.npmrc'), 'omit=dev\n');
    expect(f.run('status').status).toBe(1);
  });
  it('serializes same-identity sessions and prepares their dependencies once', async () => {
    const f = fixture();
    const sibling = f.sibling();
    for (const directory of [f.worktree, sibling]) {
      writeFileSync(
        join(directory, 'package-lock.json'),
        JSON.stringify({
          lockfileVersion: 3,
          packages: { 'node_modules/private': { version: '2.0.0' } },
        }),
      );
      writeFileSync(join(f.root, 'bin', '.npm-delay'), '500');
    }
    const first = f.start();
    const second = f.start(sibling);
    const statuses = await Promise.all(
      [first, second].map(
        (child) =>
          new Promise((done, reject) => {
            child.on('error', reject);
            child.on('close', done);
          }),
      ),
    );
    expect(statuses).toEqual([0, 0]);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
  });
  it.each([
    ['verity-npm.lock', 'dependency work in this session'],
    ['[0-9a-f]*.lock', 'central preparation of these dependencies'],
    ['preparation.lock', 'the active project-wide dependency operation'],
  ])('names the operation when waiting on %s times out', (lock, operation) => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      '{"lockfileVersion":3,"packages":{"node_modules/private":{"version":"2.0.0"}}}',
    );
    const flock = execFileSync('which', ['flock'], { encoding: 'utf8' }).trim();
    writeFileSync(
      join(f.root, 'bin', 'flock'),
      `#!/bin/sh
path=$(readlink /proc/$$/fd/3)
case "\${path##*/}" in
  ${lock}) exit 75 ;;
esac
exec "${flock}" "$@"
`,
      { mode: 0o755 },
    );
    const result = f.run('install');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`Waiting up to 90 seconds for ${operation}`);
    expect(result.stderr).toContain(`Timed out after 90 seconds waiting for ${operation}`);
    expect(existsSync(f.called)).toBe(false);
  });

  it('passes the storage reserve reason to a waiter without starting npm', () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      '{"lockfileVersion":3,"packages":{"node_modules/private":{"version":"2.0.0"}}}',
    );
    const flock = execFileSync('which', ['flock'], { encoding: 'utf8' }).trim();
    writeFileSync(
      join(f.root, 'bin', 'flock'),
      `#!/bin/sh
path=$(readlink /proc/$$/fd/3)
case "\${path##*/}" in
  [0-9a-f]*.lock)
    if [ "$3" = -n ]; then exit 75; fi
    flock_failure_file="\${path%.lock}.failed.json"
    printf '{"at":%s,"reason":"storage-reserve"}' "$(date +%s%3N)" > "$flock_failure_file"
    ;;
esac
exec "${flock}" "$@"
`,
      { mode: 0o755 },
    );
    const result = f.run('install');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('could not cover the required capacity and reserve');
    expect(existsSync(f.called)).toBe(false);
  });

  it('records a bounded failure reason when local storage admission is refused', () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      '{"lockfileVersion":3,"packages":{"node_modules/private":{"version":"2.0.0"}}}',
    );
    const result = f.run('install', { VERITY_BUILD_FREE_GIB: '999999' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Dependency capacity admission rejected');
    const cache = join(f.root, '.git', 'verity-dependencies');
    const failure = readdirSync(cache).find((name) => name.endsWith('.failed.json'));
    expect(failure).toBeDefined();
    expect(JSON.parse(readFileSync(join(cache, failure!), 'utf8'))).toEqual({
      at: expect.any(Number),
      reason: 'storage-reserve',
    });
    expect(existsSync(f.called)).toBe(false);

    const marker = join(cache, failure!);
    rmSync(marker);
    mkdirSync(marker); // Force the next publication to fail at rename.
    const retry = f.run('install', { VERITY_BUILD_FREE_GIB: '999999' });
    expect(retry.status).toBe(1);
    expect(retry.stderr).toContain('Could not record the central dependency preparation failure');
    expect(retry.stderr).toContain('Dependency capacity admission rejected');
    expect(readdirSync(cache).filter((name) => name.startsWith(failure!))).toEqual([failure]);
  });

  it('reports a shared preparation failure to waiting sessions without repeated installation', async () => {
    const f = fixture();
    const sibling = f.sibling();
    const lock = JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/private': { version: '2.0.0' } },
    });
    for (const directory of [f.worktree, sibling])
      writeFileSync(join(directory, 'package-lock.json'), lock);
    writeFileSync(join(f.root, 'bin', '.npm-delay'), '1000');
    writeFileSync(join(f.root, 'bin', '.npm-fail'), 'fail');
    const first = f.start();
    const second = f.start(sibling);
    const results = await Promise.all(
      [first, second].map(
        (child) =>
          new Promise<number | null>((done, reject) => {
            child.on('error', reject);
            child.on('close', done);
          }),
      ),
    );
    expect(results).toEqual([1, 1]);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
    for (const directory of [f.worktree, sibling])
      expect(existsSync(join(directory, 'node_modules', '.verity-install.json'))).toBe(false);
    rmSync(join(f.root, 'bin', '.npm-delay'));
    rmSync(join(f.root, 'bin', '.npm-fail'));
    expect(f.run('install').status).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(2);
  });
  it('releases preparation locks after interruption and does not mark the install ready', async () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '2.0.0' } },
      }),
    );
    writeFileSync(join(f.root, 'bin', '.npm-delay'), '10000');
    const child = f.start();
    const exited = new Promise((done, reject) => {
      child.on('error', reject);
      child.on('close', done);
    });
    const deadline = Date.now() + 60000;
    while (!existsSync(f.called) && Date.now() < deadline)
      await new Promise((done) => setTimeout(done, 25));
    expect(existsSync(f.called)).toBe(true);
    child.kill('SIGTERM');
    expect(await exited).toBe(143);
    expect(f.run('status').status).toBe(1);
    rmSync(join(f.root, 'bin', '.npm-delay'));
    expect(f.run('install').status).toBe(0);
  });
  it('keeps central preparation locked when the helper is killed before native npm exits', async () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '2.0.0' } },
      }),
    );
    writeFileSync(join(f.root, 'bin', '.npm-delay'), '2000');
    const child = f.start();
    const exited = new Promise((done) => child.on('exit', done));
    const drained = new Promise((done) => child.on('close', done));
    const deadline = Date.now() + 60000;
    while (!existsSync(f.called) && Date.now() < deadline)
      await new Promise((done) => setTimeout(done, 25));
    expect(existsSync(f.called)).toBe(true);
    child.kill('SIGKILL');
    await exited;
    try {
      const lock = join(f.root, '.git', 'verity-dependencies', 'preparation.lock');
      expect(spawnSync('flock', ['-n', lock, 'true']).status).toBe(1);
    } finally {
      await drained;
    }
    expect(f.run('status').status).toBe(1);
    const cache = join(f.root, '.git', 'verity-dependencies');
    const staging = readdirSync(cache).find((name) => /^[a-f0-9]{64}\.prepare$/u.test(name));
    expect(staging).toBeDefined();
    writeFileSync(join(cache, staging!, 'stale.txt'), 'interrupted preparation');
    rmSync(join(f.root, 'bin', '.npm-delay'));
    expect(f.run('install').status).toBe(0);
    expect(f.run('status').status).toBe(0);
    expect(existsSync(join(cache, staging!))).toBe(false);
    const completed = join(cache, staging!.replace(/\.prepare$/u, ''));
    expect(existsSync(join(completed, 'stale.txt'))).toBe(false);
  });
  it.skipIf(existsSync('/usr/local/lib/verity/verity-npm-preflight.mjs'))(
    'blocks session reuse when the trusted age verifier is missing',
    () => {
      const f = fixture();
      const result = f.run('install', { VERITY_SESSION_ID: 'session-test' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('rebuild the project sandbox');
      expect(existsSync(f.called)).toBe(false);
    },
  );
  it('rejects incomplete published snapshots instead of activating them', () => {
    const f = fixture();
    const sibling = f.sibling();
    const lock = JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/private': { version: '2.0.0' } },
    });
    for (const directory of [f.worktree, sibling])
      writeFileSync(join(directory, 'package-lock.json'), lock);
    expect(f.run('install').status).toBe(0);
    const directory = join(f.root, '.git', 'verity-dependencies');
    const snapshot = readdirSync(directory).find((name) => /^[a-f0-9]{64}$/.test(name))!;
    rmSync(join(directory, snapshot, 'node_modules', 'private', 'package.json'));
    const prepare = () =>
      spawnSync(process.execPath, [helper, 'install'], {
        cwd: sibling,
        env: { ...env, PATH: `${join(f.root, 'bin')}:${process.env.PATH}` },
        encoding: 'utf8',
      });
    const blocked = prepare();
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toContain('unresolved references');
    expect(existsSync(join(sibling, 'node_modules'))).toBe(false);
    expect(existsSync(join(directory, snapshot, 'node_modules', 'private', 'package.json'))).toBe(
      false,
    );
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(2);
    // Once the last local reference is gone, preparation can replace the damaged generation.
    rmSync(join(f.worktree, 'node_modules'), { recursive: true });
    const result = prepare();
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(3);
  });
  it('invalidates managed packed file dependencies when local source bytes change', () => {
    const f = fixture();
    mkdirSync(join(f.worktree, 'vendor', 'local'), { recursive: true });
    writeFileSync(
      join(f.worktree, 'vendor', 'local', 'package.json'),
      '{"name":"local","version":"1.0.0"}',
    );
    writeFileSync(join(f.worktree, 'vendor', 'local', 'index.js'), 'export default 1;');
    writeFileSync(join(f.worktree, '.npmrc'), 'install-links=true\n');
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/local': { version: '1.0.0', resolved: 'file:vendor/local' } },
      }),
    );
    writeFileSync(
      join(f.root, 'bin', '.npm-required-source'),
      JSON.stringify({ 'vendor/local/index.js': 'export default 1;' }),
    );
    expect(f.run('install').status).toBe(0);
    expect(f.run('status').status).toBe(0);
    writeFileSync(join(f.worktree, 'vendor', 'local', 'index.js'), 'export default 2;');
    writeFileSync(
      join(f.root, 'bin', '.npm-required-source'),
      JSON.stringify({ 'vendor/local/index.js': 'export default 2;' }),
    );
    expect(f.run('status').status).toBe(1);
    expect(f.run('install').status).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(2);
  });
  it('does not trust legacy packed file receipts without source identity', () => {
    const f = fixture();
    const lock = JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/local': { version: '1.0.0', resolved: 'file:vendor/local' } },
    });
    for (const directory of [f.root, f.worktree]) {
      mkdirSync(join(directory, 'vendor', 'local'), { recursive: true });
      writeFileSync(
        join(directory, 'vendor', 'local', 'package.json'),
        '{"name":"local","version":"1.0.0"}',
      );
      writeFileSync(join(directory, 'package-lock.json'), lock);
      mkdirSync(join(directory, 'node_modules', 'local'), { recursive: true });
      writeFileSync(
        join(directory, 'node_modules', 'local', 'package.json'),
        '{"version":"1.0.0"}',
      );
      writeFileSync(join(directory, 'node_modules', '.package-lock.json'), lock);
    }
    expect(f.run('status').status).toBe(1);
    rmSync(join(f.worktree, 'node_modules'), { recursive: true });
    expect(f.run('status').status).toBe(1);
  });
  it('includes runtime libc in managed install compatibility', () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '2.0.0' } },
      }),
    );
    const preload = join(f.root, 'bin', 'libc.mjs');
    writeFileSync(
      preload,
      'process.report.getReport = () => ({header:{glibcVersionRuntime:process.env.TEST_LIBC}});\n',
    );
    const options = `${process.env.NODE_OPTIONS ?? ''} --import=${preload}`;
    expect(f.run('install', { NODE_OPTIONS: options, TEST_LIBC: '2.36' }).status).toBe(0);
    expect(f.run('status', { NODE_OPTIONS: options, TEST_LIBC: '2.36' }).status).toBe(0);
    expect(f.run('status', { NODE_OPTIONS: options, TEST_LIBC: '2.37' }).status).toBe(1);
  });
  it('rotates generated snapshots so the third dependency identity is reusable', () => {
    const f = fixture();
    const sibling = f.sibling();
    const cache = join(f.root, '.git', 'verity-dependencies');
    const lock = (version: string) =>
      JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/private': { version } } });
    writeFileSync(join(f.worktree, 'package-lock.json'), lock('1.0.0'));
    expect(f.run('install').status).toBe(0);
    const first = readdirSync(cache).find((name) => /^[a-f0-9]{64}$/.test(name))!;
    utimesSync(join(cache, first, 'receipt.json'), new Date(1000), new Date(1000));
    writeFileSync(join(f.worktree, 'package-lock.json'), lock('2.0.0'));
    expect(f.run('install').status).toBe(0);
    writeFileSync(join(f.worktree, 'package-lock.json'), lock('3.0.0'));
    expect(f.run('install').status).toBe(0);
    expect(readdirSync(cache).filter((name) => /^[a-f0-9]{64}$/.test(name))).toHaveLength(2);
    expect(existsSync(join(cache, first))).toBe(false);
    writeFileSync(join(sibling, 'package-lock.json'), lock('3.0.0'));
    const result = spawnSync(process.execPath, [helper, 'install'], {
      cwd: sibling,
      env: { ...env, PATH: `${join(f.root, 'bin')}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(3);
  });
  it('retains locked and outgoing snapshots until a safe slot is available', () => {
    const f = fixture();
    const cache = join(f.root, '.git', 'verity-dependencies');
    const lock = (version: string) =>
      JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/private': { version } } });
    writeFileSync(join(f.worktree, 'package-lock.json'), lock('1.0.0'));
    expect(f.run('install').status).toBe(0);
    const first = readdirSync(cache).find((name) => /^[a-f0-9]{64}$/.test(name))!;
    utimesSync(join(cache, first, 'receipt.json'), new Date(1000), new Date(1000));
    writeFileSync(join(f.worktree, 'package-lock.json'), lock('2.0.0'));
    expect(f.run('install').status).toBe(0);
    const second = readdirSync(cache).find(
      (name) => /^[a-f0-9]{64}$/.test(name) && name !== first,
    )!;
    const fd = openSync(join(cache, first + '.lock'), 'a');
    try {
      expect(
        spawnSync('flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] }).status,
      ).toBe(0);
      writeFileSync(join(f.worktree, 'package-lock.json'), lock('3.0.0'));
      const blocked = f.run('install');
      expect(blocked.status).not.toBe(0);
      expect(blocked.stderr).toContain('Central dependency inventory is full');
      expect(readdirSync(cache).some((name) => name.endsWith('.failed.json'))).toBe(false);
      expect(existsSync(join(cache, first))).toBe(true);
      expect(existsSync(join(cache, second))).toBe(true);
    } finally {
      closeSync(fd);
    }
    const retried = f.run('install');
    expect(retried.status, retried.stderr).toBe(0);
    expect(existsSync(join(cache, first))).toBe(false);
    expect(existsSync(join(cache, second))).toBe(true);
    expect(readdirSync(cache).filter((name) => /^[a-f0-9]{64}$/.test(name))).toHaveLength(2);
  });
  it('repairs its corrupt packed-source snapshot while another identity is active', () => {
    const f = fixture();
    const cache = join(f.root, '.git', 'verity-dependencies');
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '1.0.0' } },
      }),
    );
    expect(f.run('install').status).toBe(0);
    const first = readdirSync(cache).find((name) => /^[a-f0-9]{64}$/u.test(name))!;
    mkdirSync(join(f.worktree, 'vendor', 'local'), { recursive: true });
    writeFileSync(
      join(f.worktree, 'vendor', 'local', 'package.json'),
      '{"name":"local","version":"1.0.0"}',
    );
    writeFileSync(join(f.worktree, 'vendor', 'local', 'index.js'), 'export default 1;');
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/local': { version: '1.0.0', resolved: 'file:vendor/local' } },
      }),
    );
    expect(f.run('install').status).toBe(0);
    const current = readdirSync(cache).find(
      (name) => /^[a-f0-9]{64}$/u.test(name) && name !== first,
    )!;
    writeFileSync(join(cache, current, 'vendor', 'local', 'index.js'), 'corrupt cached source');
    rmSync(join(f.worktree, 'node_modules'), { recursive: true });
    const fd = openSync(join(cache, first + '.lock'), 'a');
    try {
      expect(
        spawnSync('flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] }).status,
      ).toBe(0);
      const result = f.run('install');
      expect(result.status, result.stderr).toBe(0);
      expect(existsSync(join(cache, first))).toBe(true);
      expect(readFileSync(join(cache, current, 'vendor', 'local', 'index.js'), 'utf8')).toBe(
        'export default 1;',
      );
      expect(f.run('status').status).toBe(0);
      expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(3);
    } finally {
      closeSync(fd);
    }
  });
  it('requires managed proof for complete legacy inventories after configuration or runtime changes', () => {
    const f = fixture();
    const receipt = readFileSync(join(f.root, 'node_modules', '.verity-install.json'), 'utf8');
    rmSync(join(f.root, 'node_modules', '.verity-install.json'));
    mkdirSync(join(f.worktree, 'node_modules'));
    writeFileSync(join(f.worktree, 'node_modules', '.package-lock.json'), '{"packages":{}}');
    expect(f.run('status').status).toBe(1);
    expect(f.run('status', { npm_config_install_links: 'true' }).status).toBe(1);
    const preload = join(f.root, 'bin', 'legacy-libc.mjs');
    writeFileSync(
      preload,
      "process.report.getReport = () => ({header:{glibcVersionRuntime:'different-libc'}});\n",
    );
    expect(
      f.run('status', { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${preload}` })
        .status,
    ).toBe(1);
    writeFileSync(join(f.root, 'node_modules', '.verity-install.json'), receipt);
    expect(f.run('status').status).toBe(1);
    expect(f.run('install').status).toBe(0);
    expect(f.run('status').status).toBe(0);
  });
  it('invalidates managed receipts when the effective default global npm configuration changes', () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '1.0.0' } },
      }),
    );
    expect(f.run('install').status).toBe(0);
    expect(f.run('status').status).toBe(0);
    writeFileSync(join(f.root, 'bin', 'globalconfig.npmrc'), 'install-links=true\n');
    expect(f.run('status').status).toBe(1);
    expect(f.run('install').status).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(2);
  });
  it.each(['.', 'app'])(
    'freezes identity after managed policy setup and reuses the installation in %s',
    (packagePath) => {
      const f = fixture();
      const selected = join(f.worktree, packagePath);
      if (selected !== f.worktree) {
        mkdirSync(selected);
        cpSync(join(f.worktree, 'package.json'), join(selected, 'package.json'));
        rmSync(join(f.worktree, 'package.json'));
        rmSync(join(f.worktree, 'package-lock.json'));
      }
      const trusted = join(f.root, 'bin', 'trusted-policy');
      mkdirSync(trusted);
      cpSync(
        'agent-seed/bin/verity-dependency-storage-preload.mjs',
        join(trusted, 'verity-dependency-storage-preload.mjs'),
      );
      writeFileSync(
        join(trusted, 'verity-npm-preflight.mjs'),
        "export const npmStateDirectory = (root) => root + '/.cache';\n",
      );
      writeFileSync(
        join(trusted, 'verity-package-install.mjs'),
        `import fs from 'node:fs';
if (process.argv.slice(2).join(' ') === 'npm --verity-prepare-only') { fs.appendFileSync('policy-prepared','prepare\\n'); fs.writeFileSync('.npmrc','min-release-age=3\\n'); }
else if (process.argv.slice(2).join(' ') !== 'npm ci --verity-verify-only') process.exit(2);
`,
      );
      const instrumented = join(f.root, 'bin', 'helper.mjs');
      writeFileSync(instrumented, policyHelperSource(trusted));
      writeFileSync(
        join(selected, 'package-lock.json'),
        JSON.stringify({
          lockfileVersion: 3,
          packages: { 'node_modules/private': { version: '1.0.0' } },
        }),
      );
      const run = (action: string) =>
        spawnSync(process.execPath, [instrumented, action], {
          cwd: f.worktree,
          env: {
            ...env,
            PATH: `${join(f.root, 'bin')}:${process.env.PATH}`,
            VERITY_SESSION_ID: 'fixture-session',
          },
          encoding: 'utf8',
        });
      const installed = run('install');
      expect(installed.status, installed.stderr).toBe(0);
      expect(run('status').status).toBe(0);
      expect(run('install').status).toBe(0);
      expect(readFileSync(join(selected, 'policy-prepared'), 'utf8')).toBe('prepare\n');
      expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
    },
  );
  it('prepares centrally when invoked from a git hook that exports GIT_DIR', () => {
    // pre-push runs the helper with GIT_DIR set. The shipped runtime resolves the
    // staging state through `git -C <stage>`; an inherited GIT_DIR made that answer
    // the session gitdir, so every hook-driven preparation was refused as if the
    // sandbox tooling were outdated.
    const f = fixture();
    const trusted = join(f.root, 'bin', 'hook-policy');
    mkdirSync(trusted);
    cpSync(
      'agent-seed/bin/verity-dependency-storage-preload.mjs',
      join(trusted, 'verity-dependency-storage-preload.mjs'),
    );
    cpSync(
      'features/verity-sandbox-toolkit/bin/verity-npm-preflight.mjs',
      join(trusted, 'verity-npm-preflight.mjs'),
    );
    writeFileSync(
      join(trusted, 'verity-package-install.mjs'),
      `import fs from 'node:fs';
if (process.argv.slice(2).join(' ') === 'npm --verity-prepare-only') fs.writeFileSync('.npmrc','min-release-age=3\\n');
else if (process.argv.slice(2).join(' ') !== 'npm ci --verity-verify-only') process.exit(2);
`,
    );
    const instrumented = join(f.root, 'bin', 'hook-helper.mjs');
    writeFileSync(instrumented, policyHelperSource(trusted));
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '1.0.0' } },
      }),
    );
    const gitDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: f.worktree,
      env,
      encoding: 'utf8',
    }).trim();
    const installed = spawnSync(process.execPath, [instrumented, 'install'], {
      cwd: f.worktree,
      env: {
        ...env,
        PATH: `${join(f.root, 'bin')}:${process.env.PATH}`,
        VERITY_SESSION_ID: 'fixture-session',
        GIT_DIR: gitDir,
      },
      encoding: 'utf8',
    });
    expect(installed.status, installed.stderr).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
  });
  it.each(['missing', 'legacy'])(
    'blocks central preparation with a %s staging-aware runtime verifier',
    (variant) => {
      const f = fixture();
      const trusted = join(f.root, 'bin', 'legacy-policy');
      mkdirSync(trusted);
      cpSync(
        'agent-seed/bin/verity-dependency-storage-preload.mjs',
        join(trusted, 'verity-dependency-storage-preload.mjs'),
      );
      writeFileSync(
        join(trusted, 'verity-npm-preflight.mjs'),
        variant === 'missing'
          ? '// no staging support'
          : "export const npmStateDirectory = () => '/legacy/git/state';\n",
      );
      writeFileSync(join(trusted, 'verity-package-install.mjs'), '// permits preparation');
      const instrumented = join(f.root, 'bin', 'legacy-helper.mjs');
      writeFileSync(instrumented, policyHelperSource(trusted));
      writeFileSync(
        join(f.worktree, 'package-lock.json'),
        JSON.stringify({
          lockfileVersion: 3,
          packages: { 'node_modules/private': { version: '2.0.0' } },
        }),
      );
      const result = spawnSync(process.execPath, [instrumented, 'install'], {
        cwd: f.worktree,
        env: {
          ...env,
          PATH: `${join(f.root, 'bin')}:${process.env.PATH}`,
          VERITY_SESSION_ID: 'fixture-session',
        },
        encoding: 'utf8',
      });
      expect(result.status).toBe(1);
      expect(existsSync(f.called)).toBe(false);
      expect(existsSync(join(f.worktree, 'node_modules', '.verity-install.json'))).toBe(false);
    },
  );
  it.each(['install', 'status'])(
    'keeps policy verification mandatory during %s on a prepared installation',
    (action) => {
      const f = fixture();
      const trusted = join(f.root, 'bin', 'rejecting-policy');
      mkdirSync(trusted);
      cpSync(
        'agent-seed/bin/verity-dependency-storage-preload.mjs',
        join(trusted, 'verity-dependency-storage-preload.mjs'),
      );
      writeFileSync(
        join(trusted, 'verity-npm-preflight.mjs'),
        "export const npmStateDirectory = (root) => root + '/.cache';\n",
      );
      writeFileSync(
        join(trusted, 'verity-package-install.mjs'),
        "if (process.env.TEST_POLICY_REJECT === '1') process.exit(47);\n",
      );
      const instrumented = join(f.root, 'bin', 'policy-helper.mjs');
      writeFileSync(instrumented, policyHelperSource(trusted));
      const result = spawnSync(process.execPath, [instrumented, action], {
        cwd: f.worktree,
        env: {
          ...env,
          PATH: `${join(f.root, 'bin')}:${process.env.PATH}`,
          VERITY_SESSION_ID: 'fixture-session',
          TEST_POLICY_REJECT: '1',
          VERITY_PUSH_STATUS: '1',
        },
        encoding: 'utf8',
      });
      expect(result.status).toBe(action === 'status' ? 2 : 1);
      expect(result.stderr).toContain('Reused dependency age verification failed');
      expect(existsSync(f.called)).toBe(false);
    },
  );
  it('still rejects an unexpected npm configuration change during native installation', () => {
    const f = fixture();
    writeFileSync(
      join(f.worktree, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/private': { version: '1.0.0' } },
      }),
    );
    writeFileSync(join(f.root, 'bin', '.npm-change-config'), 'change');
    const result = f.run('install');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Dependency inputs changed during installation');
    expect(existsSync(join(f.worktree, 'node_modules', '.verity-install.json'))).toBe(false);
  });
  it('prepares a repository opened into a session through the project inventory', () => {
    // An opened repository is a standalone clone: its root is its own common
    // directory, like the project clone. Treated as that shared clone, every
    // pre-push dependency preparation in it was refused, so no push could leave.
    const f = fixture();
    writeFileSync(
      join(f.root, '.gitignore'),
      'node_modules/\n.verity-sessions/\nbin/\n.verity-repositories/\n',
    );
    const gitIn = (cwd: string, ...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args],
        {
          cwd,
          env,
          stdio: 'ignore',
        },
      );
    const module = (session: string, marked = true) => {
      const checkout = join(f.root, '.verity-repositories', session.repeat(20), 'b'.repeat(20));
      gitIn(f.root, 'clone', '-q', f.worktree, checkout);
      writeFileSync(
        join(checkout, 'package-lock.json'),
        JSON.stringify({
          lockfileVersion: 3,
          packages: { 'node_modules/private': { version: '3.0.0' } },
        }),
      );
      if (marked) gitIn(checkout, 'config', 'verity.repositoryId', 'module-repository');
      return checkout;
    };
    const install = (cwd: string) =>
      spawnSync(process.execPath, [helper, 'install'], {
        cwd,
        env: { ...env, PATH: `${join(f.root, 'bin')}:${process.env.PATH}` },
        encoding: 'utf8',
      });

    // Without the server's marker a standalone clone keeps the shared-clone refusal.
    const unmarked = install(module('c', false));
    expect(unmarked.status).toBe(1);
    expect(unmarked.stderr).toContain('requires a session worktree');
    expect(existsSync(f.called)).toBe(false);

    const projectModules = readdirSync(join(f.root, 'node_modules')).sort();
    const first = module('d');
    const prepared = install(first);
    expect(prepared.status, prepared.stderr).toBe(0);
    expect(readFileSync(join(first, 'node_modules', 'private', 'package.json'), 'utf8')).toContain(
      '3.0.0',
    );
    // Published in the project's inventory, where other sessions find it.
    expect(readdirSync(join(f.root, '.git', 'verity-dependencies')).length).toBeGreaterThan(0);
    expect(existsSync(join(first, '.git', 'verity-dependencies'))).toBe(false);

    const second = module('e');
    const reused = install(second);
    expect(reused.status, reused.stderr).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
    expect(existsSync(join(second, 'node_modules', 'private', 'package.json'))).toBe(true);
    // The project clone's own installation is what the shared-clone refusal protects.
    expect(readdirSync(join(f.root, 'node_modules')).sort()).toEqual(projectModules);
    expect(existsSync(join(f.root, 'node_modules', 'private'))).toBe(false);
  });
  it('ships identical executable helpers in both seed trees', () => {
    expect(readFileSync('agent-seed/bin/verity-dependency-storage.mjs', 'utf8')).toBe(
      readFileSync(
        'features/verity-sandbox-toolkit/agent-seed/bin/verity-dependency-storage.mjs',
        'utf8',
      ),
    );
    expect(readFileSync(helper, 'utf8')).toBe(
      readFileSync('features/verity-sandbox-toolkit/agent-seed/bin/verity-dependencies', 'utf8'),
    );
  });
});
