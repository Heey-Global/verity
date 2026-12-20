import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const scan = fileURLToPath(new URL('../agent-seed/bin/verity-secret-scan', import.meta.url));
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const marker = ['gitleaks', 'allow'].join(':');

/** The environment without git's own variables: run from a git hook, they
 *  would point these commands at the real repository instead of the fixture. */
const cleanEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  // Nor the developer's own git configuration: the fixtures assume git's defaults.
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: cleanEnv }).trim();
}

/** main with a branch forked from it; returns the repo and the fork point. */
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'verity-secret-merges-'));
  roots.push(root);
  execFileSync('git', ['init', '-q', '-b', 'main', root], { env: cleanEnv });
  for (const [key, value] of [
    ['user.email', 'test@example.invalid'],
    ['user.name', 'Test'],
    ['commit.gpgsign', 'false'],
    ['core.hooksPath', join(root, 'no-hooks')],
  ])
    git(root, 'config', key!, value!);
  writeFileSync(join(root, 'a.txt'), 'one\n');
  // The policy the scan reads from the default branch, committed there.
  writeFileSync(join(root, '.gitleaks.toml'), '[extend]\nuseDefault = true\n');
  git(root, 'add', 'a.txt', '.gitleaks.toml');
  git(root, 'commit', '-qm', 'base');
  const fork = git(root, 'rev-parse', 'HEAD');
  git(root, 'checkout', '-q', '-b', 'feat/x');
  writeFileSync(join(root, 'b.txt'), 'branch\n');
  git(root, 'add', 'b.txt');
  git(root, 'commit', '-qm', 'branch');
  const gitleaks = join(root, 'gitleaks');
  writeFileSync(gitleaks, '#!/usr/bin/env bash\nexit 0\n');
  chmodSync(gitleaks, 0o755);
  return { root, fork, gitleaks };
}

/** A range scan from `base`, with the allowlist of the default branch `main`. */
function rangeScan(root: string, base: string, gitleaks: string) {
  const result = spawnSync(scan, ['range', base, 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...cleanEnv, VERITY_GITLEAKS_BIN: gitleaks, VERITY_SECRET_ALLOWLIST_REF: 'main' },
  });
  expect(result.error).toBeUndefined();
  return result;
}

it('refuses an inline allow comment written only in a merge resolution', () => {
  const { root, gitleaks } = repo();
  git(root, 'checkout', '-q', 'main');
  writeFileSync(join(root, 'c.txt'), 'main\n');
  git(root, 'add', 'c.txt');
  git(root, 'commit', '-qm', 'main moves');
  git(root, 'checkout', '-q', 'feat/x');
  git(root, 'merge', '-q', '--no-commit', 'main');
  // The resolution adds a line neither parent has.
  writeFileSync(join(root, 'c.txt'), `main\ntoken = 1 # ${marker}\n`);
  git(root, 'add', 'c.txt');
  git(root, 'commit', '-qm', 'merge main');
  const result = rangeScan(root, git(root, 'merge-base', 'HEAD', 'main'), gitleaks);
  expect(result.status).toBe(5);
  expect(result.stderr).toContain('c.txt');
});

it('does not refuse an inline allow comment the default branch already had', () => {
  const { root, fork, gitleaks } = repo();
  git(root, 'checkout', '-q', 'main');
  writeFileSync(join(root, 'c.txt'), `token = 1 # ${marker}\n`);
  git(root, 'add', 'c.txt');
  git(root, 'commit', '-qm', 'main adds an allowed line');
  git(root, 'checkout', '-q', 'feat/x');
  git(root, 'merge', '-q', '--no-edit', 'main');
  // As the hooks and the Server do: the range starts at the merge base with main.
  const base = git(root, 'merge-base', 'HEAD', 'main');
  expect(base).not.toBe(fork);
  expect(rangeScan(root, base, gitleaks).status).toBe(0);
});
