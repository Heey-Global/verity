import { createHash } from 'node:crypto';
import { ForgeObservationError, observationFailure } from './forge-observation-error.js';
import type { ProjectRecord } from '@verity/store';
import type { GitOutput } from './branches.js';
import type { BranchMove } from './code-review/automation-merge.js';
import type { ForgePrService, ForgeProvider, ForgeRepoRef } from './forge-provider.js';
import type { GitHubProjectTokenMint } from './github-app-token.js';
import {
  createGitHubIdentityResolver,
  createGitHubInstallationService,
  createGitHubPrService,
  createGitHubResponseCache,
  createGitHubReleaseService,
  openPullRequest,
  parseGitHubRemote,
  type HttpFetch,
  type HttpResponse,
} from './github.js';
import { listProjectGitHubIssues } from './project-github-issues.js';
import { createGitHubRepositoryOperations } from './github-repository-operations.js';
import { GitHubPollCache, type GitHubPollingCooldown } from './github-poll-cache.js';
import {
  trackGitHubFetch,
  type GitHubCallerCategory,
  type GitHubRateBudget,
} from './github-rate-budget.js';

export interface GitHubForgeProviderOptions {
  /** Cached repository-scoped installation token used for PR, release and broker calls. */
  projectTokenMint: GitHubProjectTokenMint;
  discoveryTokenMint?: GitHubProjectTokenMint;
  discoveryPrTokenMint?: GitHubProjectTokenMint;
  repositoryStatusTokenMint?: GitHubProjectTokenMint;
  /** Narrower read-only mint for the issue list. */
  issuesTokenMint: GitHubProjectTokenMint;
  /** Metadata-only installation token for the repository list. Rejections propagate,
   *  so a sealed secret store can surface as such instead of as an empty list. */
  installationToken: () => Promise<string | undefined>;
  /** Per-branch PR status cache TTL in ms; the service default applies when omitted. */
  prStatusTtlMs?: number;
  /** Injected git runner (tests). */
  git?: GitOutput;
  /** Injected fetch (tests). */
  fetch?: HttpFetch;
  /** Installation-wide rate-limit observer shared with other GitHub readers. */
  rateBudget?: GitHubRateBudget;
}

/** Whether a failed discovery response is a rate limit, and until when to
 * pause the repository's discovery and pull request readers. */
function discoveryLimit(response: HttpResponse): { limited: boolean; until: number } {
  const retry = Number(response.headers?.get('retry-after') ?? undefined);
  const reset = Number(response.headers?.get('x-ratelimit-reset') ?? undefined) * 1000;
  const limited =
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers?.get('x-ratelimit-remaining') === '0' || retry > 0));
  const until = Math.max(
    Date.now() + 60_000,
    Number.isFinite(retry) ? Date.now() + Math.min(retry * 1000, 3_600_000) : 0,
    limited && Number.isFinite(reset) ? Math.min(reset, Date.now() + 3_600_000) : 0,
  );
  return { limited, until };
}

/** Open pull requests per discovery page. Discovery returns every row of the
 * page, so a shorter page is the last (`openPullHeads` relies on it). */
const GITHUB_DISCOVERY_PAGE_SIZE = 30;
/** Pages of a branch's activity read before its record counts as too long. */
const GITHUB_BRANCH_MOVE_PAGES = 5;

/** Workflow runs per discovery page, paged alongside the pull requests. */
const GITHUB_RUNS_PAGE_SIZE = 30;
/** Pages of open pull requests `openPullHeads` reads before calling the list
 * incomplete. */
const GITHUB_OPEN_HEAD_PAGES = 3;
const DAY_MS = 86_400_000;

/** How long discovery keeps a repository's default branch. */
const DEFAULT_BRANCH_MS = 60 * 60_000;

/** The lower bound of the workflow runs discovery reads: seven days back,
 * rounded down to the day, so the window spans seven to eight days. A bound
 * that moved with every read made each URL new, so GitHub could never answer
 * it with a free 304. */
