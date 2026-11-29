import type { BranchList } from '@verity/mobile';

const COMPLETED_PULL_REQUEST_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function shouldShowPullRequest(
  pullRequest:
    Pick<NonNullable<BranchList['pullRequest']>, 'phase' | 'updatedAt' | 'completedAt'> | undefined,
  dismissalsLoaded: boolean,
  dismissed: boolean,
  now = Date.now(),
): boolean {
  if (pullRequest === undefined || dismissed) return false;
  const { phase, updatedAt, completedAt } = pullRequest;
  if (phase === 'open') return true;
  const completed = Date.parse(completedAt ?? updatedAt ?? '');
  return (
    dismissalsLoaded &&
    (!Number.isFinite(completed) || now - completed < COMPLETED_PULL_REQUEST_MAX_AGE_MS)
  );
}
