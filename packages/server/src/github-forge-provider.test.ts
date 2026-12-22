import { createForgeStatusCache } from './forge-status-cache.js';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectRecord } from '@verity/store';
import type { GitOutput } from './branches.js';
import type { HttpFetch, HttpResponse } from './github.js';
import { createGitHubForgeProvider } from './github-forge-provider.js';

const project = { id: 'p', owner: 'acme', repo: 'app', kind: 'github' } as ProjectRecord;

function json(body: unknown): HttpResponse {
  return { ok: true, status: 200, json: async () => body };
}

/** Records the bearer token each GitHub request carried, keyed by API path. */
function recordingFetch(): HttpFetch & { tokens: Map<string, string | undefined> } {
  const tokens = new Map<string, string | undefined>();
  const fn: HttpFetch = async (url, init) => {
    const path = new URL(url).pathname;
    const auth = init?.headers?.authorization ?? init?.headers?.Authorization;
    tokens.set(path, auth?.replace(/^Bearer /, ''));
    if (path.endsWith('/issues')) return json([]);
    if (path === '/installation/repositories') {
      return json({ repositories: [{ name: 'App', owner: { login: 'Acme' } }] });
    }
    if (path.endsWith('/pulls') && init?.method === 'POST') {
      return json({ number: 7, html_url: 'https://github.com/acme/app/pull/7' });
    }
    return json([]);
  };
  return Object.assign(fn, { tokens });
}

function provider(fetch: HttpFetch, git?: GitOutput) {
  return createGitHubForgeProvider({
    projectTokenMint: vi.fn(async () => 'project-token'),
    issuesTokenMint: vi.fn(async () => 'issues-token'),
    installationToken: async () => 'installation-token',
    fetch,
    ...(git !== undefined ? { git } : {}),
  });
}

describe('GitHub forge provider', () => {
  // Each service gets the least-privilege token it was granted. Swapping them still
  // returns data in a permissive test, so the token each request carried is the guard.
  it('reads issues with the read-only mint and lists repositories with the installation token', async () => {
    const fetch = recordingFetch();
    const forge = provider(fetch);

    expect(await forge.listIssues(project)).toEqual({
      connected: true,
      viewerLogin: null,
      issues: [],
    });
    expect(await forge.listRepositories()).toEqual([{ owner: 'acme', repo: 'app' }]);

    expect(fetch.tokens.get('/repos/acme/app/issues')).toBe('issues-token');
    expect(fetch.tokens.get('/installation/repositories')).toBe('installation-token');
  });

  it('opens pull requests with the caller-supplied one-shot token', async () => {
    const fetch = recordingFetch();
    const forge = provider(fetch);

    await expect(
      forge.openPullRequest({ owner: 'acme', repo: 'app' }, 'one-shot', {
        head: 'verity/import',
        base: 'main',
        title: 'Import',
        body: '',
      }),
    ).resolves.toEqual({ number: 7, url: 'https://github.com/acme/app/pull/7' });
    expect(fetch.tokens.get('/repos/acme/app/pulls')).toBe('one-shot');
  });

  // A fresh service per poll would drop the TTL cache and the failure cooldown, so
  // every app poll would hit GitHub again.
  it('reuses one PR service and one identity resolver per checkout', async () => {
    const git = vi.fn<GitOutput>(async () => 'https://github.com/acme/app.git\n');
    const forge = provider(recordingFetch(), git);

    expect(forge.prServiceFor('/w/a')).toBe(forge.prServiceFor('/w/a'));
    expect(forge.prServiceFor('/w/a')).not.toBe(forge.prServiceFor('/w/b'));
    expect(forge.identityFor('/w/a')).toBe(forge.identityFor('/w/a'));
    await expect(forge.identityFor('/w/a')()).resolves.toEqual({ owner: 'acme', repo: 'app' });
    await forge.identityFor('/w/a')();
    expect(git).toHaveBeenCalledTimes(1);
  });

  it('builds clone URLs it can parse back', () => {
    const forge = provider(recordingFetch());
    const ref = { owner: 'acme', repo: 'app' };
    expect(forge.parseRemote(forge.cloneUrl(ref))).toEqual(ref);
    expect(forge.parseRemote('https://codeberg.org/acme/app.git')).toBeNull();
  });
});

