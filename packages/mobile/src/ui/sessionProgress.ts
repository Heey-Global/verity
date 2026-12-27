import type { MockupReview } from '../api.js';
import { isBlocking, type CodeReviewReceipt } from '../code-review-api.js';
import { mockupProgress } from './mockups.js';
import type { PlanView } from './plan.js';
import type { Row } from './transcriptRows.js';
import {
  isPullRequestConflicted,
  pullRequestMergeButton,
  type PullRequestStatusView,
} from './pullRequest.js';

/**
 * The session progress bar above the composer: one lane for what the agent is
 * doing (Plan · Code · Review | CI · Merge · Release) and, above it, one line for
 * what only the person can do. The rule that keeps the two apart: the lane never
 * carries a button, and every action — Merge included — sits in the "for you"
 * line, so a button never moves between the two depending on what the agent
 * started next.
 *
 * The lane tells one story, that of one branch: the one under review, else the
 * one the session has checked out. A task can open several pull requests and
 * earlier ones keep running after the agent moved on; the sheet lists all of them,
 * grouped by who has to act. At most one phase is `active` at a time.
 */

export type ProgressPhaseId = 'plan' | 'code' | 'review' | 'ci' | 'merge' | 'release';

/**
 * - `skipped`: the phase does not apply here (no plan for a small fix, no
 *   Actions after a merge), drawn faint instead of being removed so the lane
 *   keeps its shape across sessions.
 * - `earlier-done` / `earlier-failed`: the result of a previous round, kept
 *   faint while the agent works on the pull request again.
 * - `also-running`: runs beside the phase in progress, such as CI of the pushed head
 *   while the next one is under review. Not `pending`, which would deny that it runs.
 */
export type ProgressPhaseState =
  | 'pending'
  | 'active'
  | 'waiting'
  | 'done'
  | 'failed'
  | 'ready'
  | 'skipped'
  | 'earlier-done'
  | 'earlier-failed'
  | 'also-running';

export interface ProgressPhase {
  id: ProgressPhaseId;
  label: string;
  state: ProgressPhaseState;
}

export const PROGRESS_PHASES: readonly { id: ProgressPhaseId; label: string }[] = [
  { id: 'plan', label: 'Plan' },
  { id: 'code', label: 'Code' },
  { id: 'review', label: 'Review' },
  { id: 'ci', label: 'CI' },
  { id: 'merge', label: 'Merge' },
  { id: 'release', label: 'Release' },
];

/** The phases that belong to a pull request rather than to the task. */
export const PULL_REQUEST_PHASES: readonly ProgressPhaseId[] = ['ci', 'merge', 'release'];

export interface ProgressPullRequest extends PullRequestStatusView {
  number: number;
  title: string;
  url: string;
  headSha?: string | undefined;
  /** Its branch; absent from an older server or for a row not found by branch. */
  headRef?: string | undefined;
  updatedAt?: string | undefined;
  completedAt?: string | undefined;
  repository?: { id?: string; name: string; isDefault: boolean } | undefined;
}

export type ProgressTone = 'busy' | 'attention' | 'success' | 'muted';

export type ProgressGlyph = 'plan' | 'code' | 'review' | 'ci' | 'merge' | 'release' | 'closed';

export type ProgressNeed<P extends ProgressPullRequest = ProgressPullRequest> =
  /** Post-merge Actions failed: the change is already in the default branch. */
  | { kind: 'release'; pullRequest: P }
  | { kind: 'mockups'; title: string; subtitle: string }
  | { kind: 'merge'; pullRequest: P }
  /** An open pull request the agent is not working on is blocked; until the
   *  Server queues such repairs itself, the person hands it to the agent. */
  | { kind: 'fix'; pullRequest: P; reason: 'conflict' | 'ci_failed' }
  /** The pull request's newest commit has no passed Verity review, so Verity
   *  will not merge it; the person asks the agent to review it. */
  | { kind: 'review'; pullRequest: P };

export type ProgressGroupId = 'for-you' | 'needs-fixing' | 'running' | 'done';

export interface ProgressGroup<P extends ProgressPullRequest = ProgressPullRequest> {
  id: ProgressGroupId;
  title: string;
  pullRequests: P[];
}

