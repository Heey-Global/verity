import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createGitWorktreeProvisioner, type GitRunner } from './worktree.js';
import { worktreeRemovalReason } from './worktree-removal.js';

function fixture() {
  const repoDir = mkdtempSync(join(tmpdir(), 'removal-'));
  onTestFinished(() => rmSync(repoDir, { recursive: true, force: true }));
  const worktreeRoot = join(repoDir, '.verity-sessions');
  const git = (...args: string[]) => execFileSync('git', ['-C', repoDir, ...args]);
  git('init', '-q');
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '--no-gpg-sign',
    '--allow-empty',
    '-qm',
    'init',
  );
  const options = { repoDir, worktreeRoot };
  return { ...options, git, provisioner: createGitWorktreeProvisioner(options) };
}

it('replays a removal after Git has forgotten the checkout', async () => {
  const { repoDir, worktreeRoot } = fixture();
  const git = vi.fn<GitRunner>();
  const provisioner = createGitWorktreeProvisioner({ repoDir, worktreeRoot, git });
  mkdirSync(worktreeRoot);
  const path = join(worktreeRoot, 'agent-delete');
  await expect(provisioner.remove(path)).resolves.toBeUndefined();
  expect(existsSync(path)).toBe(false);
  expect(git).not.toHaveBeenCalled();
});

it('preserves a manual lock and the checkout it protects', async () => {
  const { provisioner, repoDir } = fixture();
  const path = await provisioner.add('agent/locked');
  writeFileSync(join(repoDir, '.git', 'worktrees', basename(path), 'locked'), 'private details');
  writeFileSync(join(path, 'work.txt'), 'unsaved');
  await expect(provisioner.remove(path).catch(worktreeRemovalReason)).resolves.toBe(
    'worktree_locked',
  );
  expect(
    readFileSync(join(repoDir, '.git', 'worktrees', basename(path), 'locked'), 'utf8').trim(),
  ).toBe('private details');
  expect(readFileSync(join(path, 'work.txt'), 'utf8')).toBe('unsaved');
});

it('keeps an existing checkout when its clone or registration is missing', async () => {
  const { provisioner, repoDir, worktreeRoot } = fixture();
  const path = join(worktreeRoot, 'orphan');
  mkdirSync(path, { recursive: true });
  await expect(provisioner.remove(path).catch(worktreeRemovalReason)).resolves.toBe(
    'worktree_unregistered',
  );
  const missing = createGitWorktreeProvisioner({ repoDir: join(repoDir, 'missing'), worktreeRoot });
  await expect(missing.remove(path).catch(worktreeRemovalReason)).resolves.toBe(
    'worktree_clone_missing',
  );
  expect(existsSync(path)).toBe(true);
});

it('does not count an out-of-root path or dangling symlink as absent', async () => {
  const { provisioner, repoDir, worktreeRoot } = fixture();
  mkdirSync(worktreeRoot);
  const target = join(repoDir, 'missing');
  const link = join(worktreeRoot, 'link');
  symlinkSync(target, link);
  for (const path of [target, link]) {
    await expect(provisioner.remove(path).catch(worktreeRemovalReason)).resolves.toBe(
      path === target ? 'worktree_root_mismatch' : 'worktree_invalid',
    );
  }
});

it('still attempts force removal after a refused unlock but rejects success with files remaining', async () => {
  const { provisioner, repoDir, worktreeRoot } = fixture();
  const path = await provisioner.add('agent/remove');
  const git = vi.fn<GitRunner>(async (args) => {
    if (args.includes('unlock')) throw new Error('not locked');
  });
  const fake = createGitWorktreeProvisioner({ repoDir, worktreeRoot, git });
  await expect(fake.remove(path).catch(worktreeRemovalReason)).resolves.toBe('worktree_remaining');
  expect(git.mock.calls).toEqual([
    [['-C', repoDir, 'worktree', 'unlock', path]],
    [['-C', repoDir, 'worktree', 'remove', path, '--force']],
  ]);
  expect(existsSync(path)).toBe(true);
});

it('maps only known error codes without carrying exception details', () => {
  expect(worktreeRemovalReason(Object.assign(new Error('private'), { code: 'EACCES' }))).toBe(
    'worktree_permission',
  );
  expect(worktreeRemovalReason(new Error('private'))).toBe('worktree_remove');
});

it('retains a locked registration when its checkout has disappeared', async () => {
  const { provisioner, repoDir } = fixture();
  const path = await provisioner.add('agent/stale');
  const lock = join(repoDir, '.git', 'worktrees', basename(path), 'locked');
  rmSync(path, { recursive: true });
  await expect(provisioner.remove(path).catch(worktreeRemovalReason)).resolves.toBe(
    'worktree_registered',
  );
  expect(existsSync(lock)).toBe(true);
});

it('ignores unrelated regular files but retains ambiguous registration metadata', async () => {
  const { repoDir, worktreeRoot, provisioner } = fixture();
  const admin = join(repoDir, '.git', 'worktrees');
  mkdirSync(admin);
  const path = join(worktreeRoot, 'gone');
  writeFileSync(join(admin, 'stray'), '');
  await expect(provisioner.remove(path)).resolves.toBeUndefined();
  mkdirSync(join(admin, 'other'));
  await expect(provisioner.remove(path).catch(worktreeRemovalReason)).resolves.toBe(
    'worktree_metadata_invalid',
  );
});

it('rejects oversized backlinks even when the checkout is absent', async () => {
  const { repoDir, worktreeRoot, provisioner } = fixture();
  const admin = join(repoDir, '.git', 'worktrees', 'stale');
  mkdirSync(admin, { recursive: true });
  writeFileSync(join(admin, 'gitdir'), 'a'.repeat(4097));
  await expect(
    provisioner.remove(join(worktreeRoot, 'missing')).catch(worktreeRemovalReason),
  ).resolves.toBe('worktree_metadata_invalid');
});
