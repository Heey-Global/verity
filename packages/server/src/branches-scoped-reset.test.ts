import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { cleanupFailure, mergeCleanupTrace } from './merge-cleanup.js';
import { expect, it, vi } from 'vitest';
import { createGitBranchService } from './branches.js';

it('retains the shared ref after a scoped checkout reset', async () => {
  const sha = 'f'.repeat(40);
  const git = vi.fn(async (args: readonly string[]) => {
    if (args.includes('--abbrev-ref') || args.includes('symbolic-ref')) return 'feat/status';
    if (args.includes('rev-parse')) return sha;
    return '';
  });
  const branches = createGitBranchService({ git });

  expect(
    await branches.resetToMergedBase('/wt', { expectedHead: { branch: 'feat/status', sha } }),
  ).toEqual({ base: 'main' });

  const calls = git.mock.calls.map(([args]) => args);
  const checks = calls.filter((args) => args.includes('status'));
  expect(checks).toHaveLength(2);
  for (const args of checks)
    expect(args).toEqual(
      expect.arrayContaining([
        '--work-tree=/wt',
        'core.fsmonitor=false',
        '--untracked-files=normal',
      ]),
    );
  expect(calls.some((args) => args.includes('checkout'))).toBe(true);
  expect(calls.some((args) => args.includes('update-ref'))).toBe(false);
});

it.each(['stable', 'dirty', 'moved', 'timeout', 'denied'])(
  'rechecks the checkout after fetch: %s',
  async (mode) => {
    const sha = 'a'.repeat(40);
    let attempts = 0;
    const git = vi.fn(async (args: readonly string[]) => {
      if (args.includes('fetch')) {
        attempts++;
        if (mode === 'denied') throw new Error('permission denied');
        if (attempts === 1 || mode === 'timeout')
          throw Object.assign(new Error('private remote'), { code: 'ETIMEDOUT' });
      }
      if (args.includes('status') && attempts && mode === 'dirty') return ' M app.ts';
      if (args.includes('--abbrev-ref') || args.includes('symbolic-ref')) return 'feat/status';
      if (args.includes('rev-parse')) return mode === 'moved' && attempts ? 'b'.repeat(40) : sha;
      return '';
    });
    const result = createGitBranchService({ git }).resetToMergedBase('/wt', {
      expectedHead: { branch: 'feat/status', sha },
    });
    if (mode === 'denied' || mode === 'timeout') await expect(result).rejects.toThrow();
    else if (mode === 'stable') await expect(result).resolves.toEqual({ base: 'main' });
    else await expect(result).resolves.toMatchObject({ skipped: true });
    expect(attempts).toBe(mode === 'stable' || mode === 'timeout' ? 2 : 1);
    expect(git.mock.calls.some(([args]) => args.includes('checkout'))).toBe(mode === 'stable');
  },
);

it.each(['checkout', 'branch-delete'])(
  'reports %s failures without command output',
  async (failure) => {
    const reports: Record<string, unknown>[] = [];
    const trace = mergeCleanupTrace((event) => reports.push(event));
    const git = async (args: readonly string[]) => {
      if (args.includes('--abbrev-ref')) return 'feat/status';
      if (args.includes('rev-parse')) return 'a'.repeat(40);
      if (args.includes(failure === 'checkout' ? 'checkout' : 'update-ref'))
        throw new Error('confidential URL');
      return '';
    };
    try {
      await createGitBranchService({ git }).resetToMergedBase('/wt', { trace });
      expect.fail('expected a failed cleanup');
    } catch (error) {
      trace.record('failed', error);
    }
    expect(reports.at(-1)).toMatchObject({
      step: failure,
      checkout: failure === 'checkout' ? 'unknown' : 'detached',
      outcome: 'failed',
    });
    expect(JSON.stringify(reports)).not.toContain('confidential');
  },
);

it('preserves the branch when the merged destination cannot be reconfirmed', async () => {
  const git = vi.fn(async (args: readonly string[]) => {
    if (args.includes('--abbrev-ref')) return 'feat/child';
    if (args.includes('rev-parse')) return 'a'.repeat(40);
    return '';
  });
  const result = await createGitBranchService({ git }).resetToMergedBase('/wt', {
    base: 'feat/parent',
    confirm: async () => false,
  });
  expect(result.skipped).toBe(true);
  expect(git.mock.calls.some(([args]) => args.includes('checkout'))).toBe(false);
});

