import { backupLifecycle } from './backup/lifecycle.js';
import { allocation } from './checkout-allocation.js';
import { chmodSync, mkdirSync, readdirSync } from 'node:fs';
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
    symlinkSync('file', join(root, 'link'));
    git('add', 'file', 'link');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'initial');
    const sha = git('rev-parse', 'HEAD');
    const path = join(root, '.verity-sessions', 'agent-12345678');
    git('worktree', 'add', '-q', '-b', 'test', path);
    const c = { root, path, id: 'item', project: 'project' };
    // Shared by every inspection below, so it must outlast a loaded runner.
    const signal = AbortSignal.timeout(30_000);
    const admin = join(root, '.git', 'worktrees', 'agent-12345678');
    const marker = join(admin, 'MERGE_HEAD');
    writeFileSync(marker, sha);
    await expect(inspectCandidate(c, async () => sha, signal)).rejects.toThrow('Git operation');
    rmSync(marker);
    const candidate = await inspectCandidate(c, () => Promise.resolve(sha), signal);
    await expect(
      candidate.retire(async () => {
        writeFileSync(join(admin, 'commondir'), 'elsewhere');
      }),
    ).rejects.toThrow('Registration mismatch');
    writeFileSync(join(admin, 'commondir'), '../..\n');
    const index = readFileSync(join(admin, 'index'));
    await expect(
      inspectCandidate(
        c,
        () => {
          chmodSync(join(path, 'file'), 0o755);
          return Promise.resolve(sha);
        },
        signal,
      ),
    ).rejects.toThrow('Executable bit changed');
    chmodSync(join(path, 'file'), 0o644);
    await expect(
      inspectCandidate(
        c,
        () => {
          writeFileSync(join(admin, 'index'), 'changed');
          return Promise.resolve(sha);
        },
        signal,
      ),
    ).rejects.toThrow('Index changed');
    writeFileSync(join(admin, 'index'), index);
    const remote = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(sha);
    expect((await inspectCandidate(c, remote, signal)).group).toBe('uncheckable');
    expect((await inspectCandidate(c, remote, signal)).group).toBe('pushed');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--allow-empty',
      '-qm',
      'next',
    );
    git('pack-refs', '--all');
    const moved = () => {
      git('update-ref', 'refs/heads/test', git('rev-parse', 'HEAD'));
      git('pack-refs', '--all');
      return Promise.resolve(sha);
    };
    await expect(inspectCandidate(c, moved, signal)).rejects.toThrow('Branch changed');
    const sidecar = join(path, '.verity-worktree.json');
    writeFileSync(
      sidecar,
      JSON.stringify({ adminName: 'agent-12345678', headRef: 'refs/heads/test', headSha: sha }) +
        '\n',
    );
    const advanced = git('rev-parse', 'HEAD');
    expect((await inspectCandidate(c, () => Promise.resolve(advanced), signal)).group).toBe(
      'pushed',
    );
    rmSync(sidecar);
    git('update-ref', 'refs/heads/test', sha);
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

it('rejects local work, substituted items, replay and expired selections', async () => {
  const { reviewReceipts } = await import('./checkout-approval.js');
  const store = reviewReceipts();
  const evidence = { id: 'a', group: 'pushed', bytes: 12, fingerprint: 'original' };
  const receipt = store.issue('project', [evidence, { ...evidence, id: 'b', group: 'local' }])!;
  const request = {
    action: 'remove_verified_checkouts' as const,
    deleteRegenerable: true as const,
    projectId: 'project',
    review: receipt.review,
    items: ['a'],
  };
  expect(receipt.eligible).toEqual(['a']);
  expect(() => store.take({ ...request, items: ['b'] })).toThrow();
  expect(() => store.take({ ...request, projectId: 'other' })).toThrow();
  expect(store.take(request).entries).toEqual([evidence]);
  expect(() => store.take(request)).toThrow();
  const expired = store.issue('project', [evidence])!;
  const now = vi.spyOn(Date, 'now').mockReturnValue(expired.expires);
  try {
    expect(() => store.take({ ...request, review: expired.review })).toThrow();
  } finally {
    now.mockRestore();
  }
});