export interface SessionProgressView<P extends ProgressPullRequest = ProgressPullRequest> {
  phases: ProgressPhase[];
  glyph: ProgressGlyph;
  tone: ProgressTone;
  title: string;
  meta: string;
  /** The pull request the lane's right part describes, if any. */
  pullRequest: P | undefined;
  /** Most urgent first; the first one is the line above the bar. */
  needs: ProgressNeed<P>[];
  groups: ProgressGroup<P>[];
  /** The Server review the lane counts: the one of the branch it follows. */
  review?: ProgressReview | undefined;
}

export interface SessionProgressInput<P extends ProgressPullRequest> {
  pullRequests: readonly P[];
  /** The session's planning state; `planWaiting` when a proposal awaits a decision. */
  planning: 'active' | 'implemented' | 'discarded' | undefined;
  planWaiting: boolean;
  mockups: MockupReview | undefined;
  /** How many screens the session's plan lists under Mockups; 0 or absent without. */
  planMockups?: number | undefined;
  /** The agent's latest task list (its last `TodoWrite`), for "Task 3 of 5". */
  todo: PlanView | null;
  /** The open pull request of the branch the session works on, by number. */
  branchPullRequest: number | undefined;
  /** The branch checked out in the session's worktree. */
  branch?: string | undefined;
  /** That branch has commits of its own that no finished pull request covers. */
  branchWork?: boolean | undefined;
  working: boolean;
  /** The Server's newest code review of the session's branch, when it reviews. */
  review?: ProgressReview | null | undefined;
}

/** What the bar needs of a Server code review receipt (docs/code-review-receipts.md). */
export interface ProgressReview {
  state: CodeReviewReceipt['state'];
  round: number;
  roundLimit: number;
  findings: readonly { severity: string }[];
  error: string | null;
  /** The branch it reviewed. */
  branch?: string | undefined;
  /** The commit it reviewed. */
  headSha?: string | undefined;
}

/** "verity #3583", or "#3583" for the project's own repository. */
export function progressPullRequestLabel(
  pr: Pick<ProgressPullRequest, 'number' | 'repository'>,
): string {
  return pr.repository && !pr.repository.isDefault
    ? `${pr.repository.name} #${String(pr.number)}`
    : `#${String(pr.number)}`;
}

const MERGE_INPUT = { merging: false, mergeRejected: false } as const;

function ciRunning(pr: ProgressPullRequest): boolean {
  return pr.pipeline === 'running' || pr.pipeline === 'pending';
}

function hasReleaseRuns(pr: ProgressPullRequest): boolean {
  return pr.checks.total > 0 || ciRunning(pr) || pr.pipeline === 'failure';
}

// For a merged pull request the Server reports the workflow runs of its merge
// commit, not the head's checks (`workflowRunCounts` in server github.ts), so
// these describe what ran after the merge.
function releaseFailed(pr: ProgressPullRequest): boolean {
  return pr.phase === 'merged' && pr.pipeline === 'failure';
}

function blockedReason(pr: ProgressPullRequest): 'conflict' | 'ci_failed' | undefined {
  if (pr.phase !== 'open') return undefined;
  if (isPullRequestConflicted(pr)) return 'conflict';
  if (pr.pipeline === 'failure') return 'ci_failed';
  return undefined;
}

/** Verity's review lock holds the head of an otherwise mergeable pull request: no
 *  conflict or failed CI comes first, those are the agent's to fix. */
function reviewMissing(pr: ProgressPullRequest): boolean {
  const verdict = pullRequestMergeButton({ ...pr, viewerCanMerge: true }, MERGE_INPUT);
  return verdict.kind === 'blocked' && verdict.reason === 'review_missing';
}

function mergeReady(pr: ProgressPullRequest): boolean {
  return pr.phase === 'open' && pullRequestMergeButton(pr, MERGE_INPUT).kind === 'merge';
}

/**
 * What only a person can resolve about merging an open pull request besides a
 * plain merge: it needs a maintainer, the code host blocks it (protection rules,
 * required reviews), or its status cannot be read and wants a refresh. Conflicts
 * and failed CI are the agent's to fix, not the person's.
 */
