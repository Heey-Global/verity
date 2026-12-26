import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { freezeGitDirectory } from './backup/git.js';
import { inspectCandidate } from './checkout-review.js';
import { healAdminGitdirsAtStartup } from './worktree.js';

// A dead process runs no rollback either, so every later rename fails as well.
const life = vi.hoisted(() => ({ renames: Infinity }));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const alive = () => {
    if (life.renames <= 0) throw new Error('process died');
  };
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      alive();
      life.renames--;
      await fs.rename(from, to);
    },
    rmdir: async (path: string) => {
      alive();
      await fs.rmdir(path);
    },
  };
});

const dirs: string[] = [];
afterEach(() => {
  life.renames = Infinity;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function crashAfter(renames: number) {
  const dir = mkdtempSync(join(tmpdir(), 'retire-crash-'));
  dirs.push(dir);
  const clones = join(dir, 'workspaces');
  const root = join(clones, 'project');
  mkdirSync(root, { recursive: true });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
  git(root, 'init', '-q');
  writeFileSync(join(root, 'file'), 'content');
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
  git(root, 'add', '.');
  git(
    root,
    '-c',
    'user.name=T',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'initial',
  );
  const sha = git(root, 'rev-parse', 'HEAD');
  const sessions = join(root, '.verity-sessions');
  const path = join(sessions, 'agent-12345678');
  git(root, 'worktree', 'add', '-q', '-b', 'test', path);
  // Production links are relative, which is what stops resolving once moved.
  writeFileSync(join(path, '.git'), 'gitdir: ../../.git/worktrees/agent-12345678\n');
  mkdirSync(join(path, 'node_modules'));
  writeFileSync(join(path, 'node_modules', 'dep'), 'installed');
  const candidate = await inspectCandidate(
    { root, path, id: 'item', project: 'p' },
    () => Promise.resolve(sha),
    AbortSignal.timeout(30_000),
  );
  life.renames = renames;
  const outcome = await candidate.retire().then(
    () => 'retired',
    () => 'crashed',
  );
  life.renames = Infinity;
  const backup = async () => {
    const staging = mkdtempSync(join(dir, 'staging-'));
    return (await freezeGitDirectory(clones, 'project/.git', staging, ['project'])).status;
  };
  const retired = () => readdirSync(sessions).filter((name) => name.startsWith('.retired-'));
  const restart = () => healAdminGitdirsAtStartup(undefined, clones);
  return { root, path, sessions, git, outcome, backup, retired, restart };
}

it.each([0, 1, 2])(
  'returns the checkout after a crash following %i completed steps',
  async (steps) => {
    const f = await crashAfter(steps);
    expect(f.outcome).toBe('crashed');
    expect(f.retired()).toHaveLength(1);
    if (steps) expect(await f.backup()).not.toBe('validated');
    f.restart();
    expect(f.retired()).toEqual([]);
    expect(f.git(f.path, 'status', '--porcelain')).toBe('');
    expect(f.git(f.path, 'branch', '--show-current')).toBe('test');
    // Its approval is spent, so nothing may be deleted from it any more.
    expect(existsSync(join(f.path, 'node_modules', 'dep'))).toBe(true);
    expect(await f.backup()).toBe('validated');
  },
);

it('leaves a finished retirement alone', async () => {
  const f = await crashAfter(3);
  expect(f.outcome).toBe('retired');
  f.restart();
  expect(existsSync(f.path)).toBe(false);
  expect(readdirSync(join(f.sessions, f.retired()[0]!)).sort()).toEqual([
    'admin',
    'checkout',
    'git-pointer',
    'regenerable.json',
  ]);
});

it('never overwrites a checkout that took the place, and keeps the interrupted files', async () => {
  const f = await crashAfter(1);
  mkdirSync(f.path);
  writeFileSync(join(f.path, 'new'), 'work');
  f.restart();
  const recovery = join(f.sessions, f.retired()[0]!);
  expect(readFileSync(join(f.path, 'new'), 'utf8')).toBe('work');
  expect(readFileSync(join(recovery, 'checkout', 'file'), 'utf8')).toBe('content');
  // A `.git` file here would point nowhere and fail the next restore.
  expect(existsSync(join(recovery, 'checkout', '.git'))).toBe(false);
});
