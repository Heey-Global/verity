import { useEffect, useMemo, useState } from 'react';
import { shouldShowPullRequest } from '../lib/pullRequestVisibility';
import { createPersistedStringSet } from '../lib/sessionScrollPersistence';
import type { BranchPullRequest } from './useBranches';

const dismissedPullRequests = createPersistedStringSet('verity.dismissedPullRequests.v1');

function pullRequestKey(sessionId: string, pr: BranchPullRequest): string {
  return [sessionId, ...(pr.repository ? [pr.repository.id] : []), pr.number, pr.phase].join(':');
}

/**
 * The session's pull requests the progress bar shows: open ones always, finished
 * ones for a while unless the person hid them. Open PRs cannot be hidden, so they
 * render immediately; finished ones wait for the hidden-state cache to avoid
 * flashing a pull request that was hidden before.
 */
export function useVisiblePullRequests(
  sessionId: string,
  pullRequests: readonly BranchPullRequest[],
): { visible: BranchPullRequest[]; dismiss(pr: BranchPullRequest): void } {
  const [ready, setReady] = useState(() => dismissedPullRequests.loaded());
  const [version, bumpVersion] = useState(0);
  useEffect(() => {
    let active = true;
    void dismissedPullRequests.load().finally(() => {
      if (!active) return;
      setReady(true);
      bumpVersion((version) => version + 1);
    });
    return () => {
      active = false;
    };
  }, []);
  // Stable between renders, so the progress derived from it is not recomputed on
  // every render of the session screen; `version` changes when one is hidden.
  const visible = useMemo(
    () =>
      pullRequests.filter((pr) =>
        shouldShowPullRequest(
          pr,
          ready,
          dismissedPullRequests.store.has(pullRequestKey(sessionId, pr)) ||
            (pr.repository?.isDefault === true &&
              dismissedPullRequests.store.has([sessionId, pr.number, pr.phase].join(':'))),
        ),
      ),
    [pullRequests, ready, sessionId, version],
  );
  const dismiss = (pr: BranchPullRequest) => {
    dismissedPullRequests.store.add(pullRequestKey(sessionId, pr));
    dismissedPullRequests.persist();
    bumpVersion((version) => version + 1);
  };
  return { visible, dismiss };
}