type MergeHold = 'permission' | 'blocked' | 'refresh';

function mergeHold(pr: ProgressPullRequest): MergeHold | undefined {
  if (pr.phase !== 'open' || blockedReason(pr)) return undefined;
  const verdict = pullRequestMergeButton(pr, MERGE_INPUT);
  if (verdict.kind === 'refresh') return 'refresh';
  if (verdict.kind !== 'blocked') return undefined;
  // A missing review is its own need: one tap asks the agent, no merge control.
  if (verdict.reason === 'review_missing') return undefined;
  return verdict.reason === 'permission' ? 'permission' : 'blocked';
}

/** Whether the "for you" line carries this pull request's merge control. */
function mergeOffered(pr: ProgressPullRequest): boolean {
  return mergeReady(pr) || mergeHold(pr) !== undefined;
}

const HOLD_STATUS: Record<MergeHold, { text: string; tone: ProgressTone }> = {
  permission: { text: 'Maintainer must merge', tone: 'muted' },
  blocked: { text: 'Merge blocked', tone: 'attention' },
  refresh: { text: 'Status unavailable', tone: 'muted' },
};

function time(pr: ProgressPullRequest): number {
  const value = Date.parse(pr.completedAt ?? pr.updatedAt ?? '');
  return Number.isNaN(value) ? 0 : value;
}

const isOwn = (pr: ProgressPullRequest) => pr.repository?.isDefault !== false;
const isFinished = (pr: ProgressPullRequest) => pr.phase !== 'open';

/** The branch's own pull request, an open one before a finished one. */
function pullRequestOf<P extends ProgressPullRequest>(
  pullRequests: readonly P[],
  branch: string | undefined,
): P | undefined {
  if (branch === undefined) return undefined;
  const own = pullRequests
    .filter((pr) => isOwn(pr) && pr.headRef === branch)
    .sort((a, b) => b.number - a.number);
  return own.find((pr) => pr.phase === 'open') ?? own[0];
}

/** Running, waiting for the person or failed: the review still decides something. */
function isOpenReview(review: ProgressReview | null | undefined): review is ProgressReview {
  return review != null && review.state !== 'passed' && review.state !== 'overridden';
}

/**
 * The branch the lane follows and its pull request. An open review names the branch
 * being worked on, which can differ from the checked-out one; otherwise it is the
 * checked-out branch. Without a pull request of its own, work on that branch (an
 * open task list, commits, a review) keeps the lane free of any other pull request:
 * an earlier one would claim "Released" for work that has only begun. Only a branch
 * without work falls back to the newest open pull request, else the most recently
 * finished one, so a merge stays visible through its release. The choice does not
 * depend on whether the agent is running right now, or the lane would jump each
 * time a turn starts or ends.
 */
function followedWork<P extends ProgressPullRequest>(
  input: SessionProgressInput<P>,
): { pullRequest: P | undefined; review: ProgressReview | undefined } {
  const { pullRequests, branch, branchPullRequest } = input;
  const review = input.review ?? undefined;
  // An older server does not name the branch of a pull request.
  const unnamed = pullRequests.find(
    (pr) => pr.headRef === undefined && pr.number === branchPullRequest && isOwn(pr),
  );
  const ownOf = (name: string | undefined) =>
    pullRequestOf(pullRequests, name) ??
    (name === undefined || branch === undefined || name === branch ? unnamed : undefined);
  const reviewed = ownOf(review?.branch);
  const newWork = input.todo !== null;
  // A review ends with its pull request, unless the branch is used again: a review
  // running now, or one beside a new task list, belongs to the next pull request.
  const openReview =
    isOpenReview(review) &&
    !(reviewed && isFinished(reviewed) && review.state !== 'running' && !newWork);
  const followed = openReview ? (review.branch ?? branch) : branch;
  const own = ownOf(followed);
  const reviewFor = (pr: P | undefined) => {
    if (pr && isFinished(pr)) return undefined;
    const subject = pr?.headRef ?? followed;
    return review?.branch === undefined || subject === undefined || review.branch === subject
      ? review
      : undefined;
  };
  // A finished pull request does not hold the lane once the agent works through a
  // new task list on its branch, or that work is under review.
  if (own && (!isFinished(own) || !(newWork || (openReview && review.branch !== undefined))))
    return { pullRequest: own, review: reviewFor(own) };
  if (
    newWork ||
    (openReview && review.branch !== undefined) ||
    (input.branchWork === true && own === undefined)
  )
    return {
      pullRequest: undefined,
      review: own && !openReview ? undefined : reviewFor(undefined),
    };
  // Without repository details a pull request belongs to the project's own one.
  const foreign = (pr: P) => (isOwn(pr) ? 0 : 1);
  const other =
    [...pullRequests]
      .sort((a, b) => foreign(a) - foreign(b) || b.number - a.number)
      .find((pr) => pr.phase === 'open') ??
    [...pullRequests].sort((a, b) => foreign(a) - foreign(b) || time(b) - time(a))[0];
  return { pullRequest: other, review: reviewFor(other) };
}

