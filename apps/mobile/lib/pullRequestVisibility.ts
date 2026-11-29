import type { BranchList } from '@verity/mobile';

const COMPLETED_PULL_REQUEST_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function shouldShowPullRequest(
  pullRequest: Pick<NonNullable<BranchList['pullRequest']>, 'phase' | 'updatedAt'> | undefined,
  dismissalsLoaded: boolean,
  dismissed: boolean,
  now = Date.now(),
): boolean {
  if (pullRequest === undefined || dismissed) return false;
  const { phase, updatedAt } = pullRequest;
  if (phase === 'open') return true;
  const updated = updatedAt === undefined ? NaN : Date.parse(updatedAt);
  return (
    dismissalsLoaded &&
    (!Number.isFinite(updated) || now - updated < COMPLETED_PULL_REQUEST_MAX_AGE_MS)
  );
}
