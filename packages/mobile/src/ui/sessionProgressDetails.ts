import { isBlocking } from '../code-review-api.js';
import { pullRequestMergeButton } from './pullRequest.js';
import {
  progressPullRequestLabel,
  type ProgressPhase,
  type ProgressPhaseId,
  type ProgressPhaseState,
  type ProgressPullRequest,
  type ProgressReview,
  type SessionProgressInput,
  type SessionProgressView,
} from './sessionProgress.js';

/**
 * What the unfolded progress bar shows for one step (docs/session-progress.md):
 * a short status, the step's own list (the agent's tasks), label/value facts and
 * at most one link to the code host. Everything is read off data the bar already
 * has; a step without data says so instead of inventing detail.
 */
export interface ProgressItem {
  label: string;
  state: 'done' | 'running' | 'failed' | 'open';
}

export interface ProgressFact {
  label: string;
  value: string;
}

export interface ProgressDetail {
  status: string;
  items: ProgressItem[];
  facts: ProgressFact[];
  link?: { label: string; url: string } | undefined;
}

export interface ProgressDetailsInput<
  P extends ProgressPullRequest,
> extends SessionProgressInput<P> {
  /** The title of the session's plan, when it has one. */
  planTitle?: string | undefined;
}

const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;

/** "Passed earlier" for a result kept from the previous round. */
const STATE_STATUS: Record<ProgressPhaseState, string> = {
  pending: 'Not started',
  active: 'In progress',
  waiting: 'Waiting for you',
  done: 'Done',
  failed: 'Failed',
  ready: 'Ready',
  skipped: 'Skipped',
  'earlier-done': 'Passed earlier',
  'earlier-failed': 'Failed earlier',
  'also-running': 'Running',
};

function planDetail(
  input: ProgressDetailsInput<ProgressPullRequest>,
  state: ProgressPhaseState,
): ProgressDetail {
  const facts: ProgressFact[] = [];
  if (input.planTitle) facts.push({ label: 'Plan', value: input.planTitle });
  const review = input.mockups;
  if (review && review.screens.length > 0) {
    const screens = plural(review.screens.length, 'screen', 'screens');
    const states: Record<typeof review.state, string> = {
      pending: 'waiting for your review',
      revising: 'being revised',
      approved: 'approved',
    };
    facts.push({ label: 'Mockups', value: `${screens} · ${states[review.state]}` });
  } else if ((input.planMockups ?? 0) > 0) {
    facts.push({
      label: 'Mockups',
      value: `${plural(input.planMockups!, 'screen', 'screens')} planned`,
    });
  }
  const status =
    state === 'skipped'
      ? 'No plan'
      : state === 'waiting'
        ? 'Waiting for you'
        : state === 'done'
          ? 'Approved'
          : state === 'active'
            ? 'Planning'
            : STATE_STATUS[state];
  return { status, items: [], facts };
}

function codeDetail(
  input: ProgressDetailsInput<ProgressPullRequest>,
  state: ProgressPhaseState,
  current: ProgressPullRequest | undefined,
): ProgressDetail {
  const items: ProgressItem[] = (input.todo?.entries ?? []).map((entry) => ({
    label: entry.content,
    state:
      entry.status === 'completed' ? 'done' : entry.status === 'in_progress' ? 'running' : 'open',
  }));
  const facts: ProgressFact[] = [];
  if (input.branch) facts.push({ label: 'Branch', value: input.branch });
  facts.push({
    label: 'PR',
    value: current ? `${progressPullRequestLabel(current)} · ${current.title}` : 'None yet',
  });
  const status =
    state === 'active' ? (input.working ? 'In progress' : 'Paused') : STATE_STATUS[state];
  return { status, items, facts };
}

const REVIEW_STATUS: Record<ProgressReview['state'], string> = {
  passed: 'Passed',
  overridden: 'Overridden',
  running: 'Running',
  changes_requested: 'Changes requested',
  disputed: 'Disputed',
  round_limit: 'Round limit reached',
  secrets_found: 'Secret found',
  failed: 'Failed',
};

function reviewDetail(
  review: ProgressReview | undefined,
  state: ProgressPhaseState,
  current: ProgressPullRequest | undefined,
): ProgressDetail {
  // A cleared review of an earlier head does not clear the head the pull request
  // shows now: the lane waits on Review, and so does its tab.
  if (state === 'waiting' && current?.phase === 'open' && current.reviewHead === 'missing') {
    return {
      status: 'Review missing',
      items: [],
      facts: [
        {
          label: 'Head',
          value: current.headSha
            ? `${current.headSha.slice(0, 7)} has no Verity review`
            : 'No Verity review',
        },
      ],
    };
  }
  if (!review) {
    return {
      status: STATE_STATUS[state],
      items: [],
      facts: state === 'done' ? [{ label: 'Review', value: 'Checked before the push' }] : [],
    };
  }
  const blocking = review.findings.filter((finding) => isBlocking(finding.severity)).length;
  const facts: ProgressFact[] = [
    { label: 'Round', value: `${String(review.round)} of ${String(review.roundLimit)}` },
  ];
  if (review.findings.length > 0)
    facts.push({
      label: 'Findings',
      value:
        blocking > 0
          ? `${plural(review.findings.length, 'finding', 'findings')} · ${String(blocking)} blocking`
          : plural(review.findings.length, 'finding', 'findings'),
    });
  if (review.error) facts.push({ label: 'Error', value: review.error });
  return { status: REVIEW_STATUS[review.state], items: [], facts };
}