/** Whether the pull request belongs to the branch the session works on. */
function onBranch(
  pr: ProgressPullRequest,
  input: Pick<SessionProgressInput<ProgressPullRequest>, 'branch' | 'branchPullRequest'>,
): boolean {
  if (!isOwn(pr)) return false;
  return pr.headRef !== undefined && input.branch !== undefined
    ? pr.headRef === input.branch
    : pr.number === input.branchPullRequest;
}

function mockupsWaiting(review: MockupReview | undefined): boolean {
  return (
    review !== undefined &&
    review.screens.length > 0 &&
    (review.state === 'pending' || review.state === 'revising')
  );
}

/**
 * The mockups of an accepted plan belong to the plan: from "Build mockups" until
 * their review ends, the lane stays in Plan and Code waits. A pull request ends it
 * too, so a session whose round never reached the review does not hang in Plan.
 */
function mockupsBuilding(input: SessionProgressInput<ProgressPullRequest>): boolean {
  return (
    input.planning === 'implemented' &&
    (input.planMockups ?? 0) > 0 &&
    input.mockups?.state !== 'approved' &&
    input.pullRequests.length === 0
  );
}

function planPhase(input: SessionProgressInput<ProgressPullRequest>): ProgressPhaseState {
  if (input.planWaiting || mockupsWaiting(input.mockups)) return 'waiting';
  if (input.planning === 'active' || mockupsBuilding(input)) return 'active';
  if (input.planning === 'implemented' || input.mockups?.state === 'approved') return 'done';
  return 'skipped';
}

function ciPhase(pr: ProgressPullRequest): ProgressPhaseState {
  if (pr.phase === 'merged') return 'done';
  if (pr.phase === 'closed') return 'skipped';
  if (ciRunning(pr)) return 'active';
  if (pr.pipeline === 'failure') return 'failed';
  if (pr.pipeline === 'success') return 'done';
  return 'pending';
}

function mergePhase(pr: ProgressPullRequest): ProgressPhaseState {
  if (pr.phase === 'merged') return 'done';
  if (pr.phase === 'closed') return 'skipped';
  if (isPullRequestConflicted(pr)) return 'failed';
  return mergeReady(pr) ? 'ready' : 'pending';
}

function releasePhase(pr: ProgressPullRequest): ProgressPhaseState {
  if (pr.phase !== 'merged') return pr.phase === 'closed' ? 'skipped' : 'pending';
  if (!hasReleaseRuns(pr)) return 'skipped';
  if (ciRunning(pr)) return 'active';
  return pr.pipeline === 'failure' ? 'failed' : 'done';
}

function earlier(state: ProgressPhaseState): ProgressPhaseState {
  if (state === 'done') return 'earlier-done';
  if (state === 'failed') return 'earlier-failed';
  return 'pending';
}