describe('repository supervision discovery', () => {
  it('uses the read-only mint, identifies forks and excludes non-default workflow branches', async () => {
    const fetch = vi.fn<HttpFetch>(async (url) => {
      if (url.includes('/pulls?'))
        return json([
          { number: 42, head: { ref: 'renovate/x', sha: 'abc', repo: { full_name: 'acme/app' } } },
          { number: 43, head: { ref: 'fork', sha: 'def', repo: { full_name: 'other/app' } } },
        ]);
      if (url.includes('/actions/runs?'))
        return json({
          workflow_runs: [
            {
              id: 1,
              workflow_id: 2,
              head_sha: 'abc',
              head_branch: 'main',
              event: 'push',
              head_repository: { full_name: 'acme/app' },
              conclusion: 'failure',
              html_url: 'https://github.com/acme/app/actions/runs/1',
            },
            {
              id: 3,
              workflow_id: 2,
              head_sha: 'def',
              head_branch: 'main',
              event: 'pull_request',
              head_repository: { full_name: 'fork/app' },
              conclusion: 'failure',
              html_url: 'https://github.com/acme/app/actions/runs/3',
            },
          ],
        });
      return json({ default_branch: 'main' });
    });
    const forge = createGitHubForgeProvider({
      projectTokenMint: () => Promise.resolve('write'),
      discoveryTokenMint: () => Promise.resolve('read'),
      issuesTokenMint: () => Promise.resolve('issues'),
      installationToken: () => Promise.resolve('installation'),
      fetch,
    });
    const page = await forge.discover!(project, 1);
    expect(page.pulls.map((p) => p.fork)).toEqual([false, true]);
    expect(page.runs.map((r) => r.id)).toEqual(['1']);
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [url, init] of fetch.mock.calls) {
      expect(init?.headers?.Authorization).toBe('Bearer read');
      expect(url).not.toContain('/logs');
    }
  });
  it('backs off repository discovery after rate limiting', async () => {
    const fetch = vi.fn<HttpFetch>(() =>
      Promise.resolve({
        ok: false,
        status: 429,
        headers: { get: (name) => (name === 'retry-after' ? '120' : null) },
        json: () => Promise.resolve({}),
      }),
    );
    const forge = provider(fetch);
    expect((await forge.discover!(project, 1)).errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ category: 'rate-limit' })]),
    );
    await expect(forge.discover!(project, 1)).rejects.toThrow('discovery-backoff');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { status: 429, headers: {} },
    { status: 403, headers: { 'x-ratelimit-remaining': '0' } },
    { status: 403, headers: { 'retry-after': '120' } },
  ])('shares actual rate limiting with PR readers (%j)', async ({ status, headers }) => {
    const fetch = vi.fn<HttpFetch>(async () => ({
      ok: false,
      status,
      headers: { get: (name) => (headers as Record<string, string>)[name] ?? null },
      json: async () => ({}),
    }));
    const forge = provider(fetch);
    expect((await forge.discover!(project, 1)).errors?.length).toBeGreaterThan(0);
    await expect(
      forge.repositoryPrService!(project).prStatusForBranch('feature'),
    ).rejects.toMatchObject({ category: 'unavailable' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([403, 404, 500])(
    'keeps PR status readable when workflow discovery fails with %s',
    async (status) => {
      const fetch = vi.fn<HttpFetch>(async (url) => {
        if (url.includes('/actions/runs?')) return { ok: false, status, json: async () => ({}) };
        if (url.includes('/pulls?'))
          return json([
            {
              number: 7,
              state: 'open',
              title: 'Feature',
              head: { sha: 'abc', ref: 'feature', repo: { full_name: 'acme/app' } },
            },
          ]);
        if (url.endsWith('/pulls/7')) return json({ mergeable: true, mergeable_state: 'clean' });
        if (url.includes('/check-runs?'))
          return json({ check_runs: [{ status: 'completed', conclusion: 'success' }] });
        if (url.includes('/status?')) return { ok: false, status: 403, json: async () => ({}) };
        return json({ default_branch: 'main' });
      });
      const forge = provider(fetch, async () => 'https://github.com/acme/app.git\n');
      const services = [
        forge.repositoryPrService!(project),
        forge.prServiceFor('/sessions/one'),
        forge.prServiceFor('/sessions/two'),
      ];
      for (const service of services)
        expect((await service.prStatusForBranch('feature'))?.pipeline).toBe('success');

      const observed = await forge.discover!(project, 1);
      expect(observed.pulls).toHaveLength(1);
      expect(observed.runs).toHaveLength(0);
      expect(observed.errors).toEqual([
        expect.objectContaining({
          category: status === 403 ? 'forbidden' : 'unavailable',
          step: 'actions/runs',
        }),
      ]);
      expect((await forge.discover!(project, 1)).pulls).toHaveLength(1);

      // A failing Actions endpoint must not erase readable checks and mergeability
      // in the PR bar, even when discovery keeps retrying in the background.
      for (const service of services)
        expect(await service.prStatusForBranch('feature')).toMatchObject({
          pipeline: 'success',
          mergeable: true,
        });
      expect(await forge.prServiceFor('/sessions/new').prStatusForBranch('feature')).toMatchObject({
        pipeline: 'success',
        mergeable: true,
      });
    },
  );
});

it('uses the project write token for merges and the read token for status', async () => {
  const fetch = vi.fn<HttpFetch>(async (_url, init) => {
    if (init?.method === 'PUT') {
      expect(init.headers?.Authorization).toBe('Bearer writer');
      return json({ merged: true });
    }
    expect(init?.headers?.Authorization).toBe('Bearer reader');
    return json([]);
  });
  const forge = createGitHubForgeProvider({
    projectTokenMint: async () => 'writer',
    repositoryStatusTokenMint: async () => 'reader',
    discoveryTokenMint: async () => undefined,
    issuesTokenMint: async () => undefined,
    installationToken: async () => undefined,
    fetch,
  });
  const service = forge.repositoryPrService!(project);
  expect(await service.prStatusForBranch('feature')).toBeNull();
  expect(await service.mergePr(7, 'a'.repeat(40))).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('refetches repository status after the shared cache is invalidated', async () => {
  const fetch = vi.fn<HttpFetch>(async () => json([]));
  const forge = provider(fetch);
  const service = forge.repositoryPrService!(project);
  const cache = createForgeStatusCache();
  const identity = { authority: 'test', owner: 'acme', repo: 'app' };
  const read = () => cache.read(identity, 'feature', () => service.prStatusForBranch('feature'));
  await read();
  const first = fetch.mock.calls.length;
  expect(first).toBeGreaterThan(0);
  await read();
  expect(fetch).toHaveBeenCalledTimes(first);
  cache.invalidate(identity);
  await read();
  expect(fetch.mock.calls.length).toBeGreaterThan(first);
});

it('preserves PR discovery when the installation cannot mint Actions credentials', async () => {
  const fetch = vi.fn<HttpFetch>(async (url, init) => {
    expect(init?.headers?.Authorization).toBe('Bearer read-prs');
    return url.includes('/pulls?')
      ? json([{ number: 1, head: { ref: 'feature', sha: 'abc', repo: { full_name: 'acme/app' } } }])
      : json({ default_branch: 'main' });
  });
  const forge = createGitHubForgeProvider({
    projectTokenMint: async () => undefined,
    discoveryTokenMint: async () => undefined,
    discoveryPrTokenMint: async () => 'read-prs',
    issuesTokenMint: async () => undefined,
    installationToken: async () => undefined,
    fetch,
  });
  const page = await forge.discover!(project, 1);
  expect(page.pulls).toHaveLength(1);
  expect(page.errors).toEqual([
    expect.objectContaining({ category: 'credentials', step: 'actions/runs' }),
  ]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

// The sweep lists open pull requests to skip branches without one. A listing
// that read more than the pull request list would cost more than the reads it
// spares, and one that missed a pull request would hide it from the sweep.
describe('open pull request heads', () => {
  // The head repository's id against the base's: a renamed repository keeps
  // its id but answers with its new name.
  const row = (branch: string, headRepo = 1) => ({
    head: { ref: branch, repo: { id: headRepo, full_name: 'acme/renamed' } },
    base: { repo: { id: 1, full_name: 'acme/renamed' } },
  });
  const listing = (pages: (n: number) => unknown, ok = true) => {
    const urls: string[] = [];
    const fetch: HttpFetch = async (url) => {
      urls.push(url);
      const page = Number(new URL(url).searchParams.get('page'));
      return ok ? json(pages(page)) : { ok: false, status: 502, json: async () => ({}) };
    };
    return { forge: provider(fetch), urls };
  };

  it('reads only the pull request list and leaves out forks', async () => {
    const { forge, urls } = listing(() => [row('feat/a'), row('feat/fork', 2)]);
    expect(await forge.openPullHeads!(project)).toEqual(new Set(['feat/a']));
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0]!).pathname).toBe('/repos/acme/app/pulls');
  });

  it('calls a list longer than the pages read, or an unreadable one, unknown', async () => {
    const full = Array.from({ length: 30 }, (_, index) => row(`feat/${index}`));
    const long = listing(() => full);
    expect(await long.forge.openPullHeads!(project)).toBeNull();
    expect(long.urls).toHaveLength(3);
    expect(await listing(() => [], false).forge.openPullHeads!(project)).toBeNull();
    const short = listing((n) => (n === 1 ? full : [row('feat/last')]));
    expect((await short.forge.openPullHeads!(project))?.size).toBe(31);
    expect(short.urls).toHaveLength(2);
    expect(await listing(() => ({ message: 'nope' })).forge.openPullHeads!(project)).toBeNull();
  });

  // A rate-limited listing pauses the repository's readers instead of asking
  // again on every expiry, which would spend the quota the limit protects.
  it('backs off after a rate limit', async () => {
    const urls: string[] = [];
    const fetch: HttpFetch = async (url) => {
      urls.push(url);
      return {
        ok: false,
        status: 429,
        headers: { get: (name: string) => (name === 'retry-after' ? '120' : null) },
        json: async () => ({}),
      };
    };
    const forge = provider(fetch);
    expect(await forge.openPullHeads!(project)).toBeNull();
    expect(await forge.openPullHeads!(project)).toBeNull();
    expect(urls).toHaveLength(1);
  });
});

// QA monitoring and the session sweep list the same pages every few minutes.
// GitHub answers an unchanged page with 304, which does not count against the
// installation's rate limit; an unconditional read, or a URL that is new every
// time, always does, and discovery was the quota's largest unconditional user.
describe('discovery revalidation', () => {
  const runs = {
    workflow_runs: [
      {
        id: 1,
        workflow_id: 2,
        head_sha: 'abc',
        head_branch: 'main',
        event: 'push',
        head_repository: { full_name: 'acme/app' },
        conclusion: 'success',
        html_url: 'https://github.com/acme/app/actions/runs/1',
      },
    ],
  };
  const pulls = [
    {
      number: 7,
      head: { ref: 'feat/a', sha: 'abc', repo: { id: 1, full_name: 'acme/app' } },
      base: { repo: { id: 1, full_name: 'acme/app' } },
    },
  ];
  /** A GitHub that tags every answer with its URL and honours If-None-Match. */
  const revalidating = () => {
    const calls: { url: string; validator: string | undefined; status: number }[] = [];
    const fetch: HttpFetch = async (url, init) => {
      const validator = init?.headers?.['If-None-Match'];
      const etag = `"${url}"`;
      const status = validator === etag ? 304 : 200;
      calls.push({ url, validator, status });
      const body = url.includes('/actions/runs?')
        ? runs
        : url.includes('/pulls?')
          ? pulls
          : { default_branch: 'main' };
      return {
        ok: status === 200,
        status,
        headers: { get: (name: string) => (name.toLowerCase() === 'etag' ? etag : null) },
        json: async () => (status === 200 ? structuredClone(body) : {}),
      };
    };
    return { forge: provider(fetch), calls };
  };

  it('revalidates every discovery page and reuses the answer GitHub confirms', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-01T00:05:00Z'));
      const { forge, calls } = revalidating();
      const first = await forge.discover!(project, 1);
      expect(calls.map((call) => call.status)).toEqual([200, 200, 200]);
      // Later the same day: the runs window must name the same URL again.
      vi.setSystemTime(new Date('2026-12-01T23:55:00Z'));
      const second = await forge.discover!(project, 1);
      expect(calls.slice(3).map((call) => call.status)).toEqual([304, 304, 304]);
      expect(calls.slice(3).map((call) => call.url)).toEqual(calls.slice(0, 3).map((c) => c.url));
      expect(second).toEqual(first);
      expect(second.runs.map((run) => run.id)).toEqual(['1']);
    } finally {
      vi.useRealTimers();
    }
  });

  // GitHub never answers the repository resource with 304: `pushed_at` moves
  // with every push. Read on each pass, it was a charged request every time
  // QA monitoring listed a repository, for the one field discovery uses.
  it('reads the default branch once an hour and does not keep a failed read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-01T00:05:00Z'));
      let failRepository = true;
      const calls: string[] = [];
      const fetch: HttpFetch = async (url) => {
        const path = new URL(url).pathname;
        calls.push(path);
        if (url.includes('/actions/runs?')) return json(runs);
        if (url.includes('/pulls?')) return json(pulls);
        if (failRepository) return { ok: false, status: 502, json: async () => ({}) };
        return json({ default_branch: 'main' });
      };
      const forge = provider(fetch);
      const repositoryReads = () => calls.filter((path) => path === '/repos/acme/app/').length;
      expect((await forge.discover!(project, 1)).runs).toEqual([]);
      failRepository = false;
      expect((await forge.discover!(project, 1)).runs.map((run) => run.id)).toEqual(['1']);
      expect(repositoryReads()).toBe(2);
      vi.setSystemTime(new Date('2026-12-01T01:04:00Z'));
      const cached = await forge.discover!(project, 1);
      expect(cached.runs.map((run) => run.id)).toEqual(['1']);
      expect(cached.errors).toEqual([]);
      expect(repositoryReads()).toBe(2);
      vi.setSystemTime(new Date('2026-12-01T01:06:00Z'));
      await forge.discover!(project, 1);
      expect(repositoryReads()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('revalidates the open pull request listing', async () => {
    const { forge, calls } = revalidating();
    expect(await forge.openPullHeads!(project)).toEqual(new Set(['feat/a']));
    expect(await forge.openPullHeads!(project)).toEqual(new Set(['feat/a']));
    expect(calls.map((call) => call.status)).toEqual([200, 304]);
  });
});

// A merge without review rests on who moved the branch; a record read only in
// part must not pass for the whole.
describe('branch moves', () => {
  const move = (type: string, id: number, before: string, after: string) => ({
    activity_type: type,
    actor: { login: 'renovate[bot]', id },
    before,
    after,
    ref: 'refs/heads/renovate/x',
  });
  const reading = (pages: unknown[][], ok = true) => {
    const urls: string[] = [];
    const fetch: HttpFetch = async (url) => {
      urls.push(url);
      const index = urls.length - 1;
      const next =
        index + 1 < pages.length
          ? `<https://api.github.com/repositories/1/activity?after=c${index}>; rel="next"`
          : null;
      return ok
        ? {
            ...json(pages[index] ?? []),
            headers: { get: (name: string) => (name === 'link' ? next : null) },
          }
        : { ok: false, status: 404, json: async () => ({}) };
    };
    return { forge: provider(fetch), urls };
  };

  it('reads newest first back to the latest creation, across pages', async () => {
    const { forge, urls } = reading([
      [move('force_push', 1, 'b', 'c')],
      [move('push', 1, 'a', 'b'), move('branch_creation', 1, '0', 'a'), move('push', 9, 'z', 'y')],
    ]);
    expect(await forge.branchMoves!(project, 'renovate/x')).toEqual([
      { type: 'force_push', actorId: 1, before: 'b', after: 'c' },
      { type: 'push', actorId: 1, before: 'a', after: 'b' },
      { type: 'branch_creation', actorId: 1, before: '0', after: 'a' },
    ]);
    const first = new URL(urls[0]!);
    expect(first.pathname).toBe('/repos/acme/app/activity');
    expect(first.searchParams.get('ref')).toBe('refs/heads/renovate/x');
    expect(urls[1]).toBe('https://api.github.com/repositories/1/activity?after=c0');
  });

  it('calls a record without its creation, an unreadable one or a malformed one unknown', async () => {
    const long = reading(Array.from({ length: 6 }, () => [move('push', 1, 'a', 'b')]));
    expect(await long.forge.branchMoves!(project, 'renovate/x')).toBeNull();
    expect(long.urls).toHaveLength(5);
    expect(
      await reading([[move('push', 1, 'a', 'b')]]).forge.branchMoves!(project, 'x'),
    ).toBeNull();
    expect(await reading([[]], false).forge.branchMoves!(project, 'x')).toBeNull();
    expect(
      await reading([[{ activity_type: 'push' }]]).forge.branchMoves!(project, 'x'),
    ).toBeNull();
  });
});
