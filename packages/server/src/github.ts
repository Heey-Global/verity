import { ForgeMergePermissionError, isForgeMergePermissionDenied } from './forge-provider.js';
import { execFile } from 'node:child_process';
import { ForgeObservationError } from './forge-observation-error.js';
import {
  GitHubPollCache,
  githubRetryDeadline,
  readGitHubPollingToken,
  type GitHubPollingCooldown,
} from './github-poll-cache.js';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { GitOutput } from './branches.js';
import type {
  ForgePrService,
  OpenedPullRequest,
  PullRequestStatus,
  ReleaseSummary,
} from './forge-provider.js';

export type { OpenedPullRequest, PullRequestStatus, ReleaseSummary } from './forge-provider.js';

const execFileAsync = promisify(execFile);
const defaultGit: GitOutput = async (args) => (await execFileAsync('git', [...args])).stdout;

/** The GitHub implementation of the provider-neutral {@link ForgePrService}. */
export type GitHubPrService = ForgePrService;

/** Minimal structural subset of the WHATWG `fetch` response the service needs —
 * narrow so tests can supply a fake without constructing a real `Response`.
 * `headers` is optional so single-page fixtures can omit it; the installation-
 * repo service reads `Link` for pagination and degrades to one page without it. */
export interface HttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  /** Raw response body as text. Optional because most callers only need
   *  `json()`; the Docker `/images/create` stream (NDJSON progress, not a
   *  single JSON document) is read via this so the client can scan each line
   *  for an in-stream `{"error":...}` object (see {@link DockerClient.pullImage}).
   *  The global `fetch` Response provides this natively; the unix-socket
   *  transport buffers the full body and exposes it here too. */
  text?(): Promise<string>;
  /** Raw response bytes. Docker log framing must be decoded before UTF-8 text conversion. */
  arrayBuffer?(): Promise<ArrayBuffer>;
  headers?: { get(name: string): string | null };
  /** Native fetch response body. Security-sensitive clients use it for bounded streaming reads. */
  body?: ReadableStream<Uint8Array> | null;
}
export type HttpFetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    body?: string;
    /** `manual` returns a redirect response instead of following it. */
    redirect?: 'follow' | 'manual' | 'error';
    /** Transport hint for long streaming responses (the Docker image-pull
     *  progress stream): resolve as soon as the headers arrive and expose the
     *  body incrementally as {@link HttpResponse.body}. The global `fetch`
     *  always behaves this way and ignores the flag; the Docker unix-socket
     *  transport otherwise buffers the whole body before resolving. A caller
     *  that sets it must read the body to its end or cancel it. */
    stream?: boolean;
  },
) => Promise<HttpResponse>;

/**
 * A GitHub token injected by a caller. Production services use their asynchronous,
 * DB-backed GitHub App token providers; this synchronous source remains a unit seam
 * for the standalone service implementations.
 */
type GitHubTokenSource = string | (() => string | undefined);

export interface GitHubPrServiceOptions {
  identity?: () => Promise<{ owner: string; repo: string } | null>;
  /** The repo whose `origin` remote identifies the GitHub owner/name (e.g. /work). */
  repoDir: string;
  /** GitHub token or token provider — see {@link GitHubTokenSource}. */
  token?: GitHubTokenSource | undefined;
  /** Async GitHub token provider, used when no sync token resolves. */
  asyncToken?: ((owner: string, repo: string) => Promise<string | undefined>) | undefined;
  /** Optional write credential for services that poll with a read-only token. */
  mergeToken?: GitHubPrServiceOptions['asyncToken'];
  /** Injected git runner (tests); defaults to the real `git`. */
  git?: GitOutput;
  /** Injected fetch (tests); defaults to the global `fetch`. */
  fetch?: HttpFetch;
  /** Per-branch cache TTL in ms (default 15s — matches the settled PR status poll). */
  ttlMs?: number;
  /** TTL in ms for a NEGATIVE ("no PR for this branch yet") answer (default 4s,
   * capped at `ttlMs`). Kept short on purpose: a PR the agent opens mid-session must
   * not stay pinned as "none" for the full TTL — that was why the PR bar only showed
   * up after a full app reload. A found PR still caches for the full `ttlMs`. */
  negativeTtlMs?: number;
  /** Retry backoff after GitHub rejects/fails a lookup (default 60s). Prevents a
   * rate-limited installation token from being hammered by every UI poll. */
  failureBackoffMs?: number;
  /** Returns mutable failure state shared by services for the same repository. */
  failureCooldownFor?: (owner: string, repo: string, credential?: string) => GitHubPollingCooldown;
  /** Bound server readers must distinguish an unavailable observation from no PR. */
  reportObservationErrors?: boolean;
  /** Distinguishes token mints with different permission sets in one repository. */
  tokenScope?: string;
  /** Per-request timeout in ms (default 8s) so a hung GitHub connection can't stall
   * the branches endpoint past the platform's socket default. A timeout aborts the
   * fetch, which degrades to null like any other failure. */
  timeoutMs?: number;
  /** Clock seam (tests). */
  now?: () => number;
  /** Conditional-request validators shared beyond this service's lifetime. A new
   * observation scope creates a new service; with a private cache every scope
   * change turned free 304 revalidations into full-cost requests. */
  responseCache?: GitHubResponseCache;
}

/** ETag validators keyed by credential hash and URL; never holds a raw token. */
export type GitHubResponseCache = Map<string, { etag: string; body: unknown }>;

export function createGitHubResponseCache(limit = 2048): GitHubResponseCache {
  return new GitHubPollCache<string, { etag: string; body: unknown }>(limit);
}

/** Drop one repository's validators after a mutation such as a merge. */
function forgetRepositoryResponses(cache: GitHubResponseCache, owner: string, repo: string): void {
  const prefix = `https://api.github.com/repos/${owner}/${repo}/`.toLowerCase();
  for (const key of [...cache.keys()]) {
    const url = key.slice(key.indexOf('\0') + 1);
    if (url.toLowerCase().startsWith(prefix)) cache.delete(key);
  }
}

/**
 * Extract `{ owner, repo }` from an `origin` remote URL — handles the SCP-style
 * `git@github.com:owner/repo.git`, `ssh://git@github.com/owner/repo`, and
 * `https://github.com/owner/repo(.git)` forms (with or without an embedded
 * `user:token@` credential, which is matched-past and discarded — never returned).
 * Returns null for any non-GitHub or unparseable remote.
 */
export function parseGitHubRemote(remoteUrl: string): { owner: string; repo: string } | null {
  let url = remoteUrl.trim();
  if (url.endsWith('.git')) url = url.slice(0, -4);
  const scp = /^(?:[^@/]+@)?github\.com:([^/]+)\/([^/]+?)\/?$/.exec(url);
  let match = scp;
  if (match === null) {
    try {
      const parsed = new URL(url);
      if (!['https:', 'ssh:', 'git:'].includes(parsed.protocol) || parsed.hostname !== 'github.com')
        return null;
      match = /^\/([^/]+)\/([^/]+?)\/?$/.exec(parsed.pathname);
    } catch {
      return null;
    }
  }
  if (match === null) return null;
  const [, owner, repo] = match;
  if (owner === undefined || repo === undefined || owner === '' || repo === '') return null;
  return { owner, repo };
}

