import {
  CODE_REVIEW_AWAITING_DECISION,
  CodeReviewAwaitingDecisionError,
  CodeReviewRunningError,
  type CodeReview,
  type CodeReviewStore,
  type CodeReviewTriage,
} from '@verity/store';
import type { GitOutput } from '../branches.js';
import type { ContainerInspect } from '../docker.js';
import {
  removeReviewResources,
  runReviewContainers,
  type ReviewContainersInput,
  type ReviewDocker,
  type ReviewMountSource,
} from './review-containers.js';
import type { ReviewLock } from './review-lock.js';
import { priorRound, reviewOutcome } from './review-rules.js';
import { pinReviewState, ReviewStateError } from './review-state.js';

/** The sandbox a request comes from, as the internal listener proved it. */
export interface ReviewCaller {
  projectId: string;
  userId: string;
  projectDefault: boolean;
  containerGeneration: string;
}

/** What one project offers a review: everything the Server knows, nothing the sandbox says. */
export interface ReviewProjectContext {
  /** The session's worktree on the host, where the query container's git maps it. */
  worktree: string;
  /** Runs read-only git in a query container on the clone — never the live sandbox. */
  withQueryGit<T>(operation: (git: GitOutput) => Promise<T>): Promise<T>;
  /** Image, runtime and limits of the project's sandbox. */
  base: ReviewContainersInput['base'];
  clone: ReviewContainersInput['clone'];
  /** The worktree as the export container sees it, below `/work`. */
  containerWorktree: string;
  seedHostDir: ReviewContainersInput['seedHostDir'];
  repositoryId: string;
  defaultBranch(): Promise<string>;
  branchHead(branch: string): Promise<string>;
  /** The person's running sandbox container: its egress settings are the reviewer's. */
  sandboxContainer: string;
  /** The gateway sockets of the caller's generation; absent while its relay is down. */
  gateway: ReviewContainersInput['gateway'] | undefined;
  backend: 'claude' | 'codex' | 'opencode';
  /** Backend credentials as placeholders: the gateway holds the real ones. */
  reviewerEnv: string[];
  /** Why this Server cannot review here although it can read the branch. */
  unavailable?: string | undefined;
  /** Why this Server cannot review here right now, though it may soon. */
  transient?: string | undefined;
  /** The Server's review lock applies to the project: no transient fallback. */
  locked: boolean;
}

export interface ReviewServiceDeps {
  store: {
    codeReviews: {
      start: (start: Parameters<ReviewStore['start']>[0]) => Promise<CodeReview>;
      finish: ReviewStore['finish'];
      triage: ReviewStore['triage'];
      get: ReviewStore['get'];
      latestForSession: ReviewStore['latestForSession'];
      awaitingDecision: ReviewStore['awaitingDecision'];
    };
  };
  docker: ReviewDocker & { inspectContainer(id: string): Promise<ContainerInspect> };
  /** The project context of a session the caller may review, or why not. */
  context(sessionId: string, caller: ReviewCaller): Promise<ReviewProjectContext | ReviewRefusal>;
  timeoutMs: number;
  /** The review lock, told about heads this Server can never review. */
  lock?: Pick<ReviewLock, 'exempt'> | undefined;
  /** The session's review changed: the app reads it again. */
  changed?: (sessionId: string) => void;
  /** Background work; tests await it. */
  schedule?: (work: () => Promise<void>) => void;
  log?: (message: string, error?: unknown) => void;
  now?: () => number;
}

type ReviewStore = CodeReviewStore;

/** How long a locked review waits for this Server before the sandbox reviews. */
const WAIT_MS = 5 * 60_000;
const WAIT_LIMIT = 1000;
const waitKey = (caller: ReviewCaller) =>
  `${caller.projectId}\0${caller.userId}\0${caller.containerGeneration}`;

/** Egress settings a reviewer needs from the person's sandbox, and nothing else. */
const EGRESS_ENV =
  /^(VERITY_CLAUDE_(CONNECTOR_PORT|CONNECTOR_AUTHORITY|EGRESS_URL|EGRESS_AUTHORITY|EGRESS_CA|EGRESS_CERT|EGRESS_SERVERNAME)|VERITY_CODEX_EGRESS_(URL|AUTHORITY)|VERITY_AGENT_GATEWAY_CLIENT_KEY_FILE|VERITY_RUNNER_RUNTIME_(UID|GID))=/u;
