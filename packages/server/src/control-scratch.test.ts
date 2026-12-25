import { createGitWorktreeProvisioner } from './worktree.js';
import { writeFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { controlCheckout, formerControlScratchAbsent } from './control-scratch.js';
it('requires absence under both scratch roots and rejects aliases and unrelated paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'scratch-'));
  try {
    vi.stubEnv('TMPDIR', root);
    const legacy = join(root, 'verity-sessions'),
      current = join(root, 'sessions');
    const name = 'agent-control-12345678';
    const path = join(legacy, name);
    expect(formerControlScratchAbsent(path, current)).toBe(true);
    expect(formerControlScratchAbsent(join(root, name), current)).toBe(false);
    mkdirSync(join(current, name), { recursive: true });
    expect(formerControlScratchAbsent(path, current)).toBe(false);
    mkdirSync(legacy);
    symlinkSync('missing', join(legacy, 'agent-aaaaaaaa'));
    expect(() => formerControlScratchAbsent(join(legacy, 'agent-aaaaaaaa'), current)).toThrow(
      'worktree_invalid',
    );
    mkdirSync(path);
    expect(formerControlScratchAbsent(path, join(root, 'other'))).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

it('only accepts direct, canonical Control checkouts under the server clone', () => {
  const root = mkdtempSync(join(tmpdir(), 'control-'));
  try {
    const repoDir = join(root, 'verity-control'),
      worktreeRoot = join(repoDir, '.verity-sessions');
    const path = join(worktreeRoot, 'agent-0ed93724');
    mkdirSync(repoDir);
    expect(controlCheckout(root, path)).toMatchObject({
      repoDir,
      worktreeRoot,
      strictRemoval: true,
    });
    expect(controlCheckout(root, '/work/.verity-sessions/agent-0ed93724')).toBeUndefined();
    expect(controlCheckout(root, path + '/nested')).toBeUndefined();
    mkdirSync(path, { recursive: true });
    expect(controlCheckout(root, path)?.strictRemoval).toBe(true);
    symlinkSync(path, join(worktreeRoot, 'agent-12345678'));
    expect(() => controlCheckout(root, join(worktreeRoot, 'agent-12345678'))).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('requires a matching registration, removes only the owned checkout and keeps its branch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'control-'));
  try {
    const repo = join(root, 'verity-control'),
      name = 'agent-0ed93724';
    const path = join(repo, '.verity-sessions', name),
      admin = join(repo, '.git', 'worktrees', name);
    mkdirSync(path, { recursive: true });
    mkdirSync(admin, { recursive: true });
    writeFileSync(join(path, '.git'), 'gitdir: ' + admin);
    writeFileSync(join(admin, 'HEAD'), 'ref: refs/heads/agent/0ed93724');
    writeFileSync(join(admin, 'gitdir'), join(repo, 'other', '.git'));
    let dirty = true;
    const calls: (readonly string[])[] = [];
    const provisioner = createGitWorktreeProvisioner({
      ...controlCheckout(root, path)!,
      git: (args) => {
        calls.push(args);
        if (args.includes('remove')) {
          if (dirty) return Promise.reject(new Error('dirty'));
          rmSync(path, { recursive: true });
          rmSync(admin, { recursive: true });
        }
        return Promise.resolve();
      },
    });
    await expect(provisioner.remove(path)).rejects.toThrow('worktree_unregistered');
    expect(calls).toEqual([]);
    writeFileSync(join(admin, 'gitdir'), join(path, '.git'));
    writeFileSync(join(admin, 'locked'), 'Verity session: managed by server');
    await expect(provisioner.remove(path)).rejects.toThrow('dirty');
    expect(calls.at(-1)).toEqual([
      '-C',
      repo,
      'worktree',
      'lock',
      '--reason',
      'Verity session: managed by server',
      path,
    ]);
    dirty = false;
    calls.length = 0;
    await provisioner.remove(path);
    await provisioner.remove(path);
    expect(calls).toEqual([
      ['-C', repo, 'worktree', 'unlock', path],
      ['-C', repo, 'worktree', 'remove', path],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