/** GitHub repo identity (owner/name) resolved from the `origin` remote. */
type GitHubIdentity = { owner: string; repo: string };

/** A memoized lookup of the repo's `{ owner, repo }` GitHub identity — see
 *  {@link makeIdentityResolver}. Returns null when there's no GitHub `origin`. */
export type GitHubIdentityResolver = () => Promise<GitHubIdentity | null>;

/**
 * A memoized resolver for the repo's `{ owner, repo }` from its `origin` remote.
 * The origin URL is stable for the server's lifetime, so it's read once and cached.
 * Returns null when there's no origin or it isn't a GitHub remote. The PR service
 * uses this resolver to parse the remote once.
 */
function makeIdentityResolver(git: GitOutput, repoDir: string): GitHubIdentityResolver {
  let identityPromise: Promise<GitHubIdentity | null> | undefined;
  return () => {
    identityPromise ??= (async () => {
      try {
        const url = (await git(['-C', repoDir, 'remote', 'get-url', 'origin'])).trim();
        return parseGitHubRemote(url);
      } catch {
        return null;
      }
    })();
    return identityPromise;
  };
}

/**
 * A standalone, memoized {@link GitHubIdentityResolver} for the repo at `repoDir`,
 * for callers that need the `{ owner, repo }` without the PR service — e.g. the
 * branches route, which surfaces owner/repo so the mobile header can build tappable
 * GitHub URLs for its Issue/PR chips (#161). Parses the `origin` remote with the same
 * {@link parseGitHubRemote} the services use (no duplicated parsing), and returns null
 * for a non-GitHub / absent origin so the chips degrade to non-tappable.
 */
export function createGitHubIdentityResolver(
  repoDir: string,
  git: GitOutput = defaultGit,
): GitHubIdentityResolver {
  return makeIdentityResolver(git, repoDir);
}

/**
 * Resolve a {@link GitHubTokenSource} to a usable token freshly on each call — a
 * provider fn is re-consulted (it may rotate, #131); a string source is constant.
 * Empty/whitespace reads as absent (`undefined`), which makes the caller inert.
 *
 * Services resolve rotating tokens identically, with the same inert-when-absent
 * semantics.
 */
function makeTokenResolver(token: GitHubTokenSource | undefined): () => string | undefined {
  return () => {
    const raw = typeof token === 'function' ? token() : token;
    const trimmed = raw?.trim();
    return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
  };
}

/** The Authorization + content-negotiation headers every GitHub REST call needs.
 * The token is never logged. */
function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'verity-server',
  };
}

/** Raised when GitHub declines to open the pull request. `message` carries GitHub's
 *  own explanation (e.g. "No commits between main and verity/import-…"), never the
 *  token: only `body.message` is read, and the request is never echoed back. */
class PullRequestCreateError extends Error {}

/**
 * Open a pull request with a ONE-SHOT token, outside {@link createGitHubPrService}'s
 * caching read path: linking a local project mints a token scoped to the target repo
 * for that single operation, and there is no `repoDir` whose `origin` identifies it
 * yet — the repository is precisely what the project does not have.
 */
export async function openPullRequest(
  target: { owner: string; repo: string },
  token: string,
  pr: { head: string; base: string; title: string; body: string },
  opts: { fetch?: HttpFetch; timeoutMs?: number } = {},
): Promise<OpenedPullRequest> {
  const doFetch: HttpFetch = opts.fetch ?? ((url, init) => fetch(url, init));
  const url = `https://api.github.com/repos/${target.owner}/${target.repo}/pulls`;
  let res: HttpResponse;
  try {
    res = await doFetch(url, {
      method: 'POST',
      headers: githubHeaders(token),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      body: JSON.stringify({ title: pr.title, body: pr.body, head: pr.head, base: pr.base }),
    });
  } catch (cause) {
    throw new PullRequestCreateError(
      `opening the pull request failed: ${cause instanceof Error ? cause.message : 'network error'}`,
    );
  }
  const body: unknown = await res.json().catch(() => null);
  const fields =
    body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  if (!res.ok) {
    const detail = typeof fields.message === 'string' ? fields.message : `HTTP ${res.status}`;
    throw new PullRequestCreateError(`GitHub declined to open the pull request: ${detail}`);
  }
  const number = fields.number;
  const htmlUrl = fields.html_url;
  if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) {
    throw new PullRequestCreateError('GitHub returned a pull request without a number');
  }
  return {
    number,
    url:
      typeof htmlUrl === 'string' && htmlUrl.length > 0
        ? htmlUrl
        : `https://github.com/${target.owner}/${target.repo}/pull/${String(number)}`,
  };
}

/** How long one pull request with unreadable checks waits before it is read again. */
const PULL_REQUEST_RETRY_MS = 15_000;

