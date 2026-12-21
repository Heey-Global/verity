import type { MockupReview, ProgressReview, Row, SessionPlanning } from '@verity/mobile';
import { openTaskList, sessionProgress } from '@verity/mobile';
import { useMemo } from 'react';
import type { BranchPullRequest } from './useBranches';

/**
 * The session progress bar's state (docs/session-progress.md), read off the
 * transcript and the session's pull requests. The task count comes from the
 * task list of the agent's latest turn while it is still open.
 */
export function useSessionProgress(
  rows: readonly Row[],
  pullRequests: BranchPullRequest[],
  branchPullRequest: number | undefined,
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
  // The same condition that pins the plan card above the composer.
  const planWaiting = planning === 'active' && planningPlan != null && !answeredPlan;
  return useMemo(
    () =>
      sessionProgress({
        pullRequests,
        planning,
        planWaiting,
        mockups: mockupReview,
        todo,
        working,
        branchPullRequest,
        review,
      }),
    [pullRequests, planning, planWaiting, mockupReview, todo, working, branchPullRequest, review],
  );
}