function checkCounts(pr: ProgressPullRequest): string {
  const { checks } = pr;
  const parts = [`${String(checks.successful)} passed`];
  if (checks.failed > 0) parts.push(`${String(checks.failed)} failed`);
  if (checks.pending > 0) parts.push(`${String(checks.pending)} running`);
  return `${parts.join(' · ')} of ${String(checks.total)}`;
}

const openLink = (pr: ProgressPullRequest) => ({
  label: `Open ${progressPullRequestLabel(pr)}`,
  url: pr.url,
});

function ciDetail(state: ProgressPhaseState, pr: ProgressPullRequest | undefined): ProgressDetail {
  if (pr === undefined) return { status: 'Waiting for a pull request', items: [], facts: [] };
  const facts: ProgressFact[] = [];
  // After the merge the counts describe the workflows of the merge commit:
  // they belong to Release, never to the head's CI.
  if (pr.phase === 'open' && pr.checks.total > 0)
    facts.push({ label: 'Checks', value: checkCounts(pr) });
  if (pr.phase === 'open' && pr.headSha)
    facts.push({ label: 'Commit', value: pr.headSha.slice(0, 7) });
  if (state === 'earlier-done' || state === 'earlier-failed')
    facts.push({ label: 'Note', value: 'Result of the previous round' });
  // The lane marks one step at a time; this one may run beside it.
  const running = pr.phase === 'open' && (pr.pipeline === 'running' || pr.pipeline === 'pending');
  const status =
    state === 'active' || running
      ? 'Running'
      : state === 'failed'
        ? 'Failed'
        : state === 'done'
          ? 'Passed'
          : state === 'pending'
            ? 'Waiting for checks'
            : STATE_STATUS[state];
  return { status, items: [], facts, link: openLink(pr) };
}

function mergeDetail(
  state: ProgressPhaseState,
  pr: ProgressPullRequest | undefined,
): ProgressDetail {
  if (pr === undefined) return { status: 'Waiting for a pull request', items: [], facts: [] };
  const facts: ProgressFact[] = [];
  if (pr.baseRef) facts.push({ label: 'Into', value: pr.baseRef });
  let status: string;
  if (pr.phase === 'merged') status = 'Merged';
  else if (pr.phase === 'closed') status = 'Closed without merge';
  else if (state === 'failed') status = 'Merge conflict';
  else if (state === 'ready') status = 'Ready to merge';
  else {
    const button = pullRequestMergeButton(pr, { merging: false, mergeRejected: false });
    // A pull request the code host would merge but the lane holds back is one
    // the agent is reworking: the merge waits for that round, not for CI.
    status =
      button.kind === 'blocked'
        ? button.label
        : button.kind === 'refresh'
          ? 'Status unavailable'
          : button.kind === 'merge'
            ? 'Waiting for the current round'
            : // Checks passed but the code host has not decided yet whether it merges.
              pr.pipeline === 'success'
              ? 'Checking mergeability'
              : 'Waiting for CI';
  }
  return { status, items: [], facts, link: openLink(pr) };
}

function releaseDetail(
  state: ProgressPhaseState,
  pr: ProgressPullRequest | undefined,
): ProgressDetail {
  if (pr === undefined || pr.phase === 'open')
    return { status: 'Waiting for the merge', items: [], facts: [] };
  if (pr.phase === 'closed') return { status: 'Skipped', items: [], facts: [] };
  if (state === 'skipped')
    return {
      status: 'No workflows',
      items: [],
      facts: [{ label: 'Workflows', value: 'None ran after the merge' }],
      link: openLink(pr),
    };
  const running = pr.pipeline === 'running' || pr.pipeline === 'pending';
  const status = running ? 'Running' : state === 'failed' ? 'Failed' : 'Passed';
  return {
    status,
    items: [],
    facts: [{ label: 'Workflows', value: checkCounts(pr) }],
    link: openLink(pr),
  };
}

/** Every step's details for the unfolded bar, in lane order. */
export function sessionProgressDetails<P extends ProgressPullRequest>(
  input: ProgressDetailsInput<P>,
  view: SessionProgressView<P>,
): Record<ProgressPhaseId, ProgressDetail> {
  const state = (id: ProgressPhaseId) => view.phases.find((phase) => phase.id === id)!.state;
  const pr = view.pullRequest;
  return {
    plan: planDetail(input, state('plan')),
    code: codeDetail(input, state('code'), pr),
    review: reviewDetail(view.review, state('review'), pr),
    ci: ciDetail(state('ci'), pr),
    merge: mergeDetail(state('merge'), pr),
    release: releaseDetail(state('release'), pr),
  };
}

/**
 * The step the chevron unfolds to: the first one that is running, failed, ready
 * or waiting for the person, else the last one that finished.
 */
export function currentProgressPhase(phases: readonly ProgressPhase[]): ProgressPhaseId {
  const live = phases.find((phase) =>
    ['active', 'failed', 'ready', 'waiting'].includes(phase.state),
  );
  if (live) return live.id;
  const finished = phases.filter(
    (phase) => phase.state === 'done' || phase.state === 'earlier-done',
  );
  return (finished.at(-1) ?? phases[0]!).id;
}