export function createGitHubPrService(opts: GitHubPrServiceOptions): GitHubPrService {
  const git = opts.git ?? defaultGit;
  const doFetch: HttpFetch = opts.fetch ?? ((url, init) => fetch(url, init));
  const ttlMs = opts.ttlMs ?? 15_000;
  const negativeTtlMs = Math.min(opts.negativeTtlMs ?? 4_000, ttlMs);
  const failureBackoffMs = opts.failureBackoffMs ?? 60_000;
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const now = opts.now ?? ((): number => Date.now());
  // Resolve the token freshly each time (a provider may rotate it, #131).
  const resolveToken = makeTokenResolver(opts.token);
  // Resolve the repo identity once and memoize it (the origin remote is stable).
  const identity = opts.identity ?? makeIdentityResolver(git, opts.repoDir);

  /** `retryAt`: this pull request's checks could not be read; ask again only then. */
  const cache = new GitHubPollCache<
    string,
    { status: PullRequestStatus | null; at: number; retryAt?: number }
  >();
  const localFailureCooldowns = new GitHubPollCache<
    string,
    { until: number; inFlight?: Promise<void> }
  >(512, (value) => value.inFlight !== undefined);
  const localRateLimitCooldown: GitHubPollingCooldown = { until: 0 };
  let lastCredential: string | undefined;
  let rateLimitDeadline = 0;
  // Conditional REST responses do not consume the primary GitHub rate limit when
  // GitHub answers 304. PR polling repeatedly reads the same small set of URLs, so
  // retaining each response's ETag avoids spending several requests per session on
  // unchanged data while preserving the existing refresh cadence.
  const responseCache = opts.responseCache ?? createGitHubResponseCache(512);
  const credentialId = (token: string): string =>
    createHash('sha256').update(token).digest('base64url');
  const emptyChecks = { completed: 0, total: 0, successful: 0, failed: 0, pending: 0 };

  const fetchJson = async (url: string, token: string): Promise<{ ok: boolean; body: unknown }> => {
    try {
      const responseKey = `${credentialId(token)}\0${url}`;
      const cachedResponse = responseCache.get(responseKey);
      const res = await doFetch(url, {
        headers: {
          ...githubHeaders(token),
          ...(cachedResponse === undefined ? {} : { 'If-None-Match': cachedResponse.etag }),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 304 && cachedResponse !== undefined) {
        return { ok: true, body: cachedResponse.body };
      }
      if (!res.ok) {
        rateLimitDeadline = Math.max(rateLimitDeadline, githubRetryDeadline(res, now()));
        return { ok: false, body: null };
      }
      const body = await res.json();
      const etag = res.headers?.get('etag');
      if (etag !== undefined && etag !== null && etag !== '') {
        responseCache.set(responseKey, { etag, body });
      }
      return { ok: true, body };
    } catch {
      return { ok: false, body: null };
    }
  };

  const pipelineFromChecks = (
    checks: PullRequestStatus['checks'],
  ): PullRequestStatus['pipeline'] => {
    if (checks.total === 0) return 'unknown';
    // A failure is a failure even while other jobs are still queued — surface red
    // immediately (fail-fast) rather than hiding it behind a spinner until every
    // job finishes. Otherwise a PR that has already failed reads as "still running".
    if (checks.failed > 0) return 'failure';
    if (checks.pending > 0) return 'running';
    return 'success';
  };

  const countsFromRuns = (runs: unknown[]): PullRequestStatus['checks'] => {
    let completed = 0;
    let successful = 0;
    let failed = 0;
    let ignored = 0;
    for (const run of runs) {
      if (run === null || typeof run !== 'object' || Array.isArray(run)) continue;
      const r = run as Record<string, unknown>;
      if (r.status === 'completed') {
        if (r.conclusion === 'cancelled') {
          ignored += 1;
          continue;
        }
        completed += 1;
        const conclusion = r.conclusion;
        if (conclusion === 'success' || conclusion === 'neutral' || conclusion === 'skipped') {
          successful += 1;
        } else {
          failed += 1;
        }
      }
    }
    // Cancellation is not a CI result Verity asks the user to act on. Omit it from
    // both the aggregate shown to the user and the automation fed by that aggregate.
    const total = runs.length - ignored;
    return { completed, total, successful, failed, pending: Math.max(total - completed, 0) };
  };

  // GitHub reports commit signals through TWO independent systems: the Checks API
  // (check-runs) and the legacy Commit Statuses API. Many external CIs (and branch
  // "required status checks") only ever post the latter, so a PR can be red under
  // commit statuses while its check-runs are all green — reading only check-runs
  // would show that failed PR as passing. We count both and merge them.
  const countsFromStatuses = (statuses: unknown[]): PullRequestStatus['checks'] => {
    let completed = 0;
    let successful = 0;
    let failed = 0;
    let pending = 0;
    for (const status of statuses) {
      if (status === null || typeof status !== 'object' || Array.isArray(status)) continue;
      const state = (status as Record<string, unknown>).state;
      if (state === 'success') {
        completed += 1;
        successful += 1;
      } else if (state === 'failure' || state === 'error') {
        completed += 1;
        failed += 1;
      } else if (state === 'pending') {
        pending += 1;
      }
    }
    return { completed, total: statuses.length, successful, failed, pending };
  };

  const mergeChecks = (
    a: PullRequestStatus['checks'],
    b: PullRequestStatus['checks'],
  ): PullRequestStatus['checks'] => ({
    completed: a.completed + b.completed,
    total: a.total + b.total,
    successful: a.successful + b.successful,
    failed: a.failed + b.failed,
    pending: a.pending + b.pending,
  });

  type CheckCountsResult =
    { ok: true; checks: PullRequestStatus['checks']; failedNames?: string[] } | { ok: false };

  // The names a person recognizes from the forge's checks list, bounded: they are
  // forge text, shown as is, never interpreted.
  const failedNames = (names: unknown[]): string[] =>
    [
      ...new Set(
        names
          .filter((name): name is string => typeof name === 'string' && name.length > 0)
          .map((name) => name.slice(0, 100)),
      ),
    ].slice(0, 20);
  const failedRunNames = (runs: unknown[]) =>
    failedNames(
      runs.map((run) => {
        if (run === null || typeof run !== 'object' || Array.isArray(run)) return undefined;
        const r = run as Record<string, unknown>;
        return r.status === 'completed' &&
          !['success', 'neutral', 'skipped', 'cancelled'].includes(String(r.conclusion))
          ? r.name
          : undefined;
      }),
    );
  const failedStatusNames = (statuses: unknown[]) =>
    failedNames(
      statuses.map((status) => {
        if (status === null || typeof status !== 'object' || Array.isArray(status))
          return undefined;
        const s = status as Record<string, unknown>;
        return s.state === 'failure' || s.state === 'error' ? s.context : undefined;
      }),
    );

  const checkRunCounts = async (
    id: GitHubIdentity,
    sha: string,
    token: string,
  ): Promise<CheckCountsResult> => {
    const runs: unknown[] = [];
    for (let page = 1; page <= 100; page += 1) {
      const url =
        `https://api.github.com/repos/${id.owner}/${id.repo}/commits/${encodeURIComponent(sha)}` +
        `/check-runs?per_page=100${page === 1 ? '' : `&page=${String(page)}`}`;
      const res = await fetchJson(url, token);
      if (!res.ok || res.body === null || typeof res.body !== 'object' || Array.isArray(res.body)) {
        return { ok: false };
      }
      const pageRuns = (res.body as Record<string, unknown>).check_runs;
      if (!Array.isArray(pageRuns)) return { ok: false };
      for (const run of pageRuns) runs.push(run);
      const total = (res.body as Record<string, unknown>).total_count;
      if (pageRuns.length < 100 || (typeof total === 'number' && runs.length >= total)) break;
      if (page === 100) return { ok: false };
    }
    return { ok: true, checks: countsFromRuns(runs), failedNames: failedRunNames(runs) };
  };

  const commitStatusCounts = async (
    id: GitHubIdentity,
    sha: string,
    token: string,
  ): Promise<CheckCountsResult> => {
    const statuses: unknown[] = [];
    // `statuses` is empty when the repo uses no legacy statuses; the endpoint's own
    // rollup `state` is 'pending' in that case, so we count the array (0 → no-op),
    // never the rollup — otherwise a check-runs-only repo would look forever pending.
    for (let page = 1; page <= 100; page += 1) {
      const url =
        `https://api.github.com/repos/${id.owner}/${id.repo}/commits/${encodeURIComponent(sha)}` +
        `/status?per_page=100${page === 1 ? '' : `&page=${String(page)}`}`;
      const res = await fetchJson(url, token);
      if (!res.ok || res.body === null || typeof res.body !== 'object' || Array.isArray(res.body)) {
        return { ok: false };
      }
      const pageStatuses = (res.body as Record<string, unknown>).statuses;
      if (!Array.isArray(pageStatuses)) return { ok: false };
      for (const status of pageStatuses) statuses.push(status);
      if (pageStatuses.length < 100) break;
      if (page === 100) return { ok: false };
    }
    return {
      ok: true,
      checks: countsFromStatuses(statuses),
      failedNames: failedStatusNames(statuses),
    };
  };

  const checkCounts = async (
    id: GitHubIdentity,
    sha: string,
    token: string,
  ): Promise<CheckCountsResult> => {
    const runs = await checkRunCounts(id, sha, token);
    // Legacy commit statuses come from outside services and most repositories
    // have none; read on every poll of running CI, they were a charged request
    // each time. They are read once every check run has finished, green or red.
    // While one still runs, a failing status is deliberately not seen: the
    // pipeline reads running (or failed, if a check run failed) until CI
    // finishes, the status is not named, and the counts leave statuses out. A
    // check run that never starts, such as one awaiting approval, keeps it
    // unseen; the pipeline reads running throughout, so nothing merges on it. A
    // repository without check runs still reads them, as does one whose check
    // runs cannot be read.
    if (runs.ok && runs.checks.pending > 0) return runs;
    const statuses = await commitStatusCounts(id, sha, token);
    if (runs.ok && statuses.ok)
      return {
        ok: true,
        checks: mergeChecks(runs.checks, statuses.checks),
        failedNames: failedNames([...(runs.failedNames ?? []), ...(statuses.failedNames ?? [])]),
      };
    // GitHub App installation tokens can read check-runs while the legacy combined
    // commit-status endpoint returns 403 for the same repo. Do not hide the PR bar
    // in that case; use whichever signal source is available.
    if (runs.ok) return runs;
    if (statuses.ok) return statuses;
    return { ok: false };
  };

  const workflowRunCounts = async (
    id: GitHubIdentity,
    sha: string,
    token: string,
  ): Promise<CheckCountsResult> => {
    const runs: unknown[] = [];
    for (let page = 1; page <= 100; page += 1) {
      const url =
        `https://api.github.com/repos/${id.owner}/${id.repo}/actions/runs` +
        `?head_sha=${encodeURIComponent(sha)}&per_page=100${page === 1 ? '' : `&page=${String(page)}`}`;
      const res = await fetchJson(url, token);
      if (!res.ok || res.body === null || typeof res.body !== 'object' || Array.isArray(res.body)) {
        return { ok: false };
      }
      const pageRuns = (res.body as Record<string, unknown>).workflow_runs;
      if (!Array.isArray(pageRuns)) return { ok: false };
      for (const run of pageRuns as unknown[]) runs.push(run);
      const total = (res.body as Record<string, unknown>).total_count;
      if (pageRuns.length < 100 || (typeof total === 'number' && runs.length >= total)) break;
      if (page === 100) return { ok: false };
    }
    return { ok: true, checks: countsFromRuns(runs) };
  };

  const MERGE_STATES: readonly NonNullable<PullRequestStatus['mergeState']>[] = [
    'clean',
    'dirty',
    'blocked',
    'behind',
    'unstable',
    'draft',
    'unknown',
  ];
  const mergeStateOf = (body: Record<string, unknown>): PullRequestStatus['mergeState'] => {
    const raw = body.mergeable_state;
    return typeof raw === 'string' &&
      (MERGE_STATES as readonly string[]).includes(raw) &&
      raw !== 'unknown'
      ? (raw as NonNullable<PullRequestStatus['mergeState']>)
      : undefined;
  };

  const openPrMergeable = async (
    id: GitHubIdentity,
    number: number,
    token: string,
  ): Promise<
    | {
        ok: true;
        value: boolean | null;
        mergeState: PullRequestStatus['mergeState'];
        viewerCanMerge?: boolean;
      }
    | { ok: false }
  > => {
    const url = `https://api.github.com/repos/${id.owner}/${id.repo}/pulls/${String(number)}`;
    const res = await fetchJson(url, token);
    if (!res.ok || res.body === null || typeof res.body !== 'object' || Array.isArray(res.body)) {
      return { ok: false };
    }
    const body = res.body as Record<string, unknown>;
    const mergeable = body.mergeable;
    const base = body.base as { repo?: { permissions?: { push?: boolean } } } | undefined;
    // Repository write access cannot promise bypass of branch protection. Only
    // an explicit denial is useful here; missing permissions remain unknown.
    return mergeable === null || typeof mergeable === 'boolean'
      ? {
          ok: true,
          value: mergeable,
          mergeState: mergeStateOf(body),
          ...(base?.repo?.permissions?.push === false ? { viewerCanMerge: false } : {}),
        }
      : { ok: false };
  };

  // One GitHub query. Distinguishes a successful answer (200, possibly "no PR" =
  // null) from a hard failure, so only real answers get cached — a transient error
  // doesn't pin a stale null for the whole TTL.
  const lookup = async (
    id: GitHubIdentity,
    branch: string,
    token: string,
    number?: number,
  ): Promise<{ ok: boolean; status: PullRequestStatus | null }> => {
    try {
      const pulls = `https://api.github.com/repos/${id.owner}/${id.repo}/pulls`;
      const head = encodeURIComponent(`${id.owner}:${branch}`);
      const res = await fetchJson(
        number === undefined
          ? `${pulls}?head=${head}&state=all&sort=updated&direction=desc&per_page=100`
          : `${pulls}/${number}`,
        token,
      );
      if (!res.ok) return { ok: false, status: null };
      const body = res.body;
      const sourceMatches = (candidate: unknown, strict: boolean): boolean => {
        if (candidate === null || typeof candidate !== 'object') return false;
        const source = (candidate as { head?: { ref?: unknown; repo?: { full_name?: unknown } } })
          .head;
        const fullName = source?.repo?.full_name;
        if (strict && (typeof fullName !== 'string' || source?.ref !== branch)) return false;
        if (source && 'repo' in source && typeof fullName !== 'string') return false;
        return (
          (source?.ref === undefined || source.ref === branch) &&
          (typeof fullName !== 'string' ||
            fullName.toLowerCase() === `${id.owner}/${id.repo}`.toLowerCase())
        );
      };
      const candidates: unknown[] = Array.isArray(body)
        ? body.filter((candidate: unknown) => sourceMatches(candidate, false))
        : [];
      const raw =
        number !== undefined
          ? body
          : (candidates.find(
              (candidate) => (candidate as Record<string, unknown>).state === 'open',
            ) ?? candidates[0]);
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: true, status: null };
      }
      const pr = raw as Record<string, unknown>;
      const num = pr.number;
      const title = pr.title;
      const htmlUrl = pr.html_url;
      const stateRaw = pr.state;
      const updatedAt = pr.updated_at;
      const mergedAt = pr.merged_at;
      const completedAt = mergedAt ?? pr.closed_at;
      const mergeCommitSha = pr.merge_commit_sha;
      const headObj = pr.head;
      if (number !== undefined && (num !== number || !sourceMatches(raw, true)))
        return { ok: true, status: null };
      const sha =
        headObj !== null && typeof headObj === 'object' && !Array.isArray(headObj)
          ? (headObj as Record<string, unknown>).sha
          : undefined;
      const baseObj =
        pr.base !== null && typeof pr.base === 'object' && !Array.isArray(pr.base)
          ? (pr.base as Record<string, unknown>)
          : undefined;
      const baseRef = baseObj?.ref;
      const baseSha = baseObj?.sha;
      if (typeof num !== 'number' || !Number.isInteger(num) || num <= 0) {
        return { ok: true, status: null };
      }
      const phase: PullRequestStatus['phase'] =
        stateRaw === 'open'
          ? 'open'
          : typeof mergedAt === 'string' && mergedAt.length > 0
            ? 'merged'
            : 'closed';
      const identified = {
        number: num,
        title: typeof title === 'string' && title.length > 0 ? title : `PR #${String(num)}`,
        url:
          typeof htmlUrl === 'string' && htmlUrl.length > 0
            ? htmlUrl
            : `https://github.com/${id.owner}/${id.repo}/pull/${String(num)}`,
        phase,
        ...(typeof completedAt === 'string' && completedAt.length > 0 ? { completedAt } : {}),
        ...(typeof updatedAt === 'string' && updatedAt.length > 0 ? { updatedAt } : {}),
        ...(typeof sha === 'string' && sha.length > 0 ? { headSha: sha } : {}),
        ...(phase === 'merged' && typeof mergeCommitSha === 'string' && mergeCommitSha.length > 0
          ? { mergeCommitSha }
          : {}),
        ...(typeof baseRef === 'string' && baseRef.length > 0 ? { baseRef } : {}),
        ...(typeof baseSha === 'string' && baseSha.length > 0 ? { baseSha } : {}),
      };
      // The pull request exists even when its checks cannot be read. Without its
      // identity a newly opened one would look like no pull request at all.
      const unread = {
        ok: false,
        status: {
          ...identified,
          pipeline: 'unknown' as const,
          checks: emptyChecks,
          mergeable: null,
          observationFailed: true,
        },
      };
      const statusSha =
        phase === 'merged' && typeof mergeCommitSha === 'string' && mergeCommitSha.length > 0
          ? mergeCommitSha
          : typeof sha === 'string'
            ? sha
            : undefined;
      const checksResult: CheckCountsResult =
        statusSha === undefined
          ? { ok: true, checks: emptyChecks }
          : phase === 'merged'
            ? await workflowRunCounts(id, statusSha, token)
            : await checkCounts(id, statusSha, token);
      if (!checksResult.ok) return unread;
      const checks = checksResult.checks;
      const pipeline = pipelineFromChecks(checks);
      // Push workflows can still be running when a base update introduces a
      // conflict. Probe every open PR so background discovery can repair it
      // without waiting for CI or for someone to open the session.
      // Preserve null while GitHub is still computing mergeability.
      const greenPath = phase === 'open' && pipeline === 'success';
      const mergeability =
        phase === 'open'
          ? await openPrMergeable(id, num, token)
          : { ok: true as const, value: null, mergeState: undefined };
      // A failed lookup is only fatal on the green path, where mergeability decides
      // whether the merge button lights up. The conflict probe is BEST-EFFORT: it fires
      // on states every PR passes through normally — no checks yet is how each one
      // starts — and dropping the whole status because the detail call hiccuped would
      // make the PR chip disappear from the session, a far worse failure than not yet
      // knowing whether it conflicts. Degrade to "no conflict signal", retry next poll.
      if (!mergeability.ok && greenPath) return unread;
      const mergeable = mergeability.ok ? mergeability.value : null;
      const mergeState = mergeability.ok ? mergeability.mergeState : undefined;
      return {
        ok: true,
        status: {
          ...identified,
          pipeline,
          checks,
          ...(checksResult.failedNames?.length ? { failedChecks: checksResult.failedNames } : {}),
          mergeable,
          ...(mergeability.ok &&
          'viewerCanMerge' in mergeability &&
          typeof mergeability.viewerCanMerge === 'boolean'
            ? { viewerCanMerge: mergeability.viewerCanMerge }
            : {}),
          ...(mergeState === undefined ? {} : { mergeState }),
        },
      };
    } catch {
      return { ok: false, status: null };
    }
  };

  const prStatusForBranch = async (
    branch: string,
    number?: number,
  ): Promise<PullRequestStatus | null> => {
    if (branch === '') return null;
    const id = await identity();
    if (id === null) return null;
    const tokenState =
      opts.failureCooldownFor?.(
        id.owner,
        id.repo,
        opts.tokenScope ? `mint:${opts.tokenScope}` : undefined,
      ) ?? localRateLimitCooldown;
    const token = opts.asyncToken
      ? await readGitHubPollingToken(
          tokenState,
          async () => {
            try {
              return (await opts.asyncToken!(id.owner, id.repo)) ?? resolveToken();
            } catch {
              return resolveToken();
            }
          },
          now,
          failureBackoffMs,
        )
      : resolveToken();
    const credential =
      token === undefined ? (lastCredential ?? 'unavailable') : credentialId(token);
    if (token !== undefined) lastCredential = credential;
    const cacheKey = `${credential}\0${branch}${number === undefined ? '' : `\0${number}`}`;
    let cached = cache.get(cacheKey);
    const unavailableCachedStatus = (): PullRequestStatus | null => {
      if (cached?.status === undefined || cached.status === null) {
        if (opts.reportObservationErrors)
          throw new ForgeObservationError('unavailable', 'pull-status');
        return null;
      }
      // Drop every live signal, `mergeState` included: while GitHub is unreachable we
      // can't know whether a cached conflict still stands, and a stale `dirty` would
      // keep the conflict UI red (and re-arm the repair automation) on no evidence.
      const stale = { ...cached.status };
      delete stale.mergeState;
      return {
        ...stale,
        pipeline: 'unknown',
        observationFailed: true,
        checks: emptyChecks,
        mergeable: null,
      };
    };
    let localFailureCooldown = localFailureCooldowns.get(credential);
    if (!localFailureCooldown) {
      localFailureCooldown = { until: 0 };
      localFailureCooldowns.set(credential, localFailureCooldown);
    }
    const failureCooldown =
      opts.failureCooldownFor?.(id.owner, id.repo, credential) ?? localFailureCooldown;
    const rateLimitCooldown =
      opts.failureCooldownFor?.(id.owner, id.repo) ?? localRateLimitCooldown;
    if (now() < Math.max(failureCooldown.until, rateLimitCooldown.until)) {
      return unavailableCachedStatus();
    }
    if (cached?.retryAt !== undefined && now() < cached.retryAt) return unavailableCachedStatus();
    const recoveryCooldown =
      rateLimitCooldown.until > failureCooldown.until ? rateLimitCooldown : failureCooldown;
    let releaseProbe: (() => void) | undefined;
    let probe: Promise<void> | undefined;
    // Normal refreshes remain concurrent. Only the first request after an expired
    // failure cooldown becomes the recovery probe; waiters either observe its new
    // cooldown or are released together when it succeeds and resets `until`.
    if (recoveryCooldown.until > 0) {
      while (recoveryCooldown.inFlight !== undefined) {
        await recoveryCooldown.inFlight;
        if (now() < Math.max(failureCooldown.until, rateLimitCooldown.until))
          return unavailableCachedStatus();
        if (recoveryCooldown.until === 0) break;
      }
      if (recoveryCooldown.until > 0) {
        probe = new Promise<void>((resolve) => {
          releaseProbe = resolve;
        });
        recoveryCooldown.inFlight = probe;
      }
    }
    try {
      const tokenUnavailable = (): PullRequestStatus | null => {
        failureCooldown.until = Math.max(failureCooldown.until, now() + failureBackoffMs);
        return unavailableCachedStatus();
      };
      if (token === undefined) {
        return opts.asyncToken === undefined ? (cached?.status ?? null) : tokenUnavailable();
      }
      if (cached !== undefined) {
        const ttl = cached.status === null ? negativeTtlMs : ttlMs;
        if (now() - cached.at < ttl) return cached.status;
      }
      const result = await lookup(id, branch, token, number);
      if (rateLimitDeadline > now())
        rateLimitCooldown.until = Math.max(rateLimitCooldown.until, rateLimitDeadline);
      else rateLimitDeadline = 0;
      if (result.ok) {
        if (probe !== undefined && recoveryCooldown.until <= now()) recoveryCooldown.until = 0;
        const entry = { status: result.status, at: now() };
        cache.set(cacheKey, entry);
        return result.status;
      }
      if (result.status !== null) {
        // GitHub answered and named the pull request; only its checks were unreadable.
        // That pauses this pull request, not every other one of the repository: each
        // read refused by a shared pause counted as a failure of its own and kept
        // healthy pull requests unavailable for minutes.
        if (probe !== undefined && recoveryCooldown.until <= now()) recoveryCooldown.until = 0;
        cached = {
          status: result.status,
          at: -Infinity,
          retryAt: now() + Math.min(failureBackoffMs, PULL_REQUEST_RETRY_MS),
        };
        cache.set(cacheKey, cached);
        return unavailableCachedStatus();
      }
      // Do not keep presenting an old in-progress count as live forever when GitHub
      // is unavailable or rate-limited. Preserve the PR identity/bar, but make its
      // check state explicitly unknown until a later refresh succeeds.
      failureCooldown.until = Math.max(failureCooldown.until, now() + failureBackoffMs);
      return unavailableCachedStatus();
    } finally {
      if (probe !== undefined && recoveryCooldown.inFlight === probe) {
        delete recoveryCooldown.inFlight;
      }
      releaseProbe?.();
    }
  };

  const prStatusForBranches = async (
    branches: readonly string[],
  ): Promise<PullRequestStatus | null> => {
    // Dedupe while preserving order — the caller lists the worktree HEAD first, then
    // the session's other branches most-recently-active first.
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const b of branches) {
      if (b !== '' && !seen.has(b)) {
        seen.add(b);
        ordered.push(b);
      }
    }
    if (ordered.length === 0) return null;
    const statuses = await Promise.all(ordered.map((b) => prStatusForBranch(b).catch(() => null)));
    // Prefer an OPEN PR — the actionable one for a session. Among opens, the most
    // recently updated on GitHub wins; a tie (or a missing `updatedAt`) keeps the
    // earlier — i.e. more-recently-active-in-this-worktree — branch. This is what
    // surfaces a PR on a branch OTHER than the worktree HEAD for multi-branch sessions.
    let best: PullRequestStatus | null = null;
    for (const s of statuses) {
      if (s === null || s.phase !== 'open') continue;
      if (best === null || (s.updatedAt ?? '') > (best.updatedAt ?? '')) best = s;
    }
    if (best !== null) return best;
    // No open PR on any branch → preserve the single-branch answer exactly: the
    // worktree HEAD's own status (a merged/closed PR, or null). Other branches'
    // merged/closed PRs are intentionally ignored so single-branch behavior is
    // unchanged and a stale phase-2 PR can't shadow the session's real HEAD state.
    return statuses[0] ?? null;
  };

  return {
    async prForBranch(branch: string): Promise<number | null> {
      const status = await prStatusForBranch(branch).catch(() => null);
      return status?.number ?? null;
    },
    prStatusForBranch,
    prStatusForBranches,
    async mergePr(number: number, expectedHeadSha?: string): Promise<boolean> {
      const id = await identity();
      let token: string | undefined;
      const mint = opts.mergeToken ?? opts.asyncToken;
      if (id !== null && mint !== undefined) {
        try {
          token = await mint(id.owner, id.repo);
        } catch {
          // Fall through to the explicitly configured legacy token source.
        }
      }
      if (opts.mergeToken === undefined) token ??= resolveToken();
      if (token === undefined || id === null || !Number.isInteger(number) || number <= 0) {
        return false;
      }
      const url = `https://api.github.com/repos/${id.owner}/${id.repo}/pulls/${String(number)}`;
      const confirmMerged = async (): Promise<boolean> => {
        // A lost PUT response can follow a completed merge. Read the PR directly:
        // the branch status cache and its conditional GET may still say "open".
        try {
          const res = await doFetch(url, {
            headers: githubHeaders(token),
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!res.ok) return false;
          const body: unknown = await res.json();
          if (body === null || typeof body !== 'object' || Array.isArray(body)) return false;
          const mergedAt = (body as Record<string, unknown>).merged_at;
          if (typeof mergedAt !== 'string' || mergedAt.length === 0) return false;
          cache.clear();
          forgetRepositoryResponses(responseCache, id.owner, id.repo);
          return true;
        } catch {
          return false;
        }
      };
      try {
        const res = await doFetch(`${url}/merge`, {
          method: 'PUT',
          headers: githubHeaders(token),
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify({
            merge_method: 'squash',
            ...(expectedHeadSha !== undefined ? { sha: expectedHeadSha } : {}),
          }),
        });
        if (!res.ok) {
          if (await confirmMerged()) return true;
          const refusal: unknown = await res.json().catch(() => undefined);
          if (isForgeMergePermissionDenied(res.status, refusal))
            throw new ForgeMergePermissionError();
          return false;
        }
        cache.clear();
        forgetRepositoryResponses(responseCache, id.owner, id.repo);
        return true;
      } catch (error) {
        if (error instanceof ForgeMergePermissionError) throw error;
        return confirmMerged();
      }
    },
  };
}