function runsSince(now: number): string {
  return new Date(Math.floor((now - 7 * DAY_MS) / DAY_MS) * DAY_MS).toISOString().slice(0, 10);
}

type Json = Record<string, unknown> | null | undefined;
const field = (value: unknown): Json =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;

/** The `rel="next"` target of a Link header, only on the API host. */
function nextPage(link: string | null | undefined): string | undefined {
  const match = /<(https:\/\/api\.github\.com\/[^>]+)>;\s*rel="next"/u.exec(link ?? '');
  return match?.[1];
}

/** One activity entry, or nothing when it does not have the expected shape. */
function branchMove(value: unknown): BranchMove | undefined {
  const row = field(value);
  const actor = row?.actor === null ? null : field(row?.actor);
  if (
    typeof row?.activity_type !== 'string' ||
    typeof row.before !== 'string' ||
    typeof row.after !== 'string'
  )
    return undefined;
  return {
    type: row.activity_type,
    actorId: typeof actor?.id === 'number' && Number.isSafeInteger(actor.id) ? actor.id : null,
    before: row.before,
    after: row.after,
  };
}

/**
 * The fields discovery reads of each page. A validator keeps its answer for
 * reuse on 304, and whole pages of pull requests and runs run to hundreds of
 * kilobytes; a malformed page becomes a shape the callers reject as before.
 */
function discoveryProjection(path: string): (body: unknown) => unknown {
  if (path.startsWith('pulls?'))
    return (body) =>
      Array.isArray(body)
        ? body.map((value) => {
            const row = field(value);
            const head = field(row?.head);
            const headRepo = head?.repo === null ? null : field(head?.repo);
            const baseRepo = field(field(row?.base)?.repo);
            return {
              number: row?.number,
              title: row?.title,
              html_url: row?.html_url,
              user: row?.user === null ? null : { login: field(row?.user)?.login },
              head: head && {
                ref: head.ref,
                sha: head.sha,
                repo: headRepo && { id: headRepo.id, full_name: headRepo.full_name },
              },
              base: { repo: baseRepo && { id: baseRepo.id } },
            };
          })
        : null;
  if (path.startsWith('actions/runs?'))
    return (body) => {
      const runs = field(body)?.workflow_runs;
      if (!Array.isArray(runs)) return {};
      return {
        workflow_runs: runs.map((value) => {
          const run = field(value);
          return {
            id: run?.id,
            workflow_id: run?.workflow_id,
            head_sha: run?.head_sha,
            head_branch: run?.head_branch,
            event: run?.event,
            head_repository: { full_name: field(run?.head_repository)?.full_name },
            conclusion: run?.conclusion,
            html_url: run?.html_url,
          };
        }),
      };
    };
  if (path === '') return (body) => ({ default_branch: field(body)?.default_branch ?? null });
  // A page without a projection of its own is kept whole rather than emptied.
  return (body) => body;
}

/**
 * The GitHub App-backed {@link ForgeProvider}. It owns the per-checkout PR services
 * and identity resolvers, and the fleet-wide installation and release services.
 */
