import { spawnSync } from 'node:child_process';
import {
  existsSync,
  chmodSync,
  statSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { witness, verifyProof, usage } from '../packages/server/src/dependency-proof.js';
import { it, expect } from 'vitest';
import { fixture, env, helper } from './dependency-fixture.js';

it('keeps the only comparison inventory for a sibling without a trusted proof', async ({
  onTestFinished,
}) => {
  const f = fixture(),
    sibling = f.sibling();
  for (const path of [sibling, f.worktree]) {
    const source = join(path, 'packages', 'source');
    mkdirSync(source, { recursive: true });
    writeFileSync(
      join(source, 'package.json'),
      JSON.stringify({ name: 'source', bin: { 'test-cli': 'dist/main.js' } }),
    );
  }
  const change = (path: string, version: string) =>
    writeFileSync(
      join(path, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          'node_modules/private': { version },
          'node_modules/source': { link: true, resolved: 'packages/source' },
        },
      }),
    );
  const config = {
    mode: 'observe' as 'observe' | 'enforce',
    directory: mkdtempSync(join(tmpdir(), 'proof-')),
  };
  onTestFinished(() => rmSync(config.directory, { recursive: true, force: true }));
  change(f.worktree, '1.0.0');
  expect(f.run('install').status).toBe(0);
  const cache = join(f.root, '.git', 'verity-dependencies');
  const name = readdirSync(cache).find((n) => /^[a-f0-9]{64}$/.test(n))!;
  const ticket = { id: 'fixture', identity: name };
  const signal = new AbortController().signal;
  const auth = async () => true;
  await witness(config, f.root, sibling, { ...ticket, action: 'inventory-begin' }, signal, auth);
  change(sibling, '1.0.0');
  const first = spawnSync(process.execPath, [helper, 'install'], {
    cwd: sibling,
    env: { ...env, PATH: join(f.root, 'bin') + ':' + process.env.PATH },
    encoding: 'utf8',
  });
  expect(first.status, first.stderr).toBe(0);
  await witness(config, f.root, sibling, { ...ticket, action: 'inventory-witness' }, signal, auth);
  const check = { ...ticket, action: 'inventory-check' as const, sessions: ['sibling'] };
  await expect(witness(config, f.root, sibling, check, signal, auth)).rejects.toThrow();
  for (const version of ['2.0.0', '3.0.0', '4.0.0']) {
    change(f.worktree, version);
    const r = f.run('install');
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(cache, name, 'node_modules'))).toBe(true);
  }
  config.mode = 'enforce';
  expect(await witness(config, f.root, sibling, check, signal, auth)).toMatchObject({
    retire: true,
  });
  await expect(
    verifyProof(config, f.root, join(sibling, 'node_modules'), name, signal, usage()),
  ).resolves.toBeGreaterThan(0);
  const file = join(sibling, 'node_modules', 'private', 'package.json');
  const mode = statSync(file).mode & 0o777;
  chmodSync(file, mode ^ 0o200);
  await expect(witness(config, f.root, sibling, check, signal, auth)).rejects.toThrow();
  chmodSync(file, mode);
  // A malformed receipt still has a matching inode in the activation journal.
  writeFileSync(join(sibling, 'node_modules', '.verity-install.json'), '{');
  change(f.worktree, '4.1.0');
  const malformed = f.run('install');
  expect(malformed.status, malformed.stderr).toBe(0);
  expect(existsSync(join(cache, name, 'node_modules'))).toBe(true);
  // A journal can be the last evidence after a receipt disappears.
  rmSync(join(sibling, 'node_modules', '.verity-install.json'));
  change(f.worktree, '5.0.0');
  const next = f.run('install');
  expect(next.status, next.stderr).toBe(0);
  expect(existsSync(join(cache, name, 'node_modules'))).toBe(true);
  writeFileSync(
    join(f.root, '.git', 'worktrees', 'sibling', 'verity-dependencies-activation.json'),
    '{',
  );
  change(f.worktree, '6.0.0');
  expect(f.run('install').status).not.toBe(0);
  expect(existsSync(join(cache, name, 'node_modules'))).toBe(true);
}, 180000);

it('pins a nested package when another worktree rolls its inventories', () => {
  const f = fixture(),
    sibling = f.sibling();
  const app = join(f.worktree, 'app');
  mkdirSync(app);
  rmSync(join(f.worktree, 'package.json'));
  rmSync(join(f.worktree, 'package-lock.json'));
  writeFileSync(join(app, 'package.json'), '{"name":"app","version":"1.0.0"}');
  const lock = (version: string) =>
    JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/private': { version } } });
  writeFileSync(join(app, 'package-lock.json'), lock('1.0.0'));
  const activation = f.run('install', {}, '--package', 'app');
  expect(activation.status, activation.stderr).toBe(0);
  const receipt = JSON.parse(
    readFileSync(join(app, 'node_modules', '.verity-install.json'), 'utf8'),
  ) as { identity: string };
  const gitDir = join(f.root, '.git', 'worktrees', 'test');
  const marker = readdirSync(gitDir).find((name) =>
    name.startsWith('verity-dependencies-activation.json.'),
  )!;
  const record = JSON.parse(readFileSync(join(gitDir, marker), 'utf8')) as { trees: unknown };
  writeFileSync(join(gitDir, marker), JSON.stringify({ version: 2, trees: record.trees }));
  const pending = join(
    gitDir,
    'verity-dependency-pending-' + 'b'.repeat(64) + '-' + marker.split('.').at(-1)!,
  );
  writeFileSync(pending, JSON.stringify({ trees: [{ destination: 'node_modules', key: '1:2' }] }));
  for (const version of ['2.0.0', '3.0.0', '4.0.0', '5.0.0']) {
    writeFileSync(join(sibling, 'package-lock.json'), lock(version));
    const result = spawnSync(process.execPath, [helper, 'install'], {
      cwd: sibling,
      env: { ...env, PATH: join(f.root, 'bin') + ':' + process.env.PATH },
      encoding: 'utf8',
    });
    expect(result.status, result.stderr).toBe(0);
  }
  expect(
    existsSync(join(f.root, '.git', 'verity-dependencies', receipt.identity, 'node_modules')),
  ).toBe(true);
  expect(existsSync(pending)).toBe(true);
  const inventories = readdirSync(join(f.root, '.git', 'verity-dependencies')).filter((name) =>
    /^[a-f0-9]{64}$/.test(name),
  );
  expect(inventories).toHaveLength(3);
  writeFileSync(join(app, 'package-lock.json'), lock('6.0.0'));
  const replacement = f.run('install', {}, '--package', 'app');
  expect(replacement.status, replacement.stderr).toBe(0);
  expect(existsSync(pending)).toBe(false);
}, 150000);

it('retains the tree keys of repeated interrupted activations', () => {
  const f = fixture();
  const pin = join(f.root, '.git', 'test-pin');
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { recordActivationPin } from './agent-seed/bin/verity-dependency-storage.mjs';
    for (const key of ['1:2', '1:3']) recordActivationPin(process.argv[1], [{destination:'node_modules', key}]);
  `,
      pin,
    ],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(readFileSync(pin, 'utf8'))).toEqual({
    trees: [
      { destination: 'node_modules', key: '1:2' },
      { destination: 'node_modules', key: '1:3' },
    ],
  });
});