function needsOf<P extends ProgressPullRequest>(input: SessionProgressInput<P>): ProgressNeed<P>[] {
  const needs: ProgressNeed<P>[] = [];
  for (const pr of input.pullRequests)
    if (releaseFailed(pr)) needs.push({ kind: 'release', pullRequest: pr });
  const review = input.mockups;
  if (review && review.state === 'pending' && review.screens.length > 0) {
    // Marks never start the build: the line stays until the person tells the
    // agent in the chat, or a changed mind would have nowhere to go.
    needs.push({
      kind: 'mockups',
      title: `Mockups · ${String(review.screens.length)} ${review.screens.length === 1 ? 'screen' : 'screens'}`,
      subtitle: mockupProgress(review),
    });
  }
  for (const pr of input.pullRequests)
    // Not while the agent works on it again: that head is about to be replaced.
    if (mergeOffered(pr) && !reworking(pr, input)) needs.push({ kind: 'merge', pullRequest: pr });
  // While the Server reviews, the bar says so; asking again would add nothing.
  const reviewing = input.review?.state === 'running';
  for (const pr of input.pullRequests)
    if (reviewMissing(pr) && !reworking(pr, input) && !reviewing)
      needs.push({ kind: 'review', pullRequest: pr });
  for (const pr of input.pullRequests) {
    const reason = blockedReason(pr);
    // The agent already works on the pull request of its branch.
    if (reason && !reworking(pr, input)) needs.push({ kind: 'fix', pullRequest: pr, reason });
  }
  return needs;
}

function groupsOf<P extends ProgressPullRequest>(pullRequests: readonly P[]): ProgressGroup<P>[] {
  const groups: ProgressGroup<P>[] = [
    { id: 'for-you', title: 'For you', pullRequests: [] },
    { id: 'needs-fixing', title: 'Needs fixing', pullRequests: [] },
    { id: 'running', title: 'Running', pullRequests: [] },
    { id: 'done', title: 'Done', pullRequests: [] },
  ];
  const into = (id: ProgressGroupId, pr: P) =>
    groups.find((group) => group.id === id)!.pullRequests.push(pr);
  for (const pr of [...pullRequests].sort((a, b) => b.number - a.number)) {
    if (releaseFailed(pr) || mergeOffered(pr) || reviewMissing(pr)) into('for-you', pr);
    else if (blockedReason(pr)) into('needs-fixing', pr);
    else if (pr.phase === 'open' || (pr.phase === 'merged' && ciRunning(pr))) into('running', pr);
    else into('done', pr);
  }
  return groups.filter((group) => group.pullRequests.length > 0);
}

/**
 * The task list the agent works through now: the newest one of its latest turn,
 * while entries are still open. A list left unfinished before the person's last
 * message is history — counting it would hold the lane on work long abandoned.
 */
export function openTaskList(rows: readonly Row[]): PlanView | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind === 'message' && row.message.kind === 'user-text') return null;
    if (row.kind === 'plan') return row.plan.completed < row.plan.entries.length ? row.plan : null;
  }
  return null;
}

/**
 * Whether the newest review is of a commit that will replace the pull request's head.
 * A passed review may also be older than the head. So it counts only for a blocked pull
 * request whose own head is not known to lack a review: a merge, or the fix of a head
 * pushed after the review, must stay offered.
 */
function headBeingReplaced(
  pr: ProgressPullRequest,
  review: ProgressReview | null | undefined,
): boolean {
  return (
    review != null &&
    isOwn(pr) &&
    pr.headRef !== undefined &&
    pr.headRef === review.branch &&
    pr.headSha !== undefined &&
    review.headSha !== undefined &&
    pr.headSha !== review.headSha &&
    (isOpenReview(review) || (blockedReason(pr) !== undefined && pr.reviewHead !== 'missing'))
  );
}

/**
 * Whether the agent is reworking the pull request right now: a running turn with an
 * open task list on its branch, or with a review of the commit that comes next. Only
 * then is its merge withheld — a list left unfinished after the turn must not keep the
 * person from merging.
 */
function reworking(pr: ProgressPullRequest, input: SessionProgressInput<ProgressPullRequest>) {
  return (
    pr.phase === 'open' &&
    input.working &&
    ((onBranch(pr, input) && input.todo !== null) || headBeingReplaced(pr, input.review))
  );
}

function taskMeta(todo: PlanView | null): string | undefined {
  if (todo === null || todo.entries.length === 0) return undefined;
  const next = Math.min(todo.completed + 1, todo.entries.length);
  return `Task ${String(next)} of ${String(todo.entries.length)}`;
}

const blockingCount = (review: ProgressReview) =>
  review.findings.filter((finding) => isBlocking(finding.severity)).length;

