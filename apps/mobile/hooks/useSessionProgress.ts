import type { MockupReview, ProgressReview, Row, SessionPlanning } from '@verity/mobile';
import {
  openTaskList,
  planProposalContent,
  sessionProgress,
  sessionProgressDetails,
} from '@verity/mobile';
import { useMemo } from 'react';
import type { BranchPullRequest, UseBranches } from './useBranches';

/**
 * The session progress bar's state (docs/session-progress.md), read off the
 * transcript and the session's pull requests. The task count comes from the
 * task list of the agent's latest turn while it is still open. `details` holds
 * what the unfolded bar shows for each step.
 */
export function useSessionProgress(
  rows: readonly Row[],
  pullRequests: BranchPullRequest[],
  /** The branch list, and the live name of the branch checked out in the worktree. */
  { branches, name: branchName }: { branches: UseBranches; name: string | undefined },
  session: {
    planning: SessionPlanning | undefined;
    planningPlan: string | null | undefined;
    /** The person answered the plan's decisions and the agent revises it. */
    answeredPlan: boolean;
    mockupReview: MockupReview | undefined;
    working: boolean;
    /** The Server's newest code review of the branch; null before one. */
    review: ProgressReview | null;
  },
) {
  const todo = useMemo(() => openTaskList(rows), [rows]);
  const { planning, planningPlan, answeredPlan, mockupReview, working, review } = session;
  const branchPullRequest = branches.pullRequest?.number;
  // The session's own status can be there before its row names the branch.
  const primary = branches.pullRequest;
  // Another repository can use the same number and the same branch name.
  const own = branches.pullRequests.filter((pr) => pr.repository?.isDefault !== false);
  const primaryBranch = own.find((pr) => pr.number === primary?.number)?.headRef;
  const finishedPrimary =
    primary !== null &&
    primary.phase !== 'open' &&
    (primaryBranch === undefined || primaryBranch === branchName);
  // Commits a merge already took stay on the branch until the worktree leaves it, so
  // a finished pull request of the branch covers them, hidden from the bar or not.
  const branchWork =
    branches.ownCommits === true &&
    branches.current === branchName &&
    // Before the first read finished, "No pull request yet" would be a guess.
    branches.pullRequestsKnown &&
    !finishedPrimary &&
    !own.some((pr) => pr.phase !== 'open' && pr.headRef === branchName);
  // The same condition that pins the plan card above the composer.
  const planWaiting = planning === 'active' && planningPlan != null && !answeredPlan;
  const plan = useMemo(
    () => (planningPlan ? planProposalContent(planningPlan) : undefined),
    [planningPlan],
  );
  const planMockups = plan?.mockups.length ?? 0;
  return useMemo(() => {
    const input = {
      pullRequests,
      planning,
      planWaiting,
      mockups: mockupReview,
      planMockups,
      todo,
      working,
      branchPullRequest,
      branch: branchName,
      branchWork,
      review,
    };
    const view = sessionProgress(input);
    if (view === null) return null;
    const details = sessionProgressDetails({ ...input, planTitle: plan?.title || undefined }, view);
    return { view, details };
  }, [
    pullRequests,
    planning,
    planWaiting,
    mockupReview,
    planMockups,
    todo,
    working,
    branchPullRequest,
    branchWork,
    review,
    plan,
    branchName,
  ]);
}
