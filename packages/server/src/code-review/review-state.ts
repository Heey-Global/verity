import type { GitOutput } from '../branches.js';

/** The range a review covers, pinned by the Server from the worktree's own repository. */
export interface PinnedReviewState {
  branch: string;
  headSha: string;
  baseSha: string;
}

/** Why a worktree's state cannot be reviewed. */
export type ReviewStateProblem =
  /** HEAD is detached or names no commit: there is no branch to review. */
  | 'no-branch'
  /** The review would cover the default branch itself. */
  | 'default-branch'
  /** The clone lacks the default branch's commit, or shares no history
   *  with it yet: history must be fetched first. */
  | 'no-base'
  /** The branch holds nothing beyond the default branch. */
  | 'no-change';

export class ReviewStateError extends Error {
  constructor(readonly problem: ReviewStateProblem) {
    super(`Cannot pin the review state: ${problem}`);
    this.name = 'ReviewStateError';
  }
}

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/**
 * Settings for every git run on the agent's clone: no transport at all, so a
 * promisor remote in the clone's config cannot run a command of the agent's
 * choosing for a missing object, and no fsmonitor.
 */
const SAFE = ['-c', 'protocol.allow=never', '-c', 'core.fsmonitor=false'] as const;

async function sha(git: GitOutput, args: readonly string[]): Promise<string | undefined> {
  const value = (await git([...SAFE, ...args]).catch(() => '')).trim();
  return SHA.test(value) ? value : undefined;
}

/**
 * Pins what a review covers: the worktree's branch, its HEAD commit and the
 * merge base with the default branch's commit `defaultSha`, which the caller
 * takes from the code host — never from a ref in the clone, which the agent
 * can move to make the reviewed range empty. `git` must run in a container the
 * agent does not control (a query container on a read-only clone), never in
 * the live sandbox, whose git and PATH are the agent's.
 */
export async function pinReviewState(
  git: GitOutput,
  worktree: string,
  defaultBranch: string,
  defaultSha: string,
): Promise<PinnedReviewState> {
  // The full ref, not `--short`: a tag named like the branch would make the
  // short form a disambiguated `heads/<name>`.
  const ref = (
    await git([...SAFE, '-C', worktree, 'symbolic-ref', '--quiet', 'HEAD']).catch(() => '')
  ).trim();
  const branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : '';
  const headSha = await sha(git, ['-C', worktree, 'rev-parse', '--verify', 'HEAD^{commit}']);
  if (!branch || headSha === undefined) throw new ReviewStateError('no-branch');
  if (branch === defaultBranch) throw new ReviewStateError('default-branch');
  if (!SHA.test(defaultSha)) throw new ReviewStateError('no-base');
  // Replace objects and a commit-graph file are the clone's and could bend the
  // history the merge base is computed from; objects themselves are content-addressed.
  // Grafts cannot be switched off through arguments: the export recomputes the
  // base with them disabled and refuses a review whose base does not match.
  const baseSha = await sha(git, [
    '--no-replace-objects',
    '-c',
    'core.commitGraph=false',
    '-C',
    worktree,
    'merge-base',
    headSha,
    defaultSha,
  ]);
  if (baseSha === undefined) throw new ReviewStateError('no-base');
  if (baseSha === headSha) throw new ReviewStateError('no-change');
  return { branch, headSha, baseSha };
}