/**
 * The review phase and, unless the review cleared, the status line it decides.
 * A review that asks for changes while the agent works on them is the agent's
 * next round, not something for the person.
 */
function reviewStatus(
  review: ProgressReview,
  working: boolean,
  todo: PlanView | null,
): {
  phase: ProgressPhaseState;
  reworking?: boolean;
  line?: { glyph: ProgressGlyph; tone: ProgressTone; title: string; meta: string };
} {
  const round = `round ${String(review.round)} of ${String(review.roundLimit)}`;
  const blocking = blockingCount(review);
  const open =
    blocking === 0
      ? ''
      : ` · ${blocking === 1 ? '1 blocking point' : `${String(blocking)} blocking points`} open`;
  // Findings, a secret or a failed review the agent works on are its next round.
  const rework = (fixing: string) => ({
    phase: 'earlier-failed' as const,
    reworking: true,
    line: {
      glyph: 'code' as const,
      tone: 'busy' as const,
      title: todo?.current ?? fixing,
      meta: round,
    },
  });
  switch (review.state) {
    case 'passed':
    case 'overridden':
      return { phase: 'done' };
    case 'running':
      return {
        phase: 'active',
        line: { glyph: 'review', tone: 'busy', title: 'Reviewing', meta: round },
      };
    case 'changes_requested':
      return working
        ? rework('Fixing review findings')
        : {
            phase: 'failed',
            line: {
              glyph: 'review',
              tone: 'attention',
              title: 'Review found issues',
              meta: `${round}${open}`,
            },
          };
    case 'disputed':
      return {
        phase: 'waiting',
        line: {
          glyph: 'review',
          tone: 'muted',
          title: 'Review dispute',
          meta: `${round} · waiting for a decision`,
        },
      };
    case 'round_limit':
      return {
        phase: 'failed',
        line: {
          glyph: 'review',
          tone: 'attention',
          title: 'Review limit reached',
          meta: `${String(review.round)} of ${String(review.roundLimit)} rounds${open}`,
        },
      };
    case 'secrets_found':
      if (working) return rework('Removing the secret');
      return {
        phase: 'failed',
        line: {
          glyph: 'review',
          tone: 'attention',
          title: 'Secret found',
          meta: 'Never pushed; the agent removes it',
        },
      };
    case 'failed':
      if (working) return rework('Working');
      return {
        phase: 'failed',
        line: {
          glyph: 'review',
          tone: 'attention',
          title: 'Review failed',
          meta: review.error ?? round,
        },
      };
  }
}

/**
 * The bar's whole state, or null when the session has nothing to show: no pull
 * request, no plan, no mockups, no open task list and no commits on its branch — a
 * conversation, not a change. Pull requests alone keep the bar, so nothing waiting for the person
 * disappears while the agent answers a question.
 */