export function createGitHubForgeProvider(opts: GitHubForgeProviderOptions): ForgeProvider {
  const baseFetch: HttpFetch = opts.fetch ?? ((url, init) => fetch(url, init));
  // Every reader reports to the shared budget under its own category, so a limit
  // can be attributed to the polling path that spent the quota.
  const fetchFor = (category: GitHubCallerCategory): { fetch?: HttpFetch } =>
    opts.rateBudget
      ? { fetch: trackGitHubFetch(opts.rateBudget, category, baseFetch) }
      : opts.fetch !== undefined
        ? { fetch: opts.fetch }
        : {};
  const fetchOpt = fetchFor('other');
  const sessionStatusFetch = fetchFor('session-status');
  const repositoryStatusFetch = fetchFor('repository-status');
  const discoveryFetch = fetchFor('discovery').fetch ?? baseFetch;
  const prServices = new GitHubPollCache<string, ForgePrService>(200);
  // One validator store for every PR reader, so scoped services that are rebuilt
  // after an invalidation still revalidate with If-None-Match. A status read spans
  // about four URLs, so 4096 entries keep validators for roughly 1000 active
  // branches; beyond that the oldest validators fall back to full requests.
  const responseCache = createGitHubResponseCache(4096);
  // Discovery keeps its own validators: its pages must not evict the PR
  // readers' ones, and a credential that rotates leaves its entries behind
  // until they age out of this bound.
  const discoveryResponses = createGitHubResponseCache(512);
  /**
   * A discovery read that revalidates its last answer. QA monitoring and the
   * session sweep list the same pages every few minutes; GitHub answers an
   * unchanged page with 304, which does not count against the installation's
   * rate limit, where an unconditional read always does. `body` is absent
   * when the read failed; `response` then carries the status to judge it by.
   * Validators are per credential, as for the PR readers: what one token may
   * see is not evidence for another.
   */
  const discoveryRead = async (
    url: string,
    token: string,
    project: (body: unknown) => unknown,
  ): Promise<{ response: HttpResponse; body?: unknown }> => {
    const key = `${createHash('sha256').update(token).digest('base64url')}\0${url}`;
    const cached = discoveryResponses.get(key);
    const response = await discoveryFetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        ...(cached === undefined ? {} : { 'If-None-Match': cached.etag }),
      },
      signal: AbortSignal.timeout(10_000),
    });
    // A copy: callers must not be able to change the answer kept for the next 304.
    if (response.status === 304 && cached !== undefined)
      return { response, body: structuredClone(cached.body) };
    if (!response.ok) return { response };
    const body = project(await response.json());
    const etag = response.headers?.get('etag');
    if (etag !== undefined && etag !== null && etag !== '')
      discoveryResponses.set(key, { etag, body: structuredClone(body) });
    return { response, body };
  };
  // Share cooldowns between session worktrees of the SAME repository without
  // pausing unrelated projects that may use a different GitHub installation.
  const prFailureCooldowns = new GitHubPollCache<string, GitHubPollingCooldown>(
    512,
    (value) => value.inFlight !== undefined || value.tokenRead !== undefined,
  );
  const discoveryFailureCooldowns = new GitHubPollCache<string, number>();
  /**
   * The default branch discovery last read per repository. Discovery needs only
   * that field, and GitHub never confirms the repository resource with 304: its
   * answer carries fields such as `pushed_at` that move with every push, so each
   * QA monitoring pass spent a charged request on it. A renamed default branch is
   * seen up to {@link DEFAULT_BRANCH_MS} late; until then runs on the new name
   * are left out of discovery. A failed read is not kept.
   */
  const defaultBranches = new GitHubPollCache<string, { branch: string; until: number }>(512);
  const prFailureCooldownFor = (
    owner: string,
    repo: string,
    credential?: string,
  ): GitHubPollingCooldown => {
    const key = JSON.stringify([owner.toLowerCase(), repo.toLowerCase(), credential ?? null]);
    let cooldown = prFailureCooldowns.get(key);
    if (cooldown === undefined) {
      cooldown = { until: 0 };
      prFailureCooldowns.set(key, cooldown);
    }
    return cooldown;
  };
  // Owner/repo comes from the `origin` remote and needs no token, so identities stay
  // available on deployments without GitHub App credentials.
  const identities = new GitHubPollCache<string, () => Promise<ForgeRepoRef | null>>(200);
  const installation = createGitHubInstallationService({
    asyncToken: opts.installationToken,
    ...fetchOpt,
  });
  const releases = createGitHubReleaseService({
    asyncToken: (owner, repo) => opts.projectTokenMint({ owner, repo }),
    ...fetchFor('release'),
  });

  const repositoryServices = new GitHubPollCache<string, ForgePrService>(200);
  const scopedRepositoryServices = new WeakMap<
    object,
    { tokenScope: string; services: GitHubPollCache<string, ForgePrService> }
  >();
  let nextObservationScope = 0;
  return {
    // Read only to decide a merge, never polled: no validators and no cooldown.
    async branchMoves(ref, branch) {
      const token = await opts.projectTokenMint(ref);
      if (!token) return null;
      const moves: BranchMove[] = [];
      let url: string | undefined =
        `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&direction=desc&per_page=100`;
      for (let page = 0; page < GITHUB_BRANCH_MOVE_PAGES && url !== undefined; page += 1) {
        const response: HttpResponse = await (fetchOpt.fetch ?? baseFetch)(url, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) return null;
        const rows = await response.json();
        if (!Array.isArray(rows)) return null;
        for (const row of rows) {
          const move = branchMove(row);
          if (move === undefined) return null;
          moves.push(move);
          if (move.type === 'branch_creation') return moves;
        }
        url = nextPage(response.headers?.get('link'));
      }
      return null;
    },
    // The sweep's listing of open pull request branches: one request per page,
    // where a discovery page also reads the repository and its workflow runs.
    async openPullHeads(ref) {
      const key = `${ref.owner.toLowerCase()}/${ref.repo.toLowerCase()}`;
      const cooldown = prFailureCooldownFor(ref.owner, ref.repo);
      if (Date.now() < Math.max(cooldown.until, discoveryFailureCooldowns.get(key) ?? 0))
        return null;
      const mint = opts.discoveryPrTokenMint ?? opts.discoveryTokenMint ?? opts.projectTokenMint;
      const token = await mint(ref);
      if (!token) return null;
      const heads = new Set<string>();
      for (let page = 1; page <= GITHUB_OPEN_HEAD_PAGES; page += 1) {
        const { response, body: rows } = await discoveryRead(
          `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pulls?state=open&per_page=${GITHUB_DISCOVERY_PAGE_SIZE}&page=${page}`,
          token,
          discoveryProjection('pulls?'),
        );
        if (rows === undefined) {
          // A limit pauses discovery and PR reads of the repository alike, as
          // a discovery page hitting it does; the listing must not keep asking.
          const { limited, until } = discoveryLimit(response);
          if (limited) {
            discoveryFailureCooldowns.set(key, until);
            cooldown.until = Math.max(cooldown.until, until);
          }
          return null;
        }
        if (!Array.isArray(rows)) return null;
        type Row = {
          head?: { ref?: string; repo?: { id?: number } | null };
          base?: { repo?: { id?: number } | null };
        };
        for (const row of rows as Row[]) {
          // By repository id, which a rename or transfer leaves alone: its
          // names would mark every pull request of a renamed one a fork.
          const own = row.head?.repo?.id !== undefined && row.head.repo.id === row.base?.repo?.id;
          if (own && typeof row.head?.ref === 'string') heads.add(row.head.ref);
        }
        if (rows.length < GITHUB_DISCOVERY_PAGE_SIZE) return heads;
      }
      return null;
    },
    async discover(ref, page) {
      const cooldown = prFailureCooldownFor(ref.owner, ref.repo);
      const key = `${ref.owner.toLowerCase()}/${ref.repo.toLowerCase()}`;
      if (Date.now() < Math.max(cooldown.until, discoveryFailureCooldowns.get(key) ?? 0))
        throw new ForgeObservationError(
          (discoveryFailureCooldowns.get(key) ?? 0) > Date.now() ? 'rate-limit' : 'unavailable',
          'discovery-backoff',
          new Date(Math.max(cooldown.until, discoveryFailureCooldowns.get(key) ?? 0)).toISOString(),
        );
      const read = async (path: string) => {
        const mint = path.startsWith('actions/')
          ? (opts.discoveryTokenMint ?? opts.projectTokenMint)
          : (opts.discoveryPrTokenMint ?? opts.discoveryTokenMint ?? opts.projectTokenMint);
        const token = await mint(ref);
        if (!token)
          throw new ForgeObservationError('credentials', path.split('?')[0] || 'repository');
        if (Date.now() < (discoveryFailureCooldowns.get(key) ?? 0))
          throw new ForgeObservationError('rate-limit', 'discovery-backoff');
        const { response, body } = await discoveryRead(
          `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/${path}`,
          token,
          discoveryProjection(path),
        );
        if (body === undefined) {
          const { limited: rateLimited, until } = discoveryLimit(response);
          if (rateLimited) discoveryFailureCooldowns.set(key, until);
          // Discovery uses a different token and additional endpoints (Actions).
          // An endpoint/permission failure must not erase readable PR status;
          // only rate limiting justifies pausing both readers together.
          if (rateLimited) cooldown.until = Math.max(cooldown.until, until);
          throw new ForgeObservationError(
            rateLimited
              ? 'rate-limit'
              : response.status === 403
                ? 'forbidden'
                : response.status === 401
                  ? 'credentials'
                  : 'unavailable',
            path.split('?')[0] || 'repository',
            rateLimited ? new Date(until).toISOString() : undefined,
          );
        }
        return body;
      };
      const errors: NonNullable<import('./forge-provider.js').ForgeDiscoveryPage['errors']> = [];
      const known = defaultBranches.get(key);
      const repository =
        known !== undefined && Date.now() < known.until
          ? { default_branch: known.branch }
          : ((await read('').then(
              (body) => {
                const branch = (body as { default_branch?: unknown }).default_branch;
                if (typeof branch === 'string' && branch !== '')
                  defaultBranches.set(key, { branch, until: Date.now() + DEFAULT_BRANCH_MS });
                return body;
              },
              (error: unknown) => {
                errors.push(observationFailure(error, 'repository'));
                return { default_branch: null };
              },
            )) as { default_branch: string | null });
      const pulls = (await read(
        `pulls?state=open&per_page=${GITHUB_DISCOVERY_PAGE_SIZE}&page=${page}`,
      ).catch((error) => {
        errors.push(observationFailure(error, 'pulls'));
        return [];
      })) as {
        number: number;
        title?: string;
        html_url?: string;
        user?: { login?: string } | null;
        head: { ref: string; sha: string; repo?: { full_name?: string } };
      }[];
      const body = (await read(
        `actions/runs?created=${encodeURIComponent('>=' + runsSince(Date.now()))}&per_page=${GITHUB_RUNS_PAGE_SIZE}&page=${page}`,
      ).catch((error) => {
        errors.push(observationFailure(error, 'actions/runs'));
        return { workflow_runs: [] };
      })) as {
        workflow_runs: {
          id: number;
          workflow_id: number;
          head_sha: string;
          head_branch: string;
          event: string;
          head_repository?: { full_name?: string };
          conclusion: string | null;
          html_url: string;
        }[];
      };
      if (!Array.isArray(pulls) || !Array.isArray(body.workflow_runs))
        throw new Error('Invalid GitHub discovery response');
      return {
        errors,
        pulls: pulls.map((p) => ({
          number: p.number,
          branch: p.head.ref,
          sha: p.head.sha,
          fork: p.head.repo?.full_name?.toLowerCase() !== `${ref.owner}/${ref.repo}`.toLowerCase(),
          ...(typeof p.title === 'string' ? { title: p.title } : {}),
          ...(typeof p.user?.login === 'string' ? { author: p.user.login } : {}),
          ...(typeof p.html_url === 'string' ? { url: p.html_url } : {}),
        })),
        runs: body.workflow_runs
          .filter(
            (r) =>
              r.head_branch === repository.default_branch &&
              ['push', 'schedule', 'workflow_dispatch'].includes(r.event) &&
              r.head_repository?.full_name?.toLowerCase() ===
                `${ref.owner}/${ref.repo}`.toLowerCase(),
          )
          .map((r) => ({
            id: String(r.id),
            workflow: String(r.workflow_id),
            sha: r.head_sha,
            branch: r.head_branch,
            conclusion: r.conclusion,
            url: r.html_url,
          })),
        nextPage:
          pulls.length === GITHUB_DISCOVERY_PAGE_SIZE ||
          body.workflow_runs.length === GITHUB_RUNS_PAGE_SIZE
            ? page + 1
            : null,
        workflowsSupported: true,
      };
    },
    repositoryPrService(ref, observationScope) {
      let services = repositoryServices;
      let tokenScope = 'repository-status';
      if (observationScope) {
        let scoped = scopedRepositoryServices.get(observationScope);
        if (!scoped) {
          scoped = {
            tokenScope: `repository-status:${++nextObservationScope}`,
            services: new GitHubPollCache<string, ForgePrService>(200),
          };
          scopedRepositoryServices.set(observationScope, scoped);
        }
        services = scoped.services;
        tokenScope = scoped.tokenScope;
      }
      const key = JSON.stringify([ref.owner, ref.repo]);
      let service = services.get(key);
      if (!service) {
        service = createGitHubPrService({
          repoDir: '',
          // Repository reads are cached by the shared, mutation-invalidated status layer.
          ttlMs: 0,
          reportObservationErrors: true,
          tokenScope,
          identity: () => Promise.resolve(ref),
          asyncToken: (owner, repo) =>
            (opts.repositoryStatusTokenMint ?? opts.projectTokenMint)({ owner, repo }),
          mergeToken: (owner, repo) => opts.projectTokenMint({ owner, repo }),
          failureCooldownFor: prFailureCooldownFor,
          responseCache,
          ...repositoryStatusFetch,
        });
        services.set(key, service);
      }
      return service;
    },
    ...(opts.rateBudget
      ? {
          deferBackgroundReads: (ref: ForgeRepoRef) => opts.rateBudget!.deferBackground(ref.owner),
          rateDiagnostics: () => opts.rateBudget!.snapshot(),
        }
      : {}),
    id: 'github',
    capabilities: {
      repositoryListing: true,
      issues: true,
      pullRequests: true,
      pullRequestMerge: true,
      checks: true,
      releases: true,
    },
    parseRemote: parseGitHubRemote,
    cloneUrl: (ref) => `https://github.com/${ref.owner}/${ref.repo}`,
    identityFor: (repoDir) => {
      let identity = identities.get(repoDir);
      if (identity === undefined) {
        identity = createGitHubIdentityResolver(repoDir, opts.git);
        identities.set(repoDir, identity);
      }
      return identity;
    },
    mintProjectToken: (ref) => opts.projectTokenMint(ref),
    prServiceFor: (repoDir) => {
      let svc = prServices.get(repoDir);
      if (svc === undefined) {
        svc = createGitHubPrService({
          repoDir,
          tokenScope: 'project',
          asyncToken: (owner, repo) => opts.projectTokenMint({ owner, repo }),
          ...(opts.prStatusTtlMs !== undefined ? { ttlMs: opts.prStatusTtlMs } : {}),
          failureCooldownFor: prFailureCooldownFor,
          responseCache,
          ...(opts.git !== undefined ? { git: opts.git } : {}),
          ...sessionStatusFetch,
        });
        prServices.set(repoDir, svc);
      }
      return svc;
    },
    // One-shot tokens are not the shared reader quota; keep them out of the budget.
    openPullRequest: (target, token, pr) =>
      openPullRequest(target, token, pr, opts.fetch !== undefined ? { fetch: opts.fetch } : {}),
    listIssues: (project: ProjectRecord) =>
      listProjectGitHubIssues(project, opts.issuesTokenMint, fetchOpt.fetch),
    repositoryOperations: (project) =>
      createGitHubRepositoryOperations({
        project,
        token: () => opts.projectTokenMint({ owner: project.owner, repo: project.repo }),
        metadataToken: () =>
          (opts.repositoryStatusTokenMint ?? opts.projectTokenMint)({
            owner: project.owner,
            repo: project.repo,
          }),
        ...fetchOpt,
      }),
    listRepositories: () => installation.listInstallationRepos(),
    latestRelease: (ref) => releases.latestRelease(ref.owner, ref.repo),
    refreshLatestRelease: (ref) => releases.refreshLatestRelease(ref.owner, ref.repo),
  };
}
