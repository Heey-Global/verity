import { useCallback, useEffect, useRef, useState } from 'react';
import {
  pullRequestMergeButton,
  pullRequestStatusText,
  type PullRequestBlockReason,
  type PullRequestMergeButton,
} from '@verity/mobile';
import type { BranchPullRequest, UseBranches } from '../../hooks/useBranches';

/** Null while permissions load, undefined when Code access is denied. */
export type MergeHandler = UseBranches['mergePullRequest'] | null | undefined;

interface MergeEntry {
  merging: boolean;
  error: string | undefined;
  permissionDenied: boolean;
  retryable: boolean;
  /** The pull request state a refusal applies to; a change clears it. */
  rejectedFor: string | undefined;
  /** The pull request state the agent was last asked to fix. */
  fixSentFor: string | undefined;
  /** A head the Server refused for lack of a review, until the status says so itself. */
  reviewMissingFor: string | undefined;
}

const IDLE: MergeEntry = {
  merging: false,
  error: undefined,
  permissionDenied: false,
  retryable: false,
  rejectedFor: undefined,
  fixSentFor: undefined,
  reviewMissingFor: undefined,
};

export interface MergeStates {
  entry(url: string): MergeEntry;
  update(url: string, patch: Partial<MergeEntry>): void;
  /** False once the bar is gone: a merge confirmed after that is dropped. */
  alive(): boolean;
}

/**
 * One merge state per pull request, held by the bar that outlives its sheets:
 * the line above the lane and the "for you" list show the same pull request, so
 * a refusal shown in one is still shown in the other, and a merge in flight
 * cannot be started twice.
 */
export function useMergeStates(): MergeStates {
  const [entries, setEntries] = useState<Readonly<Record<string, MergeEntry>>>({});
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const update = useCallback((url: string, patch: Partial<MergeEntry>) => {
    if (!mounted.current) return;
    setEntries((previous) => ({ ...previous, [url]: { ...IDLE, ...previous[url], ...patch } }));
  }, []);
  return { entry: (url) => entries[url] ?? IDLE, update, alive: () => mounted.current };
}

export interface MergeAction {
  button: PullRequestMergeButton;
  /** The spoken label: says why a merge is unavailable, not just "Merge". */
  accessibilityLabel: string;
  enabled: boolean;
  /** The forge's refusal of the last attempt, until the pull request changes. */
  error: string | undefined;
  /** The error is an open question (status pending, connection lost), not a refusal. */
  retryable: boolean;
  press(): void;
}

/**
 * The merge button's state for one pull request: permission (none, unknown
 * while loading), a refused attempt that stays refused until the pull request
 * changes, a retryable refusal that offers Refresh, and the attempt itself.
 * One verdict drives the button and its label, so they cannot disagree.
 */