const EGRESS_MOUNT = '/run/verity/claude-egress/';

/**
 * The egress connector's settings and material, read from the person's running
 * sandbox container: the Server set them there and the agent cannot change a
 * container's configuration. A fresh certificate is never requested for a
 * review, which could rotate the one the sandbox holds.
 */
export function sandboxEgress(inspect: ContainerInspect): ReviewContainersInput['egress'] {
  const env = (inspect.env ?? []).filter((entry) => EGRESS_ENV.test(entry));
  return { env, mounts: sandboxMounts(inspect, (target) => target.startsWith(EGRESS_MOUNT)) };
}

/** The project knowledge the person's sandbox sees: the Server already decided which. */
function sandboxKnowledge(
  inspect: ContainerInspect,
): NonNullable<ReviewContainersInput['knowledge']> {
  return sandboxMounts(
    inspect,
    (target) => target === '/knowledge' || target.startsWith('/knowledge/'),
  );
}

function sandboxMounts(inspect: ContainerInspect, wanted: (target: string) => boolean) {
  return (inspect.mounts ?? []).flatMap((mount) => {
    const target = mount.destination;
    if (target === undefined || !wanted(target)) return [];
    const source: ReviewMountSource | undefined =
      // A volume without a subpath would hand the reviewer the whole volume — on the
      // data volume every project's clones and secrets. Such a mount is left out.
      mount.type === 'volume'
        ? mount.name && mount.subpath
          ? { kind: 'volume', volume: mount.name, subpath: mount.subpath }
          : undefined
        : mount.source
          ? { kind: 'bind', hostDir: mount.source }
          : undefined;
    return source ? [{ source, target }] : [];
  });
}

/**
 * Why a session cannot be reviewed. `fallback` marks what this Server cannot
 * offer here at all — no gateway, connector or admissible image — so the
 * sandbox reviews on its own instead of failing every time.
 */
export interface ReviewRefusal {
  refusal: string;
  fallback?: true;
}

export type ReviewStart =
  | { ok: true; review: CodeReview }
  | { ok: false; status: number; error: string; review?: CodeReview; fallback?: true };

/**
 * Starts, reports and triages the Server's code reviews (docs/code-review-receipts.md).
 * `start` pins the state and opens the receipt, then runs the review in the
 * background — the relay gives a request 15 seconds — and the caller polls.
 */
// Never a fallback: the sandbox's own review must not pass what the reviewer escalated.
/** How long past its timeout a review may still be saving its outcome. */
const STALE_GRACE_MS = 5 * 60_000;

export const AWAITING_DECISION_ERROR =
  'The last review of this branch waits for a person’s decision in the Verity app; do not push.';
const AWAITING_DECISION: ReviewStart = { ok: false, status: 409, error: AWAITING_DECISION_ERROR };

export class CodeReviewService {
  /** Since when each sandbox generation could not be reviewed here; insertion order is age. */
  private readonly unavailableSince = new Map<string, { since: number; seen: number }>();

  constructor(private readonly deps: ReviewServiceDeps) {}

  /**
   * Whether a review should wait for this Server: a relay that is down or an
   * image check that failed recovers, but a cause that never does would hold
   * the generation's pushes for good, so after one continuous outage of a few
   * minutes the sandbox's own review stands in, exempted.
   */
  private keepWaiting(caller: ReviewCaller): boolean {
    const key = waitKey(caller);
    const now = (this.deps.now ?? Date.now)();
    const outage = this.unavailableSince.get(key);
    // An outage nobody saw for a whole wait has ended unseen: this one is new.
    if (outage !== undefined && now - outage.seen <= WAIT_MS) {
      outage.seen = now;
      return now - outage.since < WAIT_MS;
    }
    this.unavailableSince.delete(key);
    this.unavailableSince.set(key, { since: now, seen: now });
    for (const oldest of this.unavailableSince.keys()) {
      if (this.unavailableSince.size <= WAIT_LIMIT) break;
      this.unavailableSince.delete(oldest);
    }
    return true;
  }

