import { renderHook } from '@testing-library/react-native';
import type { BranchPullRequest, UseBranches } from '../hooks/useBranches';
import { useSessionProgress } from '../hooks/useSessionProgress';

const merged: BranchPullRequest = {
  number: 1,
  title: 'Export reviews',
  url: 'https://github.com/o/r/pull/1',
  phase: 'merged',
  pipeline: 'success',
  mergeable: null,
  checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
  headRef: 'feat/a',
};

async function title(over: Partial<UseBranches>) {
  const branches = {
    current: 'feat/a',
    ownCommits: true,
    pullRequest: null,
    pullRequests: [],
    pullRequestsKnown: true,
    ...over,
  } as unknown as UseBranches;
  const { result } = await renderHook(() =>
    useSessionProgress(
      [],
      [],
      { branches, name: 'feat/a' },
      {
        planning: undefined,
        planningPlan: undefined,
        answeredPlan: false,
        mockupReview: undefined,
        working: true,
        review: null,
      },
    ),
  );
  return result.current?.view.meta;
}

it('shows committed work without a pull request', async () => {
  expect(await title({})).toBe('No pull request yet');
});

it('claims no missing pull request before the list was read', async () => {
  expect(await title({ pullRequestsKnown: false })).toBeUndefined();
});

it('does not take a pull request of another repository for the branch', async () => {
  const repository = { id: 'x', name: 'x', owner: 'o', repo: 'x', isDefault: false };
  expect(await title({ pullRequests: [{ ...merged, repository }] })).toBe('No pull request yet');
});

it('leaves commits a finished pull request took out of the bar, even a hidden one', async () => {
  expect(await title({ pullRequests: [merged] })).toBeUndefined();
  expect(await title({ pullRequest: merged })).toBeUndefined();
  expect(
    await title({ pullRequest: merged, pullRequests: [{ ...merged, headRef: 'feat/old' }] }),
  ).toBe('No pull request yet');
});
