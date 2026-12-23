import type { MockupReview, ProgressReview, Row, SessionPlanning } from '@verity/mobile';
import {
  openTaskList,
  planProposalContent,
  sessionProgress,
  sessionProgressDetails,
} from '@verity/mobile';
import { useMemo } from 'react';
import type { BranchPullRequest } from './useBranches';

/**
 * The session progress bar's state (docs/session-progress.md), read off the
 * transcript and the session's pull requests. The task count comes from the
 * task list of the agent's latest turn while it is still open. `details` holds
 * what the unfolded bar shows for each step.
 */
export function useSessionProgress(
  rows: readonly Row[],
  pullRequests: BranchPullRequest[],
  /** The branch checked out in the session's worktree and its open pull request. */
  branch: { pullRequest: number | undefined; name: string | undefined },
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
  const { pullRequest: branchPullRequest, name: branchName } = branch;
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
      review,
    };
    const view = sessionProgress(input);
    if (view === null) return null;
    const details = sessionProgressDetails(
      { ...input, planTitle: plan?.title || undefined, branch: branchName },
      view,
    );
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
    review,
    plan,
    branchName,
  ]);
}
