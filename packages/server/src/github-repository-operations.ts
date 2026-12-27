import type { ProjectRecord } from '@verity/store';
import {
  ForgeOperationError,
  forgeContentsPath,
  readForgeFile,
  type ForgeContentsRow,
  type ForgeIssueView,
  type ForgePullRequestView,
  type ForgeRepositoryOperations,
} from './forge-provider.js';
import type { HttpFetch } from './github.js';

interface GitHubPullRow {
  number: number;
  node_id: string;
  title: string;
  html_url: string;
  state: string;
  merged_at?: string | null;
  draft?: boolean;
  body?: string | null;
  updated_at?: string;
  head: { ref: string; repo?: { full_name?: string } | null };
  base: { ref: string };
}

interface GitHubIssueRow {
  number: number;
  title: string;
  html_url: string;
  state: string;
  body?: string | null;
  labels?: (string | { name?: string })[];
  pull_request?: unknown;
}

function pullView(row: GitHubPullRow): ForgePullRequestView {
  return {
    number: row.number,
    title: row.title,
    url: row.html_url,
    state: row.merged_at ? 'merged' : row.state === 'closed' ? 'closed' : 'open',
    draft: row.draft === true,
    head: row.head.ref,
    ...(row.head.repo === undefined ? {} : { headRepository: row.head.repo?.full_name ?? null }),
    base: row.base.ref,
    body: row.body ?? '',
  };
}

