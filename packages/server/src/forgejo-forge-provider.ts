import { createHash } from 'node:crypto';
import { ForgeObservationError } from './forge-observation-error.js';
import { createForgejoStatusReads } from './forgejo-status-cache.js';
import { ForgeMergePermissionError } from './forge-provider.js';
import type { ProjectRecord } from '@verity/store';
import type {
  ForgeProvider,
  ForgePrService,
  ForgeRepoRef,
  PullRequestStatus,
} from './forge-provider.js';
import { ForgejoRequestError, ForgejoTransport } from './forgejo-transport.js';
import { createForgejoRepositoryOperations } from './forgejo-repository-operations.js';

interface ForgejoPull {
  number: number;
  title: string;
  html_url: string;
  state: string;
  merged: boolean;
  mergeable?: boolean;
  updated_at?: string;
  merged_at?: string | null;
  closed_at?: string | null;
  user?: { login?: string } | null;
  head: { ref: string; sha: string; repo?: { full_name?: string } };
  base: { ref: string; sha: string };
  merge_commit_sha?: string;
}
interface ForgejoStatus {
  status: string;
  context: string;
}

/** One provider instance per configured connection; no credentials or PR caches survive rotation. */
export function createForgejoForgeProvider(options: {
  transport: ForgejoTransport;
  token: () => Promise<string | undefined>;
  identityFor: (repoDir: string) => () => Promise<ForgeRepoRef | null>;
}): ForgeProvider {
  const { transport } = options;
  const coordinate = (ref: ForgeRepoRef) =>
    `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
  const parseRemote = (remote: string): ForgeRepoRef | null => {
    try {
      const url = new URL(remote);
      const base = new URL(transport.baseUrl);
      if (url.origin !== base.origin || url.username || url.password || url.search || url.hash)
        return null;
      const prefix = `${base.pathname.replace(/\/$/u, '')}/`;
      if (!url.pathname.startsWith(prefix)) return null;
      const parts = url.pathname
        .slice(prefix.length)
        .replace(/\.git$/u, '')
        .split('/');
      if (
        parts.length !== 2 ||
        parts.some((part) => !/^[a-zA-Z0-9_.-]+$/u.test(part) || part === '.' || part === '..')
      )
        return null;
      return { owner: parts[0]!.toLowerCase(), repo: parts[1]!.toLowerCase() };
    } catch {
      return null;
    }
  };
  const capabilities = {
    repositoryListing: true,
    issues: true,
    pullRequests: true,
    pullRequestMerge: true,
    checks: true,
    releases: false,
  };
  const pages = async <T>(path: string): Promise<T[]> => {
    const result: T[] = [];
    for (let page = 1; page <= 1000; page++) {
      const rows = await transport.json<T[]>(
        `${path}${path.includes('?') ? '&' : '?'}limit=50&page=${page}`,
      );
      if (!Array.isArray(rows)) throw new Error('Invalid Forgejo list response');
      if (!rows.length) return result;
      result.push(...rows);
    }
    throw new Error('Forgejo pagination limit exceeded');
  };
  const unavailable = (error: unknown) =>
    error instanceof ForgejoRequestError && [404, 501].includes(error.status);
  const status = async (ref: ForgeRepoRef, pull: ForgejoPull): Promise<PullRequestStatus> => {
    let incomplete = false;
    const checks = { completed: 0, total: 0, successful: 0, failed: 0, pending: 0 };
    const sha = pull.merged && pull.merge_commit_sha ? pull.merge_commit_sha : pull.head.sha;
    try {
      const statuses = await pages<ForgejoStatus>(
        `${coordinate(ref)}/statuses/${encodeURIComponent(sha)}`,
      );
      // Status history can contain multiple entries for one context. Forgejo
      // returns newest first, so only the first entry describes the current run.
      const contexts = new Set<string>();
      for (const check of statuses) {
        if (contexts.has(check.context)) continue;
        contexts.add(check.context);
        checks.total++;
        if (check.status === 'success') checks.successful++;
        else if (['failure', 'error', 'warning'].includes(check.status)) checks.failed++;
        else checks.pending++;
      }
      checks.completed = checks.successful + checks.failed;
    } catch (error) {
      if (unavailable(error)) capabilities.checks = false;
      else incomplete = true;
    }
    let running = false;
    try {
      for (let page = 1; page <= 1000; page++) {
        const result = await transport.json<{
          workflow_runs: { status: string; commit_sha: string }[];
        }>(
          `${coordinate(ref)}/actions/runs?head_sha=${encodeURIComponent(sha)}&limit=50&page=${page}`,
        );
        if (!Array.isArray(result.workflow_runs))
          throw new Error('Invalid Forgejo Actions response');
        if (!result.workflow_runs.length) break;
        for (const run of result.workflow_runs) {
          if (run.commit_sha !== sha) continue;
          // Commit statuses carry job counts. Actions only tells us whether work
          // is still running; counting both sources duplicates the same checks.
          running ||= ['running', 'waiting', 'queued'].includes(run.status);
        }
        if (page === 1000) throw new Error('Forgejo Actions pagination limit exceeded');
      }
    } catch (error) {
      // Unsupported Actions endpoints can coexist with commit statuses. Other
      // failures must never turn a partially observed pipeline green.
      if (!unavailable(error)) incomplete = true;
    }
    checks.completed = checks.successful + checks.failed;
    let viewerCanMerge: boolean | undefined;
    try {
      const branch = await transport.json<{ user_can_merge?: boolean }>(
        `${coordinate(ref)}/branches/${encodeURIComponent(pull.base.ref)}`,
      );
      viewerCanMerge = branch.user_can_merge;
    } catch {
      /* Permission discovery is best effort, never a denial by itself. */
    }
    const completedAt = pull.merged_at ?? pull.closed_at;
    return {
      ...(completedAt ? { completedAt } : {}),
      ...(typeof viewerCanMerge === 'boolean' ? { viewerCanMerge } : {}),
      number: pull.number,
      title: pull.title,
      url: pull.html_url,
      phase: pull.merged ? 'merged' : pull.state === 'closed' ? 'closed' : 'open',
      ...(pull.updated_at ? { updatedAt: pull.updated_at } : {}),
      headSha: pull.head.sha,
      ...(pull.merge_commit_sha ? { mergeCommitSha: pull.merge_commit_sha } : {}),
      baseRef: pull.base.ref,
      baseSha: pull.base.sha,
      ...(incomplete ? { observationFailed: true } : {}),
      pipeline: incomplete
        ? 'unknown'
        : checks.failed
          ? 'failure'
          : running
            ? 'running'
            : checks.pending
              ? 'pending'
              : checks.total
                ? 'success'
                : 'unknown',
      checks: incomplete
        ? { completed: 0, total: 0, successful: 0, failed: 0, pending: 0 }
        : checks,
      mergeable:
        !incomplete && pull.state === 'open' && !pull.merged && pull.mergeable === true
          ? true
          : null,
      mergeState:
        !incomplete && pull.state === 'open' && !pull.merged && pull.mergeable === true
          ? 'clean'
          : 'unknown',
    };
  };
  const snapshots = createForgejoStatusReads();
  const service = (
    repoDir: string,
    boundRef?: ForgeRepoRef,
    observationScope?: object,
  ): ForgePrService => {
    const lookup = async (branch: string, number?: number) => {
      try {
        const ref = boundRef ?? (await options.identityFor(repoDir)());
        if (!ref) return null;
        const token = await options.token();
        if (!token) throw new ForgeObservationError('credentials', 'pulls');
        const credential = createHash('sha256').update(token).digest('hex');
        const reads = snapshots.repository(observationScope, credential, coordinate(ref));
        const result = await reads.observe(
          async () => {
            const read = <T>(key: string, load: () => Promise<T>) =>
              reads.read(key, load, !boundRef || observationScope !== undefined);
            const pulls = await read('pulls', () =>
              pages<ForgejoPull>(`${coordinate(ref)}/pulls?state=all`),
            );
            const pull = pulls
              .filter(
                (row) =>
                  (number === undefined || row.number === number) &&
                  row.head.ref === branch &&
                  row.head.repo?.full_name?.toLowerCase() ===
                    `${ref.owner}/${ref.repo}`.toLowerCase(),
              )
              .sort(
                (a, b) =>
                  Number(a.state !== 'open') - Number(b.state !== 'open') ||
                  (b.updated_at ?? '').localeCompare(a.updated_at ?? ''),
              )[0];
            return pull
              ? await read(`status:${pull.number}:${pull.head.sha}:${pull.updated_at ?? ''}`, () =>
                  status(ref, pull),
                )
              : null;
          },
          (value) => value?.observationFailed === true,
          unavailable,
        );
        // Transport credentials are resolved independently; rotation during a read
        // must not leave a response cached under the previous authority.
        if ((await options.token()) !== token) {
          snapshots.clear();
          throw new ForgeObservationError('credentials', 'credential-changed');
        }
        return result;
      } catch (error) {
        if (unavailable(error)) {
          capabilities.pullRequests = false;
          return null;
        }
        if (error instanceof ForgeObservationError) throw error;
        throw new ForgeObservationError(
          error instanceof ForgejoRequestError && error.status === 401
            ? 'credentials'
            : error instanceof ForgejoRequestError && error.status === 403
              ? 'forbidden'
              : error instanceof ForgejoRequestError && error.status === 429
                ? 'rate-limit'
                : 'unavailable',
          'pulls',
        );
      }
    };
    return {
      prForBranch: async (branch) => {
        const pull = await lookup(branch).catch(() => null);
        return pull?.phase === 'open' ? pull.number : null;
      },
      prStatusForBranch: lookup,
      prStatusForBranches: async (branches) => {
        const results = await Promise.all(
          branches.map((branch) => lookup(branch).catch(() => null)),
        );
        return (
          results
            .filter((row): row is PullRequestStatus => row?.phase === 'open')
            .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0] ??
          results.find((row) => row !== null) ??
          null
        );
      },
      mergePr: async (number, expectedHeadSha) => {
        try {
          const ref = boundRef ?? (await options.identityFor(repoDir)());
          if (!ref) return false;
          const pull = await transport.json<ForgejoPull>(`${coordinate(ref)}/pulls/${number}`);
          if (pull?.base?.ref) {
            const branch = await transport
              .json<{ user_can_merge?: boolean }>(
                `${coordinate(ref)}/branches/${encodeURIComponent(pull.base.ref)}`,
              )
              .catch(() => undefined);
            if (branch?.user_can_merge === false) throw new ForgeMergePermissionError();
          }
          const repository = await transport.json<Record<string, unknown>>(coordinate(ref));
          const methods: Record<string, string> = {
            merge: 'allow_merge_commits',
            squash: 'allow_squash_merge',
            rebase: 'allow_rebase',
            'rebase-merge': 'allow_rebase_explicit',
            'fast-forward-only': 'allow_fast_forward_only_merge',
          };
          const preferred =
            typeof repository.default_merge_style === 'string'
              ? repository.default_merge_style
              : 'merge';
          const method =
            methods[preferred] && repository[methods[preferred]] === true
              ? preferred
              : Object.keys(methods).find((name) => repository[methods[name]!] === true);
          if (!method) return false;
          // Forgejo verifies head_commit_id atomically with the merge.
          await transport.json(`${coordinate(ref)}/pulls/${number}/merge`, 'POST', {
            Do: method,
            ...(expectedHeadSha ? { head_commit_id: expectedHeadSha } : {}),
          });
          snapshots.clear();
          return true;
        } catch (error) {
          if (error instanceof ForgeMergePermissionError) throw error;
          if (error instanceof ForgejoRequestError && error.mergePermissionDenied)
            throw new ForgeMergePermissionError();
          if (unavailable(error)) capabilities.pullRequestMerge = false;
          return false;
        }
      },
    };
  };
  return {
    id: 'forgejo',
    capabilities,
    parseRemote,
    cloneUrl: (ref) =>
      `${transport.baseUrl}/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}.git`,
    identityFor: options.identityFor,
    mintProjectToken: options.token,
    prServiceFor: service,
    repositoryPrService: (ref, observationScope) => service('', ref, observationScope),
    async discover(ref, page) {
      const pulls = await transport.json<ForgejoPull[]>(
        `${coordinate(ref)}/pulls?state=open&limit=30&page=${page}`,
      );
      if (!Array.isArray(pulls)) throw new Error('Invalid Forgejo discovery response');
      return {
        pulls: pulls.map((p) => ({
          number: p.number,
          branch: p.head.ref,
          sha: p.head.sha,
          fork: p.head.repo?.full_name?.toLowerCase() !== `${ref.owner}/${ref.repo}`.toLowerCase(),
          ...(typeof p.title === 'string' ? { title: p.title } : {}),
          ...(typeof p.user?.login === 'string' ? { author: p.user.login } : {}),
          ...(typeof p.html_url === 'string' ? { url: p.html_url } : {}),
        })),
        runs: [],
        nextPage: pulls.length === 30 ? page + 1 : null,
        workflowsSupported: false,
      };
    },
    openPullRequest: async (ref, _token, pull) => {
      const row = await transport.json<ForgejoPull>(`${coordinate(ref)}/pulls`, 'POST', pull);
      snapshots.clear();
      return { number: row.number, url: row.html_url };
    },
    listRepositories: () => transport.repositories(),
    listIssues: async (project: ProjectRecord) => {
      try {
        const rows = await pages<{
          number: number;
          title: string;
          html_url: string;
          labels: { name: string }[];
          assignees?: { login: string }[];
        }>(`${coordinate(project)}/issues?state=open&type=issues`);
        return {
          connected: true,
          viewerLogin: null,
          issues: rows.map((row) => ({
            number: row.number,
            title: row.title,
            url: row.html_url,
            labels: row.labels.map((label) => label.name),
            assignees: (row.assignees ?? []).map((user) => user.login),
          })),
        };
      } catch (error) {
        if (unavailable(error)) capabilities.issues = false;
        return { connected: false, viewerLogin: null, issues: [] };
      }
    },
    repositoryOperations: (project) => createForgejoRepositoryOperations(transport, project),
    latestRelease: () => null,
    refreshLatestRelease: () => Promise.resolve(null),
  };
}
