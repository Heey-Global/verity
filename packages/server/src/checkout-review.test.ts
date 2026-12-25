import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, renameSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { changes, inspectCandidate } from './checkout-review.js';

it('counts local changes without reporting filenames', () => {
  expect(changes('M  private\0 M file\0?? secret\0!! ignored\0')).toEqual({
    staged: 1,
    unstaged: 1,
    untracked: 1,
    ignored: 1,
  });
});
it('requires fresh host evidence and ignores checkout filters', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-'));
  try {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(root, 'file'), 'original');
    git('add', 'file');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'initial');
    const sha = git('rev-parse', 'HEAD');
    const path = join(root, '.verity-sessions', 'agent-12345678');
    git('worktree', 'add', '-q', '-b', 'test', path);
    const c = { root, path, id: 'item', project: 'project' };
    const signal = AbortSignal.timeout(6000);
    const admin = join(root, '.git', 'worktrees', 'agent-12345678');
    const index = readFileSync(join(admin, 'index'));
    const remote = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(sha);
    expect((await inspectCandidate(c, remote, signal)).group).toBe('uncheckable');
    expect((await inspectCandidate(c, remote, signal)).group).toBe('pushed');
    writeFileSync(join(path, 'file'), 'modified');
    writeFileSync(join(path, 'private'), 'data');
    const result = await inspectCandidate(c, remote, signal);
    expect(result.group).toBe('local');
    expect(result.status).toMatchObject({ unstaged: 1, untracked: 1 });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(readFileSync(join(admin, 'index'))).toEqual(index);
    renameSync(path, path + '-moved');
    symlinkSync(path + '-moved', path);
    await expect(inspectCandidate(c, remote, signal)).rejects.toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