/**
 * Looks up a repo's LATEST published/prerelease release for the project overview. Unlike the
 * PR service this is NOT scoped to a single `origin` — it takes (owner,
 * repo) per call and serves the whole fleet from one instance (mirrors the
 * installation service's fleet-wide shape), because the overview lists every
 * installed repo.
 *
 * Non-blocking by contract: {@link latestRelease} NEVER awaits the network. It
 * returns the cached answer immediately and refreshes in the BACKGROUND when the
 * entry is stale — so `GET /projects` (polled every few seconds by the overview)
 * stays fast and the version fills in on a subsequent poll. GitHub is hit at most
 * once per repo per `ttlMs`, so a polled overview can't burn rate limit.
 * Best-effort like the sibling services: any failure leaves the last good value
 * in place and never throws.
 *
 * The return TRISTATE lets a persisting caller tell "not known yet" from
 * "confirmed no release" so it can clear a stale persisted value on the latter:
 *   - `undefined` → UNKNOWN: cold cache (a refresh was just kicked) or no token.
 *                   The caller should keep serving whatever it has persisted.
 *   - `null`      → CONFIRMED no published release (GitHub answered an empty list).
 *   - a summary   → the latest published release.
 */
export interface GitHubReleaseService {
  latestRelease(owner: string, repo: string): ReleaseSummary | null | undefined;
  refreshLatestRelease(owner: string, repo: string): Promise<ReleaseSummary | null | undefined>;
}