export function useMergeAction({
  pullRequest,
  repositoryName,
  onMerge,
  onRefresh,
  confirmHint,
  states,
}: {
  states: MergeStates;
  pullRequest: BranchPullRequest;
  repositoryName?: string | undefined;
  onMerge: MergeHandler;
  onRefresh(): void;
  confirmHint(): Promise<boolean>;
}): MergeAction {
  const { url } = pullRequest;
  const { merging, error, permissionDenied, retryable, rejectedFor, reviewMissingFor } =
    states.entry(url);
  // The Server refused this head for lack of a review: show it as Review missing at
  // once, before the re-read status says so, instead of an error beside the title.
  const held =
    reviewMissingFor !== undefined &&
    reviewMissingFor === (pullRequest.headSha ?? '') &&
    pullRequest.reviewHead !== 'cleared';
  const shown: BranchPullRequest = held ? { ...pullRequest, reviewHead: 'missing' } : pullRequest;
  const { update } = states;
  const { checks } = pullRequest;
  const stateKey = [
    pullRequest.number,
    pullRequest.headSha ?? pullRequest.updatedAt ?? 'unknown',
    pullRequest.phase,
    pullRequest.pipeline,
    checks.completed,
    checks.total,
    checks.failed,
    checks.pending,
    pullRequest.mergeable === true
      ? 'mergeable'
      : pullRequest.mergeable === false
        ? 'blocked'
        : 'unknown',
    pullRequest.mergeState ?? 'no-state',
    String(pullRequest.viewerCanMerge),
    pullRequest.reviewHead ?? 'no-review-state',
  ].join(':');
  const pending = pullRequest.pipeline === 'running' || pullRequest.pipeline === 'pending';
  const rejected = !pending && rejectedFor === stateKey && error !== undefined;

  useEffect(() => {
    if (rejectedFor === undefined) return;
    if (!pending && rejectedFor === stateKey) return;
    update(url, { rejectedFor: undefined, error: undefined });
  }, [rejectedFor, pending, stateKey, update, url]);

  // A conflicting PR reads `unknown` with zero checks (GitHub builds no merge ref
  // for it), and `mergeable: null` right after a push means "still computing",
  // not blocked — both are resolved inside `pullRequestMergeButton`.
  const verdict = pullRequestMergeButton(
    (rejected && permissionDenied) || onMerge === undefined
      ? { ...shown, viewerCanMerge: false }
      : shown,
    { merging, mergeRejected: rejected, mergeRetryable: rejected && retryable },
  );
  const button: PullRequestMergeButton =
    onMerge === null && verdict.kind === 'merge'
      ? { kind: 'waiting', label: 'Checking…' }
      : verdict;
  const enabled = button.kind === 'merge';

  const repo = pullRequest.repository?.name ?? repositoryName;
  const prNumber = repo ? `${String(pullRequest.number)} in ${repo}` : String(pullRequest.number);
  const conflictTarget = pullRequest.baseRef ?? 'the base branch';
  const blockedLabels: Record<PullRequestBlockReason, string> = {
    permission: `A maintainer must merge pull request ${prNumber}`,
    rejected: `Merge blocked because the forge rejected pull request ${prNumber}`,
    conflict: `Merge blocked because pull request ${prNumber} conflicts with ${conflictTarget}`,
    ci_failed: `Merge blocked because CI failed for pull request ${prNumber}`,
    review_missing: `Merge held because pull request ${prNumber} has no Verity review`,
    blocked: `Merge blocked for pull request ${prNumber}`,
  };
  const accessibilityLabel =
    button.kind === 'blocked'
      ? blockedLabels[button.reason]
      : button.kind === 'refresh'
        ? `Refresh status of pull request ${prNumber}`
        : button.kind === 'waiting'
          ? `Merge unavailable for pull request ${prNumber}: ${pullRequestStatusText(pullRequest)}`
          : button.kind === 'closed'
            ? `Pull request ${prNumber} is ${pullRequest.phase}`
            : `Merge pull request ${prNumber}`;

  const merge = (): void => {
    if (!enabled || typeof onMerge !== 'function') return;
    void (async () => {
      update(url, { merging: true, error: undefined, rejectedFor: undefined });
      try {
        if (!(await confirmHint()) || !states.alive()) return;
        const result = await onMerge(
          pullRequest.number,
          pullRequest.repository?.id,
          pullRequest.headSha,
        );
        if (!result.ok && result.reviewMissing === true)
          update(url, { reviewMissingFor: pullRequest.headSha ?? '' });
        else if (!result.ok)
          update(url, {
            error: result.message,
            permissionDenied: result.permissionDenied === true,
            retryable: result.retryable === true,
            rejectedFor: stateKey,
          });
      } finally {
        // Also after a rejection: a spinner without a way out helps nobody.
        update(url, { merging: false });
      }
      // On success onMerge already refreshed the branch state; the post-merge
      // worktree reset and the agent's notification happen on the Server.
    })();
  };

  const refresh = (): void => {
    void confirmHint().then((proceed) => {
      if (!proceed) return;
      update(url, { rejectedFor: undefined, error: undefined });
      onRefresh();
    });
  };

  return {
    button,
    accessibilityLabel,
    enabled,
    error: rejected ? error : undefined,
    retryable: rejected && retryable,
    press: button.kind === 'refresh' ? refresh : merge,
  };
}