export function createGitHubRepositoryOperations(options: {
  project: Pick<ProjectRecord, 'owner' | 'repo'>;
  /** Repository-scoped installation token; undefined when GitHub is not configured. */
  token: () => Promise<string | undefined>;
  metadataToken?: () => Promise<string | undefined>;
  fetch?: HttpFetch;
}): ForgeRepositoryOperations {
  const { project } = options;
  const doFetch: HttpFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const repoPath = `/repos/${encodeURIComponent(project.owner)}/${encodeURIComponent(project.repo)}`;
  const fullName = `${project.owner}/${project.repo}`.toLowerCase();

  const request = async <T>(
    action: string,
    path: string,
    init: { method?: string; body?: unknown } = {},
    mintToken = options.token,
  ): Promise<T> => {
    const token = await mintToken();
    if (!token) throw new ForgeOperationError(`${action}: GitHub is not connected`, 502);
    let response;
    try {
      response = await doFetch(`https://api.github.com${path}`, {
        method: init.method ?? 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'verity-server',
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        signal: AbortSignal.timeout(15_000),
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
    } catch {
      throw new ForgeOperationError(`${action}: GitHub is unavailable`, 502);
    }
    const body: unknown = await response.json().catch(() => null);
    if (response.ok) return body as T;
    const detail =
      body !== null &&
      typeof body === 'object' &&
      typeof (body as { message?: unknown }).message === 'string'
        ? `: ${(body as { message: string }).message}`
        : '';
    if (response.status === 404) throw new ForgeOperationError(`${action}: not found`, 404);
    if (response.status === 409) throw new ForgeOperationError(`${action}: conflict${detail}`, 409);
    if (response.status === 422 || response.status === 400)
      throw new ForgeOperationError(`${action}: GitHub rejected the request${detail}`, 422);
    throw new ForgeOperationError(`${action}: GitHub is unavailable`, 502);
  };
  const orNull = async <T>(work: Promise<T>): Promise<T | null> => {
    try {
      return await work;
    } catch (error) {
      if (error instanceof ForgeOperationError && error.status === 404) return null;
      throw error;
    }
  };

  return {
    readFile: (path, ref) =>
      readForgeFile(
        {
          contents: (current) =>
            orNull(
              request<ForgeContentsRow | ForgeContentsRow[]>(
                'file',
                `${repoPath}/contents/${forgeContentsPath(current)}?ref=${forgeContentsPath(ref)}`,
              ),
            ),
          requireRef: () => request('branch', `${repoPath}/branches/${forgeContentsPath(ref)}`),
        },
        path,
      ),
    defaultBranch: async () => {
      const repo = await request<{ default_branch?: string }>(
        'repository',
        repoPath,
        {},
        options.metadataToken,
      );
      if (!repo.default_branch)
        throw new ForgeOperationError('repository has no default branch', 409);
      return repo.default_branch;
    },
    branchHead: async (branch) => {
      const row = await request<{ commit?: { sha?: unknown } }>(
        'branch',
        `${repoPath}/branches/${forgeContentsPath(branch)}`,
      );
      const sha = row.commit?.sha;
      if (typeof sha !== 'string' || !/^[0-9a-f]{40}([0-9a-f]{24})?$/u.test(sha))
        throw new ForgeOperationError('branch: GitHub returned no commit', 502);
      return sha;
    },
    commitPublished: async (sha) => {
      if (!/^[0-9a-f]{40}$/u.test(sha)) return false;
      // Whether `head` contains `base`. An unknown commit is contained nowhere.
      const contains = async (base: string, head: string) => {
        const row = await orNull(
          request<{ status?: string }>(
            'compare commits',
            `${repoPath}/compare/${base}...${encodeURIComponent(head)}?per_page=1`,
          ),
        );
        return row?.status === 'ahead' || row?.status === 'identical';
      };
      const repo = await request<{ default_branch?: string }>(
        'repository',
        repoPath,
        {},
        options.metadataToken,
      );
      if (repo.default_branch && (await contains(sha, repo.default_branch))) return true;
      // A squash merge leaves the commits only in the pull request itself.
      let pulls: (GitHubPullRow & { head: { sha?: string } })[] | null;
      try {
        pulls = await orNull(
          request('pull requests of a commit', `${repoPath}/commits/${sha}/pulls?per_page=20`),
        );
      } catch (error) {
        // GitHub answers 422 for a commit that was never pushed.
        if (error instanceof ForgeOperationError && error.status === 422) return false;
        throw error;
      }
      for (const pull of pulls ?? []) {
        if (!pull.merged_at || !pull.head.sha) continue;
        if (pull.head.sha === sha || (await contains(sha, pull.head.sha))) return true;
      }
      return false;
    },
    createPullRequest: async (input) => {
      if (input.title.trim() === '')
        throw new ForgeOperationError('a pull request needs a title', 422);
      const row = await request<GitHubPullRow>('create pull request', `${repoPath}/pulls`, {
        method: 'POST',
        // Verity never opens drafts: they hold back reviews and ready-gated workflows.
        body: {
          title: input.title,
          body: input.body,
          head: input.head,
          base: input.base,
          draft: false,
        },
      });
      return pullView(row);
    },
    findPullRequest: async (selector) => {
      if ('number' in selector) {
        const row = await orNull(
          request<GitHubPullRow>('pull request', `${repoPath}/pulls/${selector.number}`),
        );
        return row ? pullView(row) : null;
      }
      const head = encodeURIComponent(`${project.owner}:${selector.head}`);
      const own = (row: GitHubPullRow) =>
        row.head.ref === selector.head && row.head.repo?.full_name?.toLowerCase() === fullName;
      // Closed history must not hide an older open PR when a branch is reused.
      // Only a complete open scan can justify creating another pull request.
      for (let page = 1; ; page++) {
        if (page > 100)
          throw new ForgeOperationError('too many open pull requests to search on GitHub', 502);
        const batch = await request<GitHubPullRow[]>(
          'pull request',
          `${repoPath}/pulls?state=open&head=${head}&sort=updated&direction=desc&per_page=50&page=${page}`,
        );
        if (!Array.isArray(batch))
          throw new ForgeOperationError('GitHub returned an unexpected pull request list', 502);
        const match = batch.find(own);
        if (match) return pullView(match);
        if (batch.length < 50) break;
      }
      const rows = await request<GitHubPullRow[]>(
        'pull request',
        `${repoPath}/pulls?state=all&head=${head}&sort=updated&direction=desc&per_page=50`,
      );
      const match = rows
        .filter(
          (row) =>
            row.head.ref === selector.head && row.head.repo?.full_name?.toLowerCase() === fullName,
        )
        .sort(
          (a, b) =>
            Number(a.state !== 'open') - Number(b.state !== 'open') ||
            (b.updated_at ?? '').localeCompare(a.updated_at ?? ''),
        )[0];
      return match ? pullView(match) : null;
    },
    markPullRequestReady: async (number) => {
      const row = await request<GitHubPullRow>('pull request', `${repoPath}/pulls/${number}`);
      if (row.draft !== true) return pullView(row);
      // REST has no endpoint for this; the GraphQL mutation is the documented way.
      const result = await request<{ errors?: { message?: string }[] }>(
        'mark pull request ready',
        '/graphql',
        {
          method: 'POST',
          body: {
            query:
              'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { number } } }',
            variables: { id: row.node_id },
          },
        },
      );
      if (result.errors?.length)
        throw new ForgeOperationError('mark pull request ready: GitHub rejected the request', 422);
      return { ...pullView(row), draft: false };
    },
    viewIssue: async (number) => {
      const row = await orNull(request<GitHubIssueRow>('issue', `${repoPath}/issues/${number}`));
      if (!row || row.pull_request !== undefined) return null;
      const view: ForgeIssueView = {
        number: row.number,
        title: row.title,
        url: row.html_url,
        state: row.state === 'closed' ? 'closed' : 'open',
        body: row.body ?? '',
        labels: (row.labels ?? [])
          .map((label) => (typeof label === 'string' ? label : (label.name ?? '')))
          .filter((name) => name !== ''),
      };
      return view;
    },
    commentOnIssue: async (number, body) => {
      const row = await request<{ html_url: string }>(
        'comment',
        `${repoPath}/issues/${number}/comments`,
        {
          method: 'POST',
          body: { body },
        },
      );
      return { url: row.html_url };
    },
  };
}
