import { describe, expect, it } from 'vitest';
import type { GitOutput } from '../branches.js';
import { pinReviewState, ReviewStateError } from './review-state.js';

const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const trusted = 'c'.repeat(40);

function git(answers: Record<string, string | Error>): GitOutput & { calls: string[][] } {
  const calls: string[][] = [];
  const run = async (args: readonly string[]) => {
    calls.push([...args]);
    const key = args.join(' ');
    const answer = Object.entries(answers).find(([command]) => key.includes(` ${command}`))?.[1];
    if (answer === undefined || answer instanceof Error) throw answer ?? new Error('unknown');
    return answer;
  };
  return Object.assign(run, { calls });
}

describe('pinReviewState', () => {
  it('pins branch, HEAD and the merge base with the remote default branch', async () => {
    const fake = git({
      'symbolic-ref': 'refs/heads/feat/filters\n',
      'rev-parse': `${head}\n`,
      'merge-base': `${base}\n`,
    });
    await expect(pinReviewState(fake, '/work/s', 'main', trusted)).resolves.toEqual({
      branch: 'feat/filters',
      headSha: head,
      baseSha: base,
    });
    // Every command names the worktree. The base is the code host's commit: no ref in
    // the clone, which the agent can move to empty the reviewed range, takes part.
    expect(fake.calls.every((call) => call.join(' ').includes('-C /work/s'))).toBe(true);
    expect(fake.calls.at(-1)).toContain(trusted);
    expect(fake.calls.flat().some((arg) => arg.startsWith('refs/'))).toBe(false);
    // Replace objects and commit-graph files could bend the history behind the base.
    expect(fake.calls.at(-1)).toContain('--no-replace-objects');
    expect(fake.calls.at(-1)).toContain('core.commitGraph=false');
    // No transport: a promisor remote in the clone's config cannot run a command.
    expect(fake.calls.every((call) => call.includes('protocol.allow=never'))).toBe(true);
  });

  it('refuses a detached HEAD, the default branch and a missing base', async () => {
    await expect(
      pinReviewState(
        git({ 'symbolic-ref': new Error('detached'), 'rev-parse': head }),
        '/w',
        'main',
        trusted,
      ),
    ).rejects.toMatchObject({ problem: 'no-branch' });
    await expect(
      pinReviewState(
        git({ 'symbolic-ref': 'refs/heads/main', 'rev-parse': head }),
        '/w',
        'main',
        trusted,
      ),
    ).rejects.toMatchObject({ problem: 'default-branch' });
    await expect(
      pinReviewState(
        git({
          'symbolic-ref': 'refs/heads/feat/x',
          'rev-parse': head,
          'merge-base': new Error('shallow'),
        }),
        '/w',
        'main',
        trusted,
      ),
    ).rejects.toBeInstanceOf(ReviewStateError);
  });

  it('refuses a branch without a change', async () => {
    await expect(
      pinReviewState(
        git({ 'symbolic-ref': 'refs/heads/feat/x', 'rev-parse': head, 'merge-base': head }),
        '/w',
        'main',
        trusted,
      ),
    ).rejects.toMatchObject({ problem: 'no-change' });
  });

  it('refuses a default branch commit that is not a commit id', async () => {
    await expect(
      pinReviewState(
        git({ 'symbolic-ref': 'refs/heads/feat/x', 'rev-parse': head, 'merge-base': base }),
        '/w',
        'main',
        'refs/remotes/origin/main',
      ),
    ).rejects.toMatchObject({ problem: 'no-base' });
  });

  it('rejects output that is not a commit id', async () => {
    await expect(
      pinReviewState(
        git({ 'symbolic-ref': 'refs/heads/feat/x', 'rev-parse': 'HEAD\n', 'merge-base': base }),
        '/w',
        'main',
        trusted,
      ),
    ).rejects.toMatchObject({ problem: 'no-branch' });
  });
});