export interface GitHubReleaseServiceOptions {
  /** GitHub token or token provider — see {@link GitHubTokenSource}. */
  token?: GitHubTokenSource | undefined;
  /** Optional async token provider for callers that can await a refresh, e.g.
   *  DB-backed GitHub App credentials that mint a repo-scoped installation token. */
  asyncToken?: ((owner: string, repo: string) => Promise<string | undefined>) | undefined;
  /** Injected fetch (tests); defaults to the global `fetch`. */
  fetch?: HttpFetch;
  /** Per-repo cache TTL in ms (default 5min — releases change rarely; keeps a
   *  polled overview from hitting GitHub more than ~once/5min/repo). */
  ttlMs?: number;
  /** Per-request timeout in ms (default 8s) — an abort degrades to no-update. */
  timeoutMs?: number;
  /** Clock seam (tests). */
  now?: () => number;
}

/** Map a raw GitHub release object to a {@link ReleaseSummary}, or null when the
 *  tag is missing/ill-typed (a garbled row is dropped rather than shown). The
 *  `html_url` is essentially always present from the releases API; owner/repo
 *  are threaded only for the defensive fallback. */
function toReleaseSummary(
  raw: Record<string, unknown>,
  owner: string,
  repo: string,
): ReleaseSummary | null {
  const tag = raw.tag_name;
  if (typeof tag !== 'string' || tag === '') return null;
  const name = raw.name;
  const url = raw.html_url;
  const publishedAt = raw.published_at;
  return {
    tag,
    name: typeof name === 'string' && name.length > 0 ? name : null,
    url:
      typeof url === 'string' && url.length > 0
        ? url
        : `https://github.com/${owner}/${repo}/releases/tag/${encodeURIComponent(tag)}`,
    publishedAt: typeof publishedAt === 'string' && publishedAt.length > 0 ? publishedAt : null,
  };
}

