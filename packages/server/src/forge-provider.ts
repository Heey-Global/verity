import { posix } from 'node:path';
import type { BranchMove } from './code-review/automation-merge.js';
import type { ProjectRecord } from '@verity/store';

/**
 * Provider-neutral contract for the code forge a project is hosted on (#1034).
 *
 * Routes, the session PR bar, merge handling and project linking talk to a
 * {@link ForgeProvider} instead of to GitHub directly, so a second forge (Forgejo,
 * later GitLab) is one more implementation rather than a fork of every caller.
 * Implementations live in `github-forge-provider.ts` and `forgejo-forge-provider.ts`.
 */

/** Identifies a forge implementation. Widened as further forges are added. */
type ForgeProviderId = 'github' | 'forgejo';

/**
 * What a forge supports for its projects. Callers consult these flags to hide a
 * feature the forge lacks instead of offering it and failing on use.
 */
interface ForgeCapabilities {
  /** The connection can enumerate the repositories it grants access to. */
  readonly repositoryListing: boolean;
  readonly issues: boolean;
  readonly pullRequests: boolean;
  readonly pullRequestMerge: boolean;
  /** CI results are reported for pull request heads. */
  readonly checks: boolean;
  readonly releases: boolean;
}

/** A repository coordinate on a forge. */
export interface ForgeRepoRef {
  owner: string;
  repo: string;
}

/** One repository the forge connection can access, lowercased like `projects` rows. */
interface ForgeRepository extends ForgeRepoRef {
  archived?: boolean;
}

/** Open issues of a project's repository. `connected` is false when the forge
 *  cannot be queried for it (local project, missing credentials). */
export interface ForgeIssueList {
  connected: boolean;
  viewerLogin: string | null;
  issues: { number: number; title: string; url: string; labels: string[]; assignees: string[] }[];
}

/** A pull request Verity opened itself. */
export interface OpenedPullRequest {
  number: number;
  /** The page an operator opens, not the API url. */
  url: string;
}

/**
 * The latest published release of a repository, trimmed to what the project
 * overview surfaces. Only the `tag` is rendered today; `name`/`url`/`publishedAt`
 * are carried and persisted for a later detail view.
 */
export interface ReleaseSummary {
  /** The git tag the release points at (e.g. `v1.4.0`). Always present. */
  tag: string;
  /** The release's display name, or null when unnamed (the forge falls back to the tag). */
  name: string | null;
  /** The release's page on the forge. */
  url: string;
  /** ISO 8601 publish timestamp, or null for a draft/unpublished release. */
  publishedAt: string | null;
}

/** A pull request as the agent tool reports it. */
export interface ForgePullRequestView {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed' | 'merged';
  /** True while the forge treats it as a draft (GitHub draft, Forgejo `WIP:` title). */
  draft: boolean;
  headRepository?: string | null;
  head: string;
  base: string;
  body: string;
}

/** An issue as the agent tool reports it. */
export interface ForgeIssueView {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  body: string;
  labels: string[];
}

/** The forge declined a repository operation; `message` is safe to show an agent. */
export class ForgeOperationError extends Error {
  constructor(
    message: string,
    /** HTTP-like status the internal route forwards (404 not found, 422 rejected, 502 forge down). */
    readonly status: 404 | 409 | 422 | 502 = 502,
  ) {
    super(message);
    this.name = 'ForgeOperationError';
  }
}

/**
 * Pull request and issue operations on ONE project's repository, executed with
 * server-held credentials. The agent tool (`verity-repo`) reaches these through
 * the project-bound internal route, so the sandbox never names the repository and
 * never sees a token; a new forge only adds an implementation here.
 */
export interface ForgeRepositoryOperations {
  defaultBranch: () => Promise<string>;
  /** The commit a branch points at, as the code host has it — never a clone's ref. */
  branchHead: (branch: string) => Promise<string>;
  /** Whether the default branch or a merged pull request contains a commit, so
   *  that it outlives its own branch. Absent where the host cannot tell. */
  commitPublished?: (sha: string) => Promise<boolean>;
  /** Opens a ready-for-review pull request; drafts are never created. */
  createPullRequest: (input: {
    head: string;
    base: string;
    title: string;
    body: string;
  }) => Promise<ForgePullRequestView>;
  /** By number, or the most relevant pull request whose head is `head` (open first). */
  findPullRequest: (
    selector: { number: number } | { head: string },
  ) => Promise<ForgePullRequestView | null>;
  /** Clears the draft state; a pull request that is already ready is returned unchanged. */
  markPullRequestReady: (number: number) => Promise<ForgePullRequestView>;
  viewIssue: (number: number) => Promise<ForgeIssueView | null>;
  commentOnIssue: (number: number, body: string) => Promise<{ url: string }>;
  /** A text file on `branch`, following one symlink inside the repository;
   *  null only when the branch exists and the path is absent or a directory.
   *  A missing repository, branch or permission throws, as does a symlink that
   *  leads nowhere, so none of them is read as "no file". `branch` must be a
   *  branch name: the absence check looks it up as one. `revision` is the code
   *  host's blob id, so a reader can tell versions apart. */
  readFile: (path: string, branch: string) => Promise<{ content: string; revision: string } | null>;
}