export function sessionProgress<P extends ProgressPullRequest>(
  input: SessionProgressInput<P>,
): SessionProgressView<P> | null {
  const { pullRequest: current, review } = followedWork(input);
  const plan = planPhase(input);
  // A finished plan alone is history, not progress; a review that has not cleared
  // is not — it may wait for the person.
  const reviewOpen = isOpenReview(review);
  if (
    current === undefined &&
    (plan === 'skipped' || plan === 'done') &&
    input.todo === null &&
    input.branchWork !== true &&
    !reviewOpen
  )
    return null;
  const needs = needsOf(input);
  const groups = groupsOf(input.pullRequests);
  const state: Record<ProgressPhaseId, ProgressPhaseState> = {
    plan,
    code: 'pending',
    review: 'pending',
    ci: 'pending',
    merge: 'pending',
    release: 'pending',
  };
  let glyph: ProgressGlyph = 'code';
  let tone: ProgressTone;
  let title: string;
  let meta: string;
  const task = taskMeta(input.todo);

  if (current === undefined) {
    state.code = 'active';
    title = input.todo?.current ?? (input.working ? 'Working' : 'Waiting');
    meta = task ?? (input.branchWork ? 'No pull request yet' : '');
    tone = input.working ? 'busy' : 'muted';
  } else {
    const label = progressPullRequestLabel(current);
    state.code = 'done';
    // Every push passed the pre-push review gate; the Server reports reviews
    // itself once the review moves there, until then a pushed head counts.
    state.review = 'done';
    state.ci = ciPhase(current);
    state.merge = mergePhase(current);
    state.release = releasePhase(current);
    const { checks } = current;
    if (reworking(current, input) && !ciRunning(current)) {
      // Another round on the same pull request — an open task list or a review of
      // its next commit, not a question answered: earlier results stay, faint.
      state.code = 'active';
      state.review = 'pending';
      state.ci = earlier(state.ci);
      state.merge = 'pending';
      glyph = 'code';
      tone = 'busy';
      title = input.todo?.current ?? 'Working';
      meta = task ? `${task} · ${label}` : label;
    } else if (current.phase === 'closed') {
      glyph = 'closed';
      tone = 'muted';
      title = 'Closed';
      meta = label;
    } else if (current.phase === 'merged') {
      glyph = 'release';
      if (state.release === 'active') {
        tone = 'busy';
        title = 'Release running';
        meta = `${label} · ${String(checks.completed)}/${String(checks.total)}`;
      } else if (state.release === 'failed') {
        tone = 'attention';
        title = 'Release failed';
        meta = `${label} · ${String(checks.failed)} failed`;
      } else {
        glyph = 'merge';
        tone = 'success';
        title = state.release === 'done' ? 'Released' : 'Merged';
        meta = label;
      }
    } else if (state.ci === 'active') {
      glyph = 'ci';
      tone = 'busy';
      title = 'CI running';
      meta =
        checks.total > 0
          ? `${label} · ${String(checks.completed)}/${String(checks.total)}`
          : `${label} · waiting for checks`;
    } else if (state.merge === 'failed') {
      glyph = 'merge';
      tone = 'attention';
      title = 'Merge conflict';
      meta = `${label} · ${current.baseRef ?? 'base branch'}`;
    } else if (state.ci === 'failed') {
      glyph = 'ci';
      tone = 'attention';
      title = 'CI failed';
      meta = `${label} · ${String(checks.failed)} failed`;
    } else if (reviewMissing(current)) {
      state.review = 'waiting';
      glyph = 'review';
      tone = 'attention';
      title = 'Review missing';
      meta = current.headSha
        ? `${label} · ${current.headSha.slice(0, 7)} has no Verity review`
        : `${label} · no Verity review`;
    } else if (state.merge === 'ready') {
      glyph = 'merge';
      tone = 'success';
      title = 'Ready to merge';
      meta = label;
    } else {
      const hold = mergeHold(current);
      glyph = 'merge';
      tone = hold ? HOLD_STATUS[hold].tone : 'muted';
      title = hold ? HOLD_STATUS[hold].text : 'Checking';
      meta = label;
    }
  }
  // The Server's review of the branch, until its pull request is merged or closed.
  if (review) {
    const status = reviewStatus(review, input.working, input.todo);
    // A cleared receipt of an earlier head does not clear the one the PR shows now.
    state.review =
      !status.line && current !== undefined && reviewMissing(current) ? 'waiting' : status.phase;
    if (status.line) {
      state.code = status.reworking ? 'active' : 'done';
      ({ glyph, tone, title, meta } = status.line);
    } else if (current === undefined && input.todo === null) {
      // Cleared, and the pull request comes next.
      state.code = 'done';
      glyph = 'review';
      title = review.state === 'passed' ? 'Review passed' : 'Review overridden';
      meta = 'No pull request yet';
    } else if (current === undefined) {
      // The agent works on: the result belongs to the previous round.
      state.review = 'earlier-done';
    }
  }
  // A plan or mockups waiting decide the status line; the lane keeps showing
  // the branch's pull request, so it never contradicts the line above it.
  if (plan === 'waiting' || plan === 'active') {
    if (current === undefined) state.code = 'pending';
    glyph = 'plan';
    tone = plan === 'waiting' ? 'muted' : 'busy';
    if (input.mockups && mockupsWaiting(input.mockups)) {
      title = input.mockups.state === 'revising' ? 'Revising mockups' : 'Mockups ready';
      meta =
        input.mockups.state === 'revising'
          ? 'Your comments were sent'
          : `${String(input.mockups.screens.length)} ${input.mockups.screens.length === 1 ? 'screen' : 'screens'} · waiting for you`;
    } else if (input.planWaiting) {
      title = 'Plan ready';
      meta = 'Waiting for you';
    } else if (mockupsBuilding(input)) {
      const screens = input.planMockups ?? 0;
      title = input.working ? 'Building mockups' : 'Mockups planned';
      meta = `${String(screens)} ${screens === 1 ? 'screen' : 'screens'}`;
      if (!input.working) tone = 'muted';
    } else {
      title = 'Planning';
      meta = '';
    }
  }

  // One step at a time: the earliest active phase is what the status line names. A
  // later one, such as CI still running on a head a new review is about to replace,
  // is drawn faint, and the status line adds the pull request it belongs to.
  const [, ...later] = PROGRESS_PHASES.filter(({ id }) => state[id] === 'active');
  for (const { id } of later) state[id] = 'also-running';
  const beside = later.find(({ id }) => PULL_REQUEST_PHASES.includes(id));
  if (current && beside)
    meta = [meta, `${progressPullRequestLabel(current)} ${beside.label} running`]
      .filter(Boolean)
      .join(' · ');

  return {
    phases: PROGRESS_PHASES.map(({ id, label }) => ({ id, label, state: state[id] })),
    glyph,
    tone,
    title,
    meta,
    pullRequest: current,
    needs,
    groups,
    review,
  };
}