  async start(sessionId: string, caller: ReviewCaller, retried = false): Promise<ReviewStart> {
    const context = await this.deps.context(sessionId, caller);
    if ('refusal' in context) {
      if (!context.fallback) return { ok: false, status: 409, error: context.refusal };
      // The branch is unknown here — the Server cannot even read it — so the
      // session's own last review decides whether a person has to come first.
      const last = await this.deps.store.codeReviews.latestForSession(sessionId);
      if (last && CODE_REVIEW_AWAITING_DECISION.includes(last.state)) return AWAITING_DECISION;
      return { ok: false, status: 503, error: context.refusal, fallback: true };
    }
    let defaultBranch: string;
    let defaultSha: string;
    try {
      defaultBranch = await context.defaultBranch();
      defaultSha = await context.branchHead(defaultBranch);
    } catch (error) {
      this.deps.log?.('code review: default branch unavailable', error);
      return {
        ok: false,
        status: 503,
        error: 'The code host could not report the default branch.',
      };
    }
    let pinned;
    try {
      pinned = await context.withQueryGit((git) =>
        pinReviewState(git, context.worktree, defaultBranch, defaultSha),
      );
    } catch (error) {
      if (error instanceof ReviewStateError)
        return {
          ok: false,
          status: 409,
          error:
            error.problem === 'default-branch'
              ? 'The worktree is on the default branch; review a branch instead.'
              : error.problem === 'no-change'
                ? 'The branch has no change beyond the default branch.'
                : error.problem === 'no-branch'
                  ? 'The worktree has no branch checked out.'
                  : 'The clone lacks the default branch’s commit; fetch it and retry.',
        };
      // Not a fallback: what the worktree holds could provoke it.
      this.deps.log?.('code review: could not read the branch', error);
      return { ok: false, status: 503, error: 'The server could not read the branch; retry.' };
    }
    // A review that waits for a person is never passed by the sandbox's own instead.
    if (
      await this.deps.store.codeReviews.awaitingDecision(
        caller.projectId,
        context.repositoryId,
        pinned.branch,
      )
    )
      return AWAITING_DECISION;
    const transient =
      context.unavailable !== undefined
        ? undefined
        : (context.transient ??
          (context.gateway === undefined
            ? 'The review gateway of this sandbox is not available yet'
            : undefined));
    // An outage is measured from its start: any answer without one ends it.
    if (transient === undefined || !context.locked) this.unavailableSince.delete(waitKey(caller));
    else if (this.keepWaiting(caller))
      // Under the lock the sandbox's own review would not let the push pass.
      return { ok: false, status: 503, error: `${transient}; retry shortly.` };
    if (
      context.unavailable !== undefined ||
      transient !== undefined ||
      context.gateway === undefined
    ) {
      // This Server can never review the head here, so its lock lets the
      // sandbox's own review stand for exactly this head.
      if (context.locked) this.deps.lock?.exempt(caller.projectId, pinned.headSha);
      return {
        ok: false,
        status: 503,
        // Only a wait that ran out names the outage; without the lock nothing waited.
        error:
          context.unavailable ??
          (context.locked ? transient : context.transient) ??
          'This server holds no egress gateway for the sandbox.',
        fallback: true,
      };
    }
    const gateway = context.gateway;
    let review: CodeReview;
    try {
      review = await this.deps.store.codeReviews.start({
        projectId: caller.projectId,
        repositoryId: context.repositoryId,
        sessionId,
        branch: pinned.branch,
        baseSha: pinned.baseSha,
        headSha: pinned.headSha,
        backend: context.backend,
        diffBytes: 0,
      });
    } catch (error) {
      // A receipt still running long after any review would have timed out lost
      // its result (its outcome could not be saved): it ends, and this one starts.
      if (
        error instanceof CodeReviewRunningError &&
        !retried &&
        Date.now() - error.running.startedAt.getTime() > this.deps.timeoutMs + STALE_GRACE_MS
      ) {
        await this.deps.store.codeReviews.finish(error.running.id, {
          state: 'failed',
          error: 'The review ended without a result.',
        });
        await removeReviewResources(this.deps.docker, error.running.id);
        return this.start(sessionId, caller, true);
      }
      if (error instanceof CodeReviewRunningError)
        return {
          ok: false,
          status: 409,
          error: 'A review is already running for this session.',
          review: error.running,
        };
      // Never a fallback: the sandbox's own review must not pass what the reviewer escalated.
      if (error instanceof CodeReviewAwaitingDecisionError) return AWAITING_DECISION;
      throw error;
    }
    let sandbox: ContainerInspect;
    let previous: CodeReview | undefined;
    try {
      sandbox = await this.deps.docker.inspectContainer(context.sandboxContainer);
      previous =
        review.previousId === null
          ? undefined
          : await this.deps.store.codeReviews.get(review.previousId);
    } catch (error) {
      // The receipt is open: leaving it running would block the session's next review.
      this.deps.log?.('code review: could not prepare the review', error);
      await this.deps.store.codeReviews.finish(review.id, {
        state: 'failed',
        error: 'The review could not be prepared.',
      });
      this.deps.changed?.(sessionId);
      throw error;
    }
    const prior = priorRound(previous);
    const input: ReviewContainersInput = {
      reviewId: review.id,
      projectId: caller.projectId,
      base: context.base,
      clone: context.clone,
      worktree: context.containerWorktree,
      seedHostDir: context.seedHostDir,
      baseSha: pinned.baseSha,
      headSha: pinned.headSha,
      policySha: defaultSha,
      gateway,
      egress: sandboxEgress(sandbox),
      knowledge: sandboxKnowledge(sandbox),
      reviewerEnv: [
        ...context.reviewerEnv,
        `VERITY_SESSION_BACKEND=${context.backend}`,
        ...(prior === undefined ? [] : [`VERITY_REVIEW_PRIOR=${prior}`]),
      ],
      timeoutMs: this.deps.timeoutMs,
    };
    const run = async () => {
      try {
        const { exported, reviewed } = await runReviewContainers(this.deps.docker, input);
        const outcome = reviewOutcome({ exported, reviewed, round: review.round, previous });
        await this.deps.store.codeReviews.finish(review.id, {
          ...outcome,
          ...(exported.ok ? { diffBytes: exported.diffBytes } : {}),
        });
      } catch (error) {
        this.deps.log?.('code review failed', error);
        await this.deps.store.codeReviews
          .finish(review.id, {
            state: 'failed',
            error: error instanceof Error ? error.message.slice(0, 500) : 'The review failed.',
          })
          .catch(() => undefined);
      } finally {
        this.deps.changed?.(sessionId);
      }
    };
    (this.deps.schedule ?? ((work) => void work()))(run);
    this.deps.changed?.(sessionId);
    return { ok: true, review };
  }

  /** The caller's own session's review. */
  async status(sessionId: string, reviewId: string): Promise<CodeReview | undefined> {
    const review = await this.deps.store.codeReviews.get(reviewId);
    return review?.sessionId === sessionId ? review : undefined;
  }

  /** The agent's triage of the review it was given; it never changes the state. */
  async mark(
    sessionId: string,
    reviewId: string,
    triage: CodeReviewTriage[],
  ): Promise<CodeReview | undefined> {
    const review = await this.status(sessionId, reviewId);
    if (!review) return undefined;
    const known = new Set(review.findings.map((finding) => finding.id));
    // Added to what was reported before: a later mark never erases an earlier decline.
    const merged = new Map(review.triage.map((entry) => [entry.findingId, entry]));
    for (const entry of triage) if (known.has(entry.findingId)) merged.set(entry.findingId, entry);
    const triaged = await this.deps.store.codeReviews.triage(reviewId, [...merged.values()]);
    if (!triaged) {
      // A review that takes no triage any more — a person passed it, or it waits for
      // one — is still the agent's to read: its state says what comes next.
      return this.status(sessionId, reviewId);
    }
    this.deps.changed?.(sessionId);
    return triaged;
  }
}