export function createGitHubReleaseService(
  opts: GitHubReleaseServiceOptions,
): GitHubReleaseService {
  const doFetch: HttpFetch = opts.fetch ?? ((url, init) => fetch(url, init));
  const ttlMs = opts.ttlMs ?? 300_000;
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const now = opts.now ?? ((): number => Date.now());
  const resolveToken = makeTokenResolver(opts.token);

  // Per-repo cache. `at` timestamps the last SETTLED answer (200 or 404) so a
  // fresh entry short-circuits; `release` is null for "no releases yet".
  const cache = new Map<string, { release: ReleaseSummary | null; at: number }>();
  // In-flight guard so overlapping polls don't fire duplicate refreshes for the
  // same repo — the fetch is fire-and-forget, so without this a burst of polls
  // during a cold/stale window would each launch their own request.
  const inflight = new Map<string, Promise<void>>();

  const refresh = async (
    owner: string,
    repo: string,
    key: string,
    token: string,
  ): Promise<void> => {
    try {
      // Do not use `/releases/latest`: GitHub intentionally excludes prereleases
      // there, so monorepos that publish package prereleases look empty. The list
      // endpoint returns releases + prereleases in reverse chronological order.
      // Walk pages until the first visible release; only a fully exhausted list is
      // the unambiguous "no published releases" answer.
      let nextUrl: string | null =
        `https://api.github.com/repos/${owner}/${repo}/releases?per_page=100`;
      while (nextUrl !== null) {
        const res = await doFetch(nextUrl, {
          headers: githubHeaders(token),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return; // transient failure: keep the last good value
        const body: unknown = await res.json();
        if (!Array.isArray(body)) return;
        for (const item of body) {
          if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
          if ((item as Record<string, unknown>).draft === true) continue;
          const summary = toReleaseSummary(item as Record<string, unknown>, owner, repo);
          if (summary !== null) {
            cache.set(key, { release: summary, at: now() });
            return;
          }
        }
        nextUrl = nextLink(extractLinkHeader(res));
        if (nextUrl !== null) {
          const parsed = new URL(nextUrl);
          if (
            parsed.protocol !== 'https:' ||
            parsed.hostname !== 'api.github.com' ||
            parsed.pathname !== `/repos/${owner}/${repo}/releases`
          )
            return;
        }
      }
      cache.set(key, { release: null, at: now() });
    } catch {
      // Network error / abort: leave the cache untouched (serve last good / null).
    } finally {
      inflight.delete(key);
    }
  };

  const startRefresh = (owner: string, repo: string, key: string, token: string): Promise<void> => {
    let pending = inflight.get(key);
    if (pending === undefined) {
      pending = refresh(owner, repo, key, token);
      inflight.set(key, pending);
    }
    return pending;
  };

  return {
    latestRelease(owner: string, repo: string): ReleaseSummary | null | undefined {
      // Inert without a currently-resolvable token (GitHub not configured):
      // UNKNOWN, not "no release" — a persisting caller must not clear a value it
      // persisted earlier just because the token is momentarily absent.
      const token = resolveToken();
      if (token === undefined || owner === '' || repo === '') return undefined;
      const o = owner.toLowerCase();
      const r = repo.toLowerCase();
      const key = `${o}/${r}`;
      const cached = cache.get(key);
      const fresh = cached !== undefined && now() - cached.at < ttlMs;
      if (!fresh) {
        // Kick a background refresh; never await it (keeps GET /projects fast).
        void startRefresh(o, r, key, token);
      }
      // No settled answer yet → UNKNOWN (undefined). A settled entry returns its
      // value: `null` for a confirmed empty release list, or the release summary.
      return cached === undefined ? undefined : cached.release;
    },

    async refreshLatestRelease(
      owner: string,
      repo: string,
    ): Promise<ReleaseSummary | null | undefined> {
      if (owner === '' || repo === '') return undefined;
      let token: string | undefined;
      if (opts.asyncToken !== undefined) {
        try {
          token = await opts.asyncToken(owner, repo);
        } catch {
          // Fall through to the explicitly configured legacy token source.
        }
      }
      token ??= resolveToken();
      if (token === undefined) return undefined;
      const o = owner.toLowerCase();
      const r = repo.toLowerCase();
      const key = `${o}/${r}`;
      const cached = cache.get(key);
      if (cached !== undefined && now() - cached.at < ttlMs) return cached.release;
      await startRefresh(o, r, key, token);
      return cache.get(key)?.release;
    },
  };
}

/**
 * One repo the GitHub App-installation is installed on (concept §19, #174).
 * Trimmed to the fields the multi-repo fleet-registry cache needs: owner + repo
 * name (both lowercase per §19.0 since GitHub identities are case-insensitive and
 * the `projects` table lowercases on persist), plus GitHub's archive flag so
 * pickers can hide archived repos.
 */
interface InstallationRepo {
  owner: string;
  repo: string;
  archived?: boolean;
  /** GitHub's rename-stable repository ID (decimal), when GitHub reports one. */
  id?: string;
}

/**
 * Lists the repos the GitHub App-installation is installed on (concept §19,
 * #174) — the live source of the `projects` cache (`GET /projects`). Like {@link
 * GitHubPrService} it's best-effort: inert (`[]`) without a resolvable token,
 * degrades to `[]` (or the last good list) on any API error, never throws.
 * Paginated via GitHub's `Link: <next>; rel="next"` header so the full
 * installation set is fetched in one call regardless of how many repos the App
 * scopes — Verity caches every repo as a `projects` row keyed by `(owner, repo)`
 * (the `state` survives even when the repo has been provisioned).
 *
 * Unlike the PR service this is NOT scoped to a single repo's `origin`
 * identity — it queries the App-installation-level endpoint
 * `GET /installation/repositories`, available to any `ghs_*` App-installation
 * token minted from the DB-backed GitHub App credentials. No
 * `repoDir`/`git` dependency.
 */
export interface GitHubInstallationService {
  listInstallationRepos(): Promise<InstallationRepo[]>;
}

export interface GitHubInstallationServiceOptions {
  /** GitHub token or token provider — see {@link GitHubTokenSource}. */
  token?: GitHubTokenSource | undefined;
  /** Optional async installation-token provider for DB-backed GitHub App credentials. */
  asyncToken?: (() => Promise<string | undefined>) | undefined;
  /** Injected fetch (tests); defaults to the global `fetch`. */
  fetch?: HttpFetch;
  /** Cache TTL in ms (default 60s). */
  ttlMs?: number;
  /** Per-request timeout in ms (default 10s — paginating across many repos takes
   *  longer than the PR lookup). */
  timeoutMs?: number;
  /** Repos per page (default 100 — GitHub's max; minimizes round-trips for fleets
   *  with many installed repos). */
  perPage?: number;
  /** Clock seam (tests). */
  now?: () => number;
}

/** Parse GitHub's `Link: <https://api.github.com/...&page=2>; rel="next", <...>; rel="prev"`
 *  response header into the `next` URL to paginate on, or `null` when there is
 *  no next page (last page reached / header absent). Robust to multiple
 *  comma/semicolon-separated entries. */
function nextLink(header: string | null | undefined): string | null {
  if (header === null || header === undefined || header === '') return null;
  // GitHub uses `, ` between entries and `; ` inside an entry: `<url>; rel="next", <url>; rel="prev"`.
  for (const entry of header.split(',')) {
    const [urlPart, relPart] = entry.split(';');
    if (urlPart === undefined || relPart === undefined) continue;
    const match = /rel="next"/.exec(relPart);
    if (match !== null) {
      const m = /<([^>]+)>/.exec(urlPart.trim());
      if (m !== null && m[1] !== undefined) return m[1];
    }
  }
  return null;
}

/** Map a raw GitHub `repositories[i]` object to an {@link InstallationRepo}, or
 *  null when the required fields are missing/ill-typed (the repo is dropped
 *  rather than crashing the list). */
function toInstallationRepo(raw: Record<string, unknown>): InstallationRepo | null {
  const owner = raw.owner;
  if (owner === null || typeof owner !== 'object' || Array.isArray(owner)) return null;
  const login = (owner as Record<string, unknown>).login;
  const name = raw.name;
  const archived = raw.archived;
  const id = raw.id;
  if (typeof login !== 'string' || login === '') return null;
  if (typeof name !== 'string' || name === '') return null;
  return {
    owner: login.toLowerCase(),
    repo: name.toLowerCase(),
    ...(archived === true ? { archived: true } : {}),
    ...(typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? { id: String(id) } : {}),
  };
}

export function createGitHubInstallationService(
  opts: GitHubInstallationServiceOptions,
): GitHubInstallationService {
  const doFetch: HttpFetch = opts.fetch ?? ((url, init) => fetch(url, init));
  const ttlMs = opts.ttlMs ?? 60_000;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const perPage = Math.min(Math.max(opts.perPage ?? 100, 1), 100);
  const now = opts.now ?? ((): number => Date.now());
  const resolveToken = makeTokenResolver(opts.token);
  const resolveAsyncToken = opts.asyncToken;

  let cache: { repos: InstallationRepo[]; at: number } | undefined;

  // Walks all pages via the Link header, accumulating into one flat list. Each
  // page's fetch is independently timeout-bounded; a failure on any page
  // short-circuits the whole walk to `{ ok: false }` so the previous cached list
  // (if any) is served stale rather than a half-fetched new one — a partial
  // installation view, missing repos the App can't see, would be worse than
  // keeping the last good full list.
  const walkAllPages = async (
    token: string,
  ): Promise<{ ok: boolean; repos: InstallationRepo[] }> => {
    const repos: InstallationRepo[] = [];
    let nextUrl: string | null =
      `https://api.github.com/installation/repositories?per_page=${String(perPage)}&sort=full_name&direction=asc`;
    try {
      while (nextUrl !== null) {
        const res = await doFetch(nextUrl, {
          headers: githubHeaders(token),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return { ok: false, repos: [] };
        const body: unknown = await res.json();
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          return { ok: false, repos: [] };
        }
        const list = (body as Record<string, unknown>).repositories;
        if (!Array.isArray(list)) return { ok: false, repos: [] };
        for (const it of list) {
          if (it === null || typeof it !== 'object' || Array.isArray(it)) continue;
          const r = toInstallationRepo(it as Record<string, unknown>);
          if (r !== null) repos.push(r);
        }
        // Follow the `Link` header's `rel="next"` URL if present.
        const linkHeader = extractLinkHeader(res);
        nextUrl = nextLink(linkHeader);
        if (nextUrl !== null) {
          const parsed = new URL(nextUrl);
          if (
            parsed.protocol !== 'https:' ||
            parsed.hostname !== 'api.github.com' ||
            parsed.pathname !== '/installation/repositories'
          ) {
            return { ok: false, repos: [] };
          }
        }
      }
      return { ok: true, repos };
    } catch {
      return { ok: false, repos: [] };
    }
  };

  return {
    async listInstallationRepos(): Promise<InstallationRepo[]> {
      // Inert without a currently-resolvable token (GitHub not configured).
      let token: string | undefined;
      if (resolveAsyncToken !== undefined) {
        try {
          token = await resolveAsyncToken();
        } catch {
          // Fall through to the explicitly configured legacy token source.
        }
      }
      token ??= resolveToken();
      if (token === undefined || token.trim().length === 0) return [];
      if (cache !== undefined && now() - cache.at < ttlMs) return cache.repos;
      const result = await walkAllPages(token);
      if (result.ok) {
        cache = { repos: result.repos, at: now() };
        return result.repos;
      }
      // Hard failure: don't cache it; serve the last good list if we have one.
      return cache?.repos ?? [];
    },
  };
}

/** Extract the raw `Link` header from an {@link HttpResponse}. The header is
 *  optional on the type — pages degrade to one page when absent (which a test
 *  single-page fixture omits deliberately). Real `fetch` responses carry it. */
function extractLinkHeader(res: HttpResponse): string | null {
  if (res.headers === undefined) return null;
  try {
    return res.headers.get('link') ?? null;
  } catch {
    return null;
  }
}