/** The lane of one pull request in the sheet: CI · Merge · Release. */
export function pullRequestPhases(pr: ProgressPullRequest): ProgressPhase[] {
  const state: Partial<Record<ProgressPhaseId, ProgressPhaseState>> = {
    ci: ciPhase(pr),
    merge: mergePhase(pr),
    release: releasePhase(pr),
  };
  return PROGRESS_PHASES.filter(({ id }) => PULL_REQUEST_PHASES.includes(id)).map(
    ({ id, label }) => ({ id, label, state: state[id]! }),
  );
}

/** The short status beside a pull request in the sheet. */
export function pullRequestProgressStatus(pr: ProgressPullRequest): {
  text: string;
  tone: ProgressTone;
} {
  if (releaseFailed(pr)) return { text: 'Release failed', tone: 'attention' };
  if (pr.phase === 'merged')
    return ciRunning(pr)
      ? { text: 'Release running', tone: 'busy' }
      : { text: hasReleaseRuns(pr) ? 'Released' : 'Merged', tone: 'success' };
  if (pr.phase === 'closed') return { text: 'Closed', tone: 'muted' };
  const reason = blockedReason(pr);
  if (reason === 'conflict') return { text: 'Merge conflict', tone: 'attention' };
  if (reason === 'ci_failed') return { text: 'CI failed', tone: 'attention' };
  if (ciRunning(pr)) return { text: 'CI running', tone: 'busy' };
  if (mergeReady(pr)) return { text: 'Ready to merge', tone: 'success' };
  const hold = mergeHold(pr);
  if (hold) return HOLD_STATUS[hold];
  return { text: 'Checking', tone: 'muted' };
}

/** The fixed message "Request review" sends the agent for a head without a receipt. */
export function reviewPrompt(
  pr: Pick<ProgressPullRequest, 'number' | 'url' | 'repository' | 'headSha'>,
): string {
  const label = progressPullRequestLabel(pr);
  const head = pr.headSha ? ` ${pr.headSha.slice(0, 9)}` : '';
  return `The newest commit${head} of pull request ${label} (${pr.url}) has no passed Verity review, so Verity will not merge it. Check out its branch, run \`verity review run\` and handle the findings.`;
}

/** The message that hands a blocked pull request to the agent. */
export function fixPrompt(pr: ProgressPullRequest, reason: 'conflict' | 'ci_failed'): string {
  const label = progressPullRequestLabel(pr);
  return reason === 'conflict'
    ? `Pull request ${label} (${pr.url}) conflicts with ${pr.baseRef ?? 'its base branch'}. Resolve the conflict on its branch and push.`
    : `CI failed on pull request ${label} (${pr.url}). Find the cause in the failed checks, fix it and push.`;
}