/** The shape GitHub and Forgejo share for `GET /repos/:owner/:repo/contents/:path`. */
export interface ForgeContentsRow {
  type?: string;
  encoding?: string | null;
  content?: string | null;
  sha?: string;
  /** For `type: 'symlink'`: the link target, relative to the link's directory. */
  target?: string | null;
}

/** A directory listing is not the file that was asked for. Content
 *  the API declines to inline (GitHub omits files over 1 MB) is refused rather
 *  than shown as empty, which would read as "this repository has no rules". */
function forgeFileContent(
  row: ForgeContentsRow | ForgeContentsRow[],
): { content: string; revision: string } | null {
  if (Array.isArray(row) || row.type !== 'file') return null;
  if (row.encoding !== 'base64' || typeof row.content !== 'string' || !row.sha)
    throw new ForgeOperationError('file: the code host did not return its content', 422);
  return { content: Buffer.from(row.content, 'base64').toString('utf8'), revision: row.sha };
}

/** Where a repository symlink at `path` points, or null when the target leaves
 *  the repository (absolute, or `..` past its root). */
function forgeSymlinkTarget(path: string, target: string): string | null {
  if (target === '' || target.startsWith('/')) return null;
  const resolved = posix.normalize(posix.join(posix.dirname(path), target));
  return resolved === '.' || resolved === '..' || resolved.startsWith('../') ? null : resolved;
}

/**
 * The shared `readFile` behaviour over one host's contents and branch lookups.
 * `contents` answers null for a 404; `requireRef` throws when the ref (or the
 * repository, or access to it) does not resolve. A 404 alone cannot tell "no
 * such file" from "no such branch" or "no access", and only the first may be
 * reported as an absent file.
 */
export async function readForgeFile(
  host: {
    contents: (path: string) => Promise<ForgeContentsRow | ForgeContentsRow[] | null>;
    requireRef: () => Promise<unknown>;
  },
  path: string,
): Promise<{ content: string; revision: string } | null> {
  let current = path;
  // `AGENTS.md -> CLAUDE.md` is a common layout; one hop covers it, and a chain
  // or a link out of the repository is refused rather than reported as absent.
  for (let hop = 0; ; hop++) {
    const row = await host.contents(current);
    // Past a symlink, nothing but a file will do: a link to a directory or to
    // nothing is a link that exists, not an absent file.
    if (hop > 0 && (row === null || Array.isArray(row)))
      throw new ForgeOperationError('file: the symlink does not lead to a repository file', 422);
    if (row === null) {
      await host.requireRef();
      return null;
    }
    if (Array.isArray(row) || row.type !== 'symlink') return forgeFileContent(row);
    const next = hop === 0 && row.target ? forgeSymlinkTarget(current, row.target) : null;
    if (next === null)
      throw new ForgeOperationError('file: the symlink does not lead to a repository file', 422);
    current = next;
  }
}

/** Each segment encoded on its own, so `/` stays literal — in a file path it
 *  separates directories, and in a ref (`release/2`) Forgejo refuses `%2F`. */