it('rechecks ownership and local changes after review before any Git removal', async () => {
  const { createIsolatedTestDb } = await import('@verity/store/testing');
  const { createCheckoutReview } = await import('./checkout-diagnostics.js');
  const ctx = await createIsolatedTestDb();
  const dir = mkdtempSync(join(tmpdir(), 'review-db-'));
  try {
    await ctx.store.upsertProject({
      id: 'p',
      owner: 'local',
      repo: 'review',
      containerName: 'review',
      state: 'active',
    });
    // A separate active project can temporarily lack its clone during recovery.
    await ctx.store.upsertProject({
      id: 'other',
      owner: 'local',
      repo: 'missing',
      containerName: 'missing',
      state: 'active',
    });
    const root = join(dir, 'local-review');
    execFileSync('git', ['init', '-q', root]);
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    writeFileSync(join(root, '.gitignore'), 'ignored\nnode_modules/\n');
    git('add', '.gitignore');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--allow-empty',
      '-qm',
      'initial',
    );
    const sha = git('rev-parse', 'HEAD');
    const path = join(root, '.verity-sessions', 'agent-12345678');
    git('worktree', 'add', '-q', '-b', 'test', path);
    // None of these says anything about the checkout under review. Each of them
    // used to turn every item of the project into "ownership incomplete".
    writeFileSync(join(root, '.verity-sessions', 'note.patch'), '');
    mkdirSync(join(root, '.git', 'worktrees', 'probe'));
    writeFileSync(join(root, '.git', 'worktrees', 'probe', 'gitdir'), '/tmp/probe/.git\n');
    const orphan = join(dir, 'removed-project', '.verity-sessions', 'agent-00000000');
    await ctx.db
      .insertInto('session_deletions')
      .values({
        session_id: 'orphan',
        worktree: orphan,
        cleanup_pending: true,
        payload: JSON.stringify({
          session: { sessionId: 'orphan', projectId: 'removed', worktree: orphan },
          reason: 'unknown',
        }),
      })
      .execute();
    const review = createCheckoutReview(ctx.db, dir, vi.fn().mockResolvedValue(sha));
    const request = async () => {
      const report = await review('p', 0);
      expect(report.items[0]?.group).toBe('pushed');
      return {
        projectId: 'p',
        review: report.approval!.review,
        items: report.approval!.eligible,
        action: 'remove_verified_checkouts' as const,
        deleteRegenerable: true as const,
      };
    };
    await ctx.store.upsertProject({
      id: 'picker',
      owner: 'local',
      repo: 'absent',
      containerName: 'absent',
      state: 'absent',
    });
    await ctx.db
      .updateTable('projects')
      .set({ overview_visible: false, kind: 'github', clone_dir: null })
      .where('id', '=', 'picker')
      .execute();
    const lock = join(root, '.git', 'worktrees', 'agent-12345678', 'locked');
    writeFileSync(lock, 'manual');
    expect((await review('p', 0)).approval).toBeNull();
    rmSync(lock);
    const first = await request();
    writeFileSync(join(path, 'local'), 'keep');
    const authorize = vi.fn().mockResolvedValue(undefined);
    expect((await review.remove(first, authorize)).results[0]?.outcome).toBe(
      'skipped_or_unconfirmed',
    );
    expect(readFileSync(join(path, 'local'), 'utf8')).toBe('keep');
    rmSync(join(path, 'local'));
    const late = await request();
    let checks = 0;
    const changed = await review.remove(late, () => {
      if (++checks === 2) writeFileSync(join(path, 'ignored'), 'late');
      return Promise.resolve();
    });
    expect(changed.results[0]?.outcome).toBe('skipped_or_unconfirmed');
    expect(readFileSync(join(path, 'ignored'), 'utf8')).toBe('late');
    rmSync(join(path, 'ignored'));
    const revoked = await request();
    let attempts = 0;
    expect(
      (
        await review.remove(revoked, async () => {
          if (++attempts === 3) throw new Error('Revoked');
        })
      ).results[0]?.outcome,
    ).toBe('skipped_or_unconfirmed');
    expect(attempts).toBe(3);
    expect(
      readdirSync(join(root, '.verity-sessions')).filter((name) => name.startsWith('.retired-')),
    ).toEqual([]);
    await expect(allocation(ctx.store, 'collision', () => 'p')(path)).rejects.toThrow(
      'already claimed',
    );
    const second = await request();
    await ctx.store.reserveCheckout(path, 'new-session', 'p');
    expect((await review.remove(second, authorize)).results[0]?.outcome).toBe(
      'skipped_or_unconfirmed',
    );
    expect((await review('p', 0)).total).toBe(0);
    const clean = join(root, '.verity-sessions', 'agent-87654321');
    git('worktree', 'add', '-q', '-b', 'clean', clean);
    mkdirSync(join(clean, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(clean, 'node_modules', 'dep', 'index.js'), 'installed');
    const during = await request();
    const capture = await backupLifecycle.beginCapture(() =>
      Promise.resolve({ projectIds: ['p'], value: undefined }),
    );
    expect((await review.remove(during, authorize)).results[0]?.outcome).toBe(
      'skipped_backup_running',
    );
    capture.release();
    const approved = await request();
    expect((await review.remove(approved, authorize)).results[0]?.outcome).toBe(
      'retired_with_recovery',
    );
    expect(git('rev-parse', 'clean')).toBe(sha);
    await review.purged();
    const [copy] = readdirSync(join(root, '.verity-sessions')).filter((name) =>
      name.startsWith('.retired-'),
    );
    expect(readdirSync(join(root, '.verity-sessions', copy!, 'checkout'))).toEqual(['.gitignore']);
    expect((await review('p', 0)).total).toBe(0);
  } finally {
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
