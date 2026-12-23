import { describe, expect, it } from 'vitest';
import {
  sessionProgress,
  type ProgressPullRequest,
  type ProgressReview,
  type SessionProgressInput,
} from './sessionProgress.js';
import {
  currentProgressPhase,
  sessionProgressDetails,
  type ProgressDetailsInput,
} from './sessionProgressDetails.js';

const checks = (completed: number, total: number, failed = 0) => ({
  completed,
  total,
  successful: completed - failed,
  failed,
  pending: total - completed,
});

const pr = (over: Partial<ProgressPullRequest> = {}): ProgressPullRequest => ({
  number: 42,
  title: 'Add date filter',
  url: 'https://github.com/o/r/pull/42',
  phase: 'open',
  pipeline: 'success',
  mergeable: true,
  viewerCanMerge: true,
  checks: checks(3, 3),
  headSha: 'a1c9e04b7d',
  baseRef: 'main',
  repository: { name: 'app', isDefault: true },
  ...over,
});

const todo = {
  entries: [
    { content: 'Read the export route', status: 'completed' as const },
    { content: 'Add the date filter', status: 'in_progress' as const },
    { content: 'Test the export', status: 'pending' as const },
  ],
  completed: 1,
  current: 'Add the date filter',
};

function details(over: Partial<ProgressDetailsInput<ProgressPullRequest>> = {}) {
  const input: ProgressDetailsInput<ProgressPullRequest> = {
    pullRequests: [],
    planning: undefined,
    planWaiting: false,
    mockups: undefined,
    todo: null,
    working: false,
    branchPullRequest: undefined,
    ...over,
  };
  const view = sessionProgress(input as SessionProgressInput<ProgressPullRequest>);
  if (view === null) throw new Error('expected a progress view');
  return { view, details: sessionProgressDetails(input, view) };
}

describe('sessionProgressDetails', () => {
  it('lists the agent tasks with their state and names the missing pull request', () => {
    const { details: d, view } = details({
      planning: 'implemented',
      planTitle: 'Export filters',
      todo,
      working: true,
      branch: 'feat/export-date-filter',
    });
    expect(d.code.status).toBe('In progress');
    expect(d.code.items.map((item) => item.state)).toEqual(['done', 'running', 'open']);
    expect(d.code.facts).toEqual([
      { label: 'Branch', value: 'feat/export-date-filter' },
      { label: 'PR', value: 'None yet' },
    ]);
    expect(d.plan).toMatchObject({
      status: 'Approved',
      facts: [{ label: 'Plan', value: 'Export filters' }],
    });
    // Without a pull request the right part waits instead of reporting stale data.
    expect(d.ci.status).toBe('Waiting for a pull request');
    expect(d.release.status).toBe('Waiting for the merge');
    expect(currentProgressPhase(view.phases)).toBe('code');
  });

  it('reports failed CI with counts and the head it checked', () => {
    const failing = pr({ pipeline: 'failure', mergeable: false, checks: checks(3, 3, 1) });
    const { details: d, view } = details({ pullRequests: [failing], branchPullRequest: 42 });
    expect(d.ci).toMatchObject({
      status: 'Failed',
      facts: [
        { label: 'Checks', value: '2 passed · 1 failed of 3' },
        { label: 'Commit', value: 'a1c9e04' },
      ],
      link: { label: 'Open #42', url: failing.url },
    });
    expect(currentProgressPhase(view.phases)).toBe('ci');
  });

  it('keeps post-merge workflow counts out of CI and shows them under Release', () => {
    // A merged pull request reports the runs of its merge commit, not the head's checks.
    const merged = pr({ phase: 'merged', pipeline: 'failure', checks: checks(4, 4, 1) });
    const { details: d, view } = details({ pullRequests: [merged], branchPullRequest: 42 });
    expect(d.ci.facts.find((fact) => fact.label === 'Checks')).toBeUndefined();
    expect(d.release).toMatchObject({
      status: 'Failed',
      facts: [{ label: 'Workflows', value: '3 passed · 1 failed of 4' }],
    });
    expect(d.merge.status).toBe('Merged');
    expect(currentProgressPhase(view.phases)).toBe('release');
  });

  it('marks CI from the previous round while the agent reworks the pull request', () => {
    const { details: d } = details({
      pullRequests: [pr()],
      branchPullRequest: 42,
      todo,
      working: true,
    });
    expect(d.ci.status).toBe('Passed earlier');
    expect(d.ci.facts).toContainEqual({ label: 'Note', value: 'Result of the previous round' });
    // Not "Waiting for CI" beside a CI that passed: the merge waits for the rework.
    expect(d.merge.status).toBe('Waiting for the current round');
  });

  it('explains why a merge is not offered', () => {
    const { details: d } = details({
      pullRequests: [pr({ mergeState: 'dirty', mergeable: false })],
      branchPullRequest: 42,
    });
    expect(d.merge).toMatchObject({
      status: 'Merge conflict',
      facts: [{ label: 'Into', value: 'main' }],
    });
    // After a push the code host may still be working out mergeability; CI has passed.
    const deciding = details({ pullRequests: [pr({ mergeable: null })], branchPullRequest: 42 });
    expect(deciding.details.ci.status).toBe('Passed');
    expect(deciding.details.merge.status).toBe('Checking mergeability');
    const running = details({
      pullRequests: [pr({ pipeline: 'running', mergeable: null, checks: checks(1, 3) })],
      branchPullRequest: 42,
    });
    expect(running.details.merge.status).toBe('Waiting for CI');
    const ready = details({ pullRequests: [pr()], branchPullRequest: 42 });
    expect(ready.details.merge.status).toBe('Ready to merge');
    expect(currentProgressPhase(ready.view.phases)).toBe('merge');
  });

  it('shows the server review round and its blocking findings', () => {
    const review: ProgressReview = {
      state: 'changes_requested',
      round: 2,
      roundLimit: 3,
      findings: [{ severity: 'HIGH' }, { severity: 'LOW' }],
      error: null,
    };
    const { details: d } = details({ pullRequests: [pr()], branchPullRequest: 42, review });
    expect(d.review.status).toBe('Changes requested');
    expect(d.review.facts).toEqual([
      { label: 'Round', value: '2 of 3' },
      { label: 'Findings', value: '2 findings · 1 blocking' },
    ]);
  });

  it('says a review is missing when only an earlier head passed', () => {
    const earlier: ProgressReview = {
      state: 'passed',
      round: 1,
      roundLimit: 3,
      findings: [],
      error: null,
    };
    const { details: d, view } = details({
      pullRequests: [pr({ reviewHead: 'missing' })],
      branchPullRequest: 42,
      review: earlier,
    });
    // The lane waits on Review; the tab must not say the receipt passed.
    expect(view.phases.find((phase) => phase.id === 'review')?.state).toBe('waiting');
    expect(d.review).toMatchObject({
      status: 'Review missing',
      facts: [{ label: 'Head', value: 'a1c9e04 has no Verity review' }],
    });
  });
});