export function forgeContentsPath(path: string): string {
  // encodeURIComponent leaves `!'()*~` as they are, and Forgejo's transport
  // refuses them, so `CLAUDE (1).md` would fail before reaching the host.
  const segment = (part: string) =>
    encodeURIComponent(part).replace(
      /[!'()*~]/gu,
      (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  return path.split('/').map(segment).join('/');
}

export interface ForgeDiscoveryPage {
  errors?: { category: string; step: string; checkedAt: string; retryAt?: string | undefined }[];
  pulls: {
    number: number;
    branch: string;
    sha: string;
    fork: boolean;
    /** Present when the host's list row carries them; untrusted display text. */
    title?: string;
    author?: string;
    url?: string;
  }[];
  runs: {
    id: string;
    workflow: string;
    sha: string;
    branch: string;
    conclusion: string | null;
    url: string;
  }[];
  nextPage: number | null;
  workflowsSupported: boolean;
}

export interface ForgeProvider {
  discover?(ref: ForgeRepoRef, page: number): Promise<ForgeDiscoveryPage>;
  /** Head branches of the repository's own open pull requests, reading only
   *  the pull request list, or `null` when it is unreadable or longer than
   *  the pages read. Pages are read one after another: a pull request closed
   *  between them can shift another past a page boundary, leaving it out
   *  until the next listing. */
  openPullHeads?(ref: ForgeRepoRef): Promise<ReadonlySet<string> | null>;
  /** Updates of `branch` as the code host recorded them, newest first, back to
   *  and including its latest creation; `null` when the record is unreadable or
   *  does not reach back that far. Who moved a branch, unlike who authored a
   *  commit, cannot be named by the writer (see code-review/automation-merge). */
  branchMoves?(ref: ForgeRepoRef, branch: string): Promise<BranchMove[] | null>;
  /** Opaque scope changes with credentials and explicit status invalidation. */
  repositoryPrService?(ref: ForgeRepoRef, observationScope?: object): ForgePrService;
  /** True while background polling of this account should yield its API quota. */
  deferBackgroundReads?(ref: ForgeRepoRef): boolean;
  /** Bounded, credential-free API usage and rate-limit evidence for diagnostics. */
  rateDiagnostics?(): unknown;
  readonly id: ForgeProviderId;
  readonly capabilities: ForgeCapabilities;
  /** The repository a git remote URL points at on this forge, or null for any other host. */
  parseRemote(remoteUrl: string): ForgeRepoRef | null;
  /** The HTTPS clone URL of a repository on this forge. */
  cloneUrl(ref: ForgeRepoRef): string;
  /** Memoized `origin` identity of a checkout; null when it is not hosted on this forge. */
  identityFor(repoDir: string): () => Promise<ForgeRepoRef | null>;
  /** Repository-scoped credential for server-side calls and the sandbox broker. */
  mintProjectToken(ref: ForgeRepoRef): Promise<string | undefined>;
  /** Cached pull request lookups for the checkout at `repoDir`. */
  prServiceFor(repoDir: string): ForgePrService;
  /** Open a pull request with a one-shot token minted for `target`. */
  openPullRequest(
    target: ForgeRepoRef,
    token: string,
    pr: { head: string; base: string; title: string; body: string },
  ): Promise<OpenedPullRequest>;
  listIssues(project: ProjectRecord): Promise<ForgeIssueList>;
  /** Agent-facing pull request and issue operations on the project's repository. */
  repositoryOperations(project: ProjectRecord): ForgeRepositoryOperations;
  /** Repositories the connection grants; degrades to `[]` instead of throwing on forge errors. */
  listRepositories(): Promise<ForgeRepository[]>;
  /** Cached latest release: `undefined` when not known yet, `null` when there is none. */
  latestRelease(ref: ForgeRepoRef): ReleaseSummary | null | undefined;
  refreshLatestRelease(ref: ForgeRepoRef): Promise<ReleaseSummary | null | undefined>;
}

/** Classify only known policy refusals; arbitrary 405s remain unknown. */
export function isForgeMergePermissionDenied(status: number, body?: unknown): boolean {
  const message =
    body !== null &&
    typeof body === 'object' &&
    'message' in body &&
    typeof body.message === 'string'
      ? body.message.slice(0, 8192)
      : '';
  if (/rate limit|abuse detection|temporarily blocked/i.test(message)) return false;
  return (
    status === 403 ||
    ([405, 409, 422].includes(status) &&
      /permission denied|insufficient permission|not (?:allowed|authorized|permitted) to (?:merge|push)|protected branch|resource not accessible by integration|approving review|review is required/i.test(
        message,
      ))
  );
}

/** A merge refusal that must never be handed to an agent to repair. */
export class ForgeMergePermissionError extends Error {
  constructor() {
    super('This connection cannot merge this pull request. A maintainer must merge it.');
    this.name = 'ForgeMergePermissionError';
  }
}

/**
 * Looks up the open PR number for a branch from GitHub (issue #125), so the mobile
 * header can show `PR #N` alongside the branch-derived `Issue #N`. Independent of
 * the issue chip: a branch may have a PR but no parseable issue, or vice versa.
 *
 * Best-effort header helpers degrade gracefully to `null`. Repository-bound single
 * observations can report failures explicitly so status caches distinguish an
 * unavailable provider from a branch without a PR. Results are cached per branch
 * with a TTL to avoid hammering the API / burning rate limit.
 */
export interface ForgePrService {
  /** The open PR number whose head is `branch`, or null if there's no open PR / the
   *  lookup couldn't run. Never throws. Cached per branch for the configured TTL. */
  prForBranch(branch: string): Promise<number | null>;
  /** Compact status for the PR whose head is `branch`, or null if absent. Bound
   * readers may throw on unavailable observations; status caches provide safe
   * degraded results. Includes title, URL and check-run counts for the head SHA. */
  prStatusForBranch(branch: string, number?: number): Promise<PullRequestStatus | null>;
  /**
   * The PR that best represents a session spanning SEVERAL branches (issue: the PR
   * bar stays empty when a session's PR is on a branch other than its worktree HEAD).
   * Looks each branch up (reusing the per-branch cache) and returns the most-recently-
   * updated OPEN PR among them, so a multi-phase session that pushed a differently-
   * named branch than its worktree HEAD still surfaces its PR. With no open PR
   * anywhere it falls back to the FIRST branch's own status (caller passes the
   * worktree HEAD first) — so a single-branch session behaves exactly as
   * {@link prStatusForBranch}. Never throws.
   */
  prStatusForBranches(branches: readonly string[]): Promise<PullRequestStatus | null>;
  /** Merge an open PR by number. Permission/policy refusals throw ForgeMergePermissionError;
   * other rejections and unavailable forges return false. */
  mergePr(number: number, expectedHeadSha?: string): Promise<boolean>;
}

export interface PullRequestStatus {
  /** A failed observation, distinct from a healthy pipeline with no CI checks. */
  observationFailed?: boolean;
  /** Permission of the configured credential, independent of conflict/CI status. */
  viewerCanMerge?: boolean;
  number: number;
  title: string;
  url: string;
  phase: 'open' | 'merged' | 'closed';
  /** The PR's `updated_at` (ISO 8601, UTC `Z`), when GitHub reported it. Used to rank
   * open PRs across a multi-branch session's branches — ISO UTC strings sort
   * chronologically. Omitted when absent from the row. */
  updatedAt?: string;
  completedAt?: string;
  /** The branch it was found by, set for the session's own status: a branch can carry
   * a new pull request after an earlier one merged, and only this ties the two. */
  headRef?: string;
  /** Head commit SHA for the PR branch, used to dedupe per-commit automation. */
  headSha?: string;
  /** Whether Verity's review lock clears `headSha` for a merge (docs/code-review-receipts.md):
   * set by the Server for an open pull request of a locked repository, absent elsewhere. */
  reviewHead?: 'cleared' | 'missing';
  /** Merge commit whose workflow runs back the post-merge status. Kept separate from
   * `headSha`: the latter is the old PR branch tip and cannot identify the commit on
   * the base branch whose Actions Verity is reporting. */
  mergeCommitSha?: string;
  pipeline: 'pending' | 'running' | 'success' | 'failure' | 'unknown';
  checks: {
    completed: number;
    total: number;
    successful: number;
    failed: number;
    pending: number;
  };
  /** Names of the failed checks, at most 20, when the forge reported them. Forge text. */
  failedChecks?: string[];
  /** Tri-state: `true` = GitHub confirmed the PR merges cleanly, `false` = a genuine
   * conflict / blocked merge, `null` = unknown — not applicable (not open, checks not
   * green) OR GitHub is still computing mergeability (the seconds-long window right
   * after a push). `null` must NOT be rendered as "blocked": that flashes a freshly
   * green PR red until GitHub finishes the background merge check. */
  mergeable: boolean | null;
  /** GitHub's `mergeable_state` for the PR, when it was queried. `'dirty'` is the
   * one state the UI and the repair automation act on: the head branch CONFLICTS
   * with the base, so GitHub builds no merge ref and never starts the
   * `pull_request` workflows — the PR then reports zero checks and would otherwise
   * read as "status unavailable" forever. Omitted when mergeability wasn't queried
   * (not open, or the cheap path skipped the detail call). */
  mergeState?: 'clean' | 'dirty' | 'blocked' | 'behind' | 'unstable' | 'draft' | 'unknown';
  /** The PR's base branch (e.g. `main`), so the conflict UI and the repair prompt can
   * name the branch to merge in. Omitted when absent from the row. */
  baseRef?: string;
  /** Tip commit of that base branch, as GitHub reports it on the PR row (it tracks the
   * branch, it is not frozen at PR creation). A conflict is a property of the PAIR, so
   * the repair automation keys on this alongside the head SHA: the base moving is what
   * can introduce a conflict without the head changing at all. Free — same row as
   * `baseRef`, no extra request. Omitted when absent from the row. */
  baseSha?: string;
}