it.each([false, true])(
  'retries a local fetch and respects a concurrent branch switch (%s)',
  async (switched) => {
    const dir = mkdtempSync(join(tmpdir(), 'verity-reset-'));
    const run = (...args: string[]) =>
      execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
    try {
      run('init', '-q', '-b', 'main');
      run(
        '-c',
        'user.name=Tester',
        '-c',
        'user.email=test@example.com',
        'commit',
        '--allow-empty',
        '-qm',
        'base',
      );
      run('branch', 'feat/parent');
      run('switch', '-q', '-c', 'feat/child');
      run('remote', 'add', 'origin', dir);
      const sha = run('rev-parse', 'HEAD');
      let attempts = 0;
      const service = createGitBranchService({
        git: async (args) => {
          if (args.includes('fetch') && ++attempts === 1) {
            if (switched) run('switch', '-q', '-c', 'feat/new');
            throw Object.assign(new Error('fetch'), { stderr: 'fatal: connection reset by peer' });
          }
          return run(...args);
        },
      });
      const result = await service.resetToMergedBase(dir, {
        base: 'feat/parent',
        expectedHead: { branch: 'feat/child', sha },
      });
      expect(result.skipped === true).toBe(switched);
      expect(attempts).toBe(switched ? 1 : 2);
      expect(run('rev-parse', '--abbrev-ref', 'HEAD')).toBe(switched ? 'feat/new' : 'HEAD');
      expect(run('rev-parse', 'refs/heads/feat/child')).toBe(sha);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it('records a ten-minute timeout separately from a successful retry', () => {
  vi.useFakeTimers();
  try {
    const events: Record<string, unknown>[] = [];
    const trace = mergeCleanupTrace((event) => events.push(event));
    trace.next('fetch');
    vi.advanceTimersByTime(600_000);
    trace.next('recheck', Object.assign(new Error('secret'), { code: 'ETIMEDOUT' }));
    expect(events.at(-1)).toEqual({
      step: 'fetch',
      outcome: 'retry',
      failure: 'timeout',
      durationMs: 600_000,
      checkout: 'unchanged',
    });
    trace.next('fetch');
    vi.advanceTimersByTime(15);
    trace.next('recheck');
    expect(events.at(-1)).toEqual({
      step: 'fetch',
      outcome: 'done',
      durationMs: 15,
      checkout: 'unchanged',
    });
  } finally {
    vi.useRealTimers();
  }
});

it('recognizes a real execFile timeout without retrying unrelated cancellations', async () => {
  const failure: unknown = await promisify(execFile)(
    process.execPath,
    ['-e', 'setTimeout(()=>{},10000)'],
    { timeout: 100 },
  ).catch((error: unknown) => error);
  expect(cleanupFailure(failure)).toBe('timeout');
  expect(
    cleanupFailure(
      Object.assign(new Error(), { killed: true, signal: 'SIGTERM', code: 'ABORT_ERR' }),
    ),
  ).toBe('unknown');
});

it('stops if a branch changes during the final clean status read', async () => {
  let branch = 'feat/before';
  let fetched = false;
  const git = vi.fn(async (args: readonly string[]) => {
    if (args.includes('fetch')) fetched = true;
    if (fetched && args.includes('status')) branch = 'feat/after';
    if (args.includes('--abbrev-ref')) return branch;
    if (args.includes('rev-parse')) return 'b'.repeat(40);
    return '';
  });
  const result = await createGitBranchService({ git }).resetToMergedBase('/wt');
  expect(result.skipped).toBe(true);
  expect(git.mock.calls.some(([args]) => args.includes('checkout'))).toBe(false);
});

it('prioritizes authentication failure over transport diagnostics', () => {
  const error = Object.assign(new Error(), {
    code: 'ECONNRESET',
    stderr: 'Connection reset by peer. Authentication failed',
  });
  expect(cleanupFailure(error)).toBe('permission');
});
