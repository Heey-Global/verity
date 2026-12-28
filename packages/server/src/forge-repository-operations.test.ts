// One contract, every code host: `verity-repo` promises agents the same
// behaviour on GitHub and Forgejo, so both implementations run the same cases
// against an in-memory forge that each fake translates into its own API.
import { describe, expect, it, vi } from 'vitest';

import type { ForgeRepositoryOperations } from './forge-provider.js';
import {
  assertForgejoApiPath,
  ForgejoRequestError,
  ForgejoTransport,
} from './forgejo-transport.js';
import {
  createForgejoRepositoryOperations,
  withoutWipPrefix,
} from './forgejo-repository-operations.js';
import { createGitHubRepositoryOperations } from './github-repository-operations.js';
import type { HttpFetch } from './github.js';

interface Pull {
  number: number;
  title: string;
  state: 'open' | 'closed';
  merged: boolean;
  draft: boolean;
  head: string;
  /** `null` once the head repository (a fork) has been deleted. */
  headRepo: string | null;
  base: string;
  body: string;
  updated: string;
}
interface Issue {
  number: number;
  title: string;
  body: string;
  pull?: boolean;
}

interface Forge {
  pulls: Pull[];
  issues: Issue[];
  comments: { number: number; body: string }[];
  /** Write requests the fake received, as `METHOD path`. */
  writes: string[];
  /** Repository contents by `ref:path`; `dir` is a directory, `large` a file
   *  the API lists without inlining its content. */
  files: Map<string, string | { dir: true } | { large: true } | { symlink: string }>;
  /** Branches that exist; a ref outside this set answers 404 like a lost one. */
  branches: Set<string>;
}

/** The contents API answer GitHub and Forgejo share, or undefined for a 404. */
function contentsRow(forge: Forge, path: string): unknown {
  const match = /\/contents\/(.+)\?ref=(.+)$/u.exec(path);
  if (!match) return undefined;
  const file = forge.files.get(`${decodeURIComponent(match[2]!)}:${decodeURIComponent(match[1]!)}`);
  if (file === undefined) return undefined;
  if (typeof file === 'object' && 'dir' in file) return [{ type: 'file', name: 'nested.md' }];
  if (typeof file === 'object' && 'symlink' in file)
    return { type: 'symlink', target: file.symlink };
  if (typeof file === 'object') return { type: 'file', encoding: 'none', content: '', sha: 'big' };
  return {
    type: 'file',
    encoding: 'base64',
    content: Buffer.from(file).toString('base64'),
    sha: `sha-${file.length}`,
  };
}

function emptyForge(): Forge {
  return {
    pulls: [
      {
        number: 1,
        title: 'Old attempt',
        state: 'closed',
        merged: false,
        draft: false,
        head: 'feat/7-search',
        headRepo: 'team/site',
        base: 'main',
        body: '',
        updated: '2026-01-01T00:00:00Z',
      },
      {
        number: 2,
        title: 'Fork change',
        state: 'open',
        merged: false,
        draft: false,
        head: 'feat/7-search',
        headRepo: 'someone/site',
        base: 'main',
        body: '',
        updated: '2026-03-01T00:00:00Z',
      },
      {
        number: 4,
        title: 'Deleted fork change',
        state: 'open',
        merged: false,
        draft: false,
        head: 'feat/7-search',
        headRepo: null,
        base: 'main',
        body: '',
        updated: '2026-03-02T00:00:00Z',
      },
    ],
    issues: [
      { number: 3, title: 'Search is slow', body: 'Details' },
      { number: 2, title: 'Fork change', body: '', pull: true },
    ],
    comments: [],
    writes: [],
    files: new Map(),
    branches: new Set(['main', 'release/2', 'develop']),
  };
}

const project = { owner: 'team', repo: 'site' };

function forgejoFake(forge: Forge): ForgeRepositoryOperations {
  const transport = new ForgejoTransport('https://git.example.org', () => Promise.resolve('t'));
  const row = (pull: Pull) => ({
    number: pull.number,
    // Forgejo's only draft marker is the title.
    title: pull.draft ? `WIP: ${pull.title}` : pull.title,
    html_url: `https://git.example.org/team/site/pulls/${pull.number}`,
    state: pull.state,
    merged: pull.merged,
    body: pull.body,
    updated_at: pull.updated,
    head: { ref: pull.head, repo: pull.headRepo === null ? null : { full_name: pull.headRepo } },
    base: { ref: pull.base },
  });
  vi.spyOn(transport, 'json').mockImplementation((path: string, method = 'GET', body?: unknown) => {
    // The real transport refuses some paths before any request; the fake must
    // too, or a path Forgejo never receives would pass here.
    try {
      assertForgejoApiPath(path);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const input = body as Record<string, string> | undefined;
    if (method !== 'GET') forge.writes.push(`${method} ${path}`);
    const base = '/repos/team/site';
    if (path === base) return Promise.resolve({ default_branch: 'main' });
    if (path.startsWith(`${base}/contents/`)) {
      const row = contentsRow(forge, path);
      return row === undefined
        ? Promise.reject(new ForgejoRequestError(404))
        : Promise.resolve(row);
    }
    if (path.startsWith(`${base}/branches/`)) {
      const branch = decodeURIComponent(path.slice(`${base}/branches/`.length));
      return forge.branches.has(branch)
        ? Promise.resolve({ name: branch })
        : Promise.reject(new ForgejoRequestError(404));
    }
    if (path === `${base}/pulls` && method === 'POST') {
      const pull: Pull = {
        number: forge.pulls.length + 10,
        title: withoutWipPrefix(input!.title!),
        state: 'open',
        merged: false,
        draft: /^\s*(wip:|\[wip\])/iu.test(input!.title!),
        head: input!.head!,
        headRepo: 'team/site',
        base: input!.base!,
        body: input!.body ?? '',
        updated: '2026-04-01T00:00:00Z',
      };
      forge.pulls.push(pull);
      return Promise.resolve(row(pull));
    }
    if (path.startsWith(`${base}/pulls?`)) {
      const wanted = path.includes('state=open')
        ? forge.pulls.filter((pull) => pull.state === 'open')
        : forge.pulls;
      return Promise.resolve(
        path.includes('page=1&') || path.endsWith('page=1') ? wanted.map(row) : [],
      );
    }
    const pullMatch = /\/pulls\/(\d+)$/u.exec(path);
    if (pullMatch) {
      const pull = forge.pulls.find((entry) => entry.number === Number(pullMatch[1]));
      if (!pull) return Promise.reject(new ForgejoRequestError(404));
      if (method === 'PATCH') {
        pull.draft = /^\s*(wip:|\[wip\])/iu.test(input!.title!);
        pull.title = withoutWipPrefix(input!.title!);
      }
      return Promise.resolve(row(pull));
    }
    const commentMatch = /\/issues\/(\d+)\/comments$/u.exec(path);
    if (commentMatch) {
      forge.comments.push({ number: Number(commentMatch[1]), body: input!.body! });
      return Promise.resolve({ html_url: 'https://git.example.org/c/1' });
    }
    const issueMatch = /\/issues\/(\d+)$/u.exec(path);
    if (issueMatch) {
      const issue = forge.issues.find((entry) => entry.number === Number(issueMatch[1]));
      if (!issue) return Promise.reject(new ForgejoRequestError(404));
      return Promise.resolve({
        number: issue.number,
        title: issue.title,
        html_url: `https://git.example.org/team/site/issues/${issue.number}`,
        state: 'open',
        body: issue.body,
        labels: [{ name: 'bug' }],
        ...(issue.pull ? { pull_request: {} } : {}),
      });
    }
    return Promise.reject(new ForgejoRequestError(404));
  });
  return createForgejoRepositoryOperations(transport, project);
}

function githubFake(forge: Forge): ForgeRepositoryOperations {
  const row = (pull: Pull) => ({
    number: pull.number,
    node_id: `PR_${pull.number}`,
    title: pull.title,
    html_url: `https://github.com/team/site/pull/${pull.number}`,
    state: pull.state,
    merged_at: pull.merged ? '2026-01-02T00:00:00Z' : null,
    draft: pull.draft,
    body: pull.body,
    updated_at: pull.updated,
    head: { ref: pull.head, repo: pull.headRepo === null ? null : { full_name: pull.headRepo } },
    base: { ref: pull.base },
  });
  const respond = (status: number, body: unknown) =>
    Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });
  const fetch: HttpFetch = (url, init) => {
    const method = init?.method ?? 'GET';
    const path = url.replace('https://api.github.com', '');
    const input = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    if (method !== 'GET') forge.writes.push(`${method} ${path}`);
    const base = '/repos/team/site';
    if (path === base) return respond(200, { default_branch: 'main' });
    if (path.startsWith(`${base}/contents/`)) {
      const row = contentsRow(forge, path);
      return row === undefined ? respond(404, { message: 'Not Found' }) : respond(200, row);
    }
    if (path.startsWith(`${base}/branches/`)) {
      const branch = decodeURIComponent(path.slice(`${base}/branches/`.length));
      return forge.branches.has(branch)
        ? respond(200, { name: branch })
        : respond(404, { message: 'Branch not found' });
    }
    if (path === '/graphql') {
      const id = (input!.variables as { id: string }).id;
      const pull = forge.pulls.find((entry) => `PR_${entry.number}` === id);
      if (pull) pull.draft = false;
      return respond(200, { data: {} });
    }
    if (path === `${base}/pulls` && method === 'POST') {
      const pull: Pull = {
        number: forge.pulls.length + 10,
        title: input!.title as string,
        state: 'open',
        merged: false,
        draft: input!.draft === true,
        head: input!.head as string,
        headRepo: 'team/site',
        base: input!.base as string,
        body: (input!.body as string) ?? '',
        updated: '2026-04-01T00:00:00Z',
      };
      forge.pulls.push(pull);
      return respond(201, row(pull));
    }
    if (path.startsWith(`${base}/pulls?`)) {
      // GitHub filters by `owner:branch` itself; the fake leaves forks in to
      // prove the client does not trust that filter alone.
      const query = new URL(`https://api.github.com${path}`).searchParams;
      const page = Number(query.get('page') ?? 1);
      const limit = Number(query.get('per_page') ?? 50);
      const pulls = forge.pulls
        .filter((pull) => query.get('state') === 'all' || pull.state === query.get('state'))
        .sort((a, b) => b.updated.localeCompare(a.updated));
      return respond(200, pulls.slice((page - 1) * limit, page * limit).map(row));
    }
    const pullMatch = /\/pulls\/(\d+)$/u.exec(path);
    if (pullMatch) {
      const pull = forge.pulls.find((entry) => entry.number === Number(pullMatch[1]));
      return pull ? respond(200, row(pull)) : respond(404, { message: 'Not Found' });
    }
    const commentMatch = /\/issues\/(\d+)\/comments$/u.exec(path);
    if (commentMatch) {
      forge.comments.push({ number: Number(commentMatch[1]), body: input!.body as string });
      return respond(201, { html_url: 'https://github.com/c/1' });
    }
    const issueMatch = /\/issues\/(\d+)$/u.exec(path);
    if (issueMatch) {
      const issue = forge.issues.find((entry) => entry.number === Number(issueMatch[1]));
      if (!issue) return respond(404, { message: 'Not Found' });
      return respond(200, {
        number: issue.number,
        title: issue.title,
        html_url: `https://github.com/team/site/issues/${issue.number}`,
        state: 'open',
        body: issue.body,
        labels: [{ name: 'bug' }],
        ...(issue.pull ? { pull_request: {} } : {}),
      });
    }
    return respond(404, { message: 'Not Found' });
  };
  return createGitHubRepositoryOperations({ project, token: () => Promise.resolve('t'), fetch });
}

describe.each([
  ['Forgejo', forgejoFake],
  ['GitHub', githubFake],
] as const)('%s repository operations', (_host, make) => {
  it('opens ready pull requests only, even when asked for a draft title', async () => {
    const forge = emptyForge();
    const ops = make(forge);
    const opened = await ops.createPullRequest({
      head: 'feat/7-search',
      base: await ops.defaultBranch(),
      title: 'WIP: Add search',
      body: 'Closes #7',
    });
    expect(opened).toMatchObject({ draft: false, state: 'open', base: 'main', body: 'Closes #7' });
    expect(forge.pulls.at(-1)?.draft).toBe(false);
  });

  it("finds the branch's own pull request, open first, never a fork's or a deleted fork's", async () => {
    const forge = emptyForge();
    const ops = make(forge);
    expect(await ops.findPullRequest({ head: 'feat/7-search' })).toMatchObject({
      number: 1,
      state: 'closed',
    });
    await ops.createPullRequest({
      head: 'feat/7-search',
      base: 'main',
      title: 'Add search',
      body: '',
    });
    expect(await ops.findPullRequest({ head: 'feat/7-search' })).toMatchObject({ state: 'open' });
    expect(await ops.findPullRequest({ head: 'feat/none' })).toBeNull();
    expect(await ops.findPullRequest({ number: 99 })).toBeNull();
  });

  it('marks a draft ready and leaves a ready pull request untouched', async () => {
    const forge = emptyForge();
    forge.pulls.push({
      ...forge.pulls[0]!,
      number: 5,
      state: 'open',
      draft: true,
      title: 'Search',
    });
    const ops = make(forge);
    expect(await ops.markPullRequestReady(5)).toMatchObject({
      number: 5,
      draft: false,
      title: 'Search',
    });
    expect(forge.pulls.find((pull) => pull.number === 5)?.draft).toBe(false);
    const writes = forge.writes.length;
    expect(await ops.markPullRequestReady(5)).toMatchObject({ draft: false });
    expect(forge.writes).toHaveLength(writes);
  });

  it('reads issues but not pull requests through the issue view, and comments', async () => {
    const ops = make(emptyForge());
    expect(await ops.viewIssue(3)).toMatchObject({ title: 'Search is slow', labels: ['bug'] });
    expect(await ops.viewIssue(2)).toBeNull();
    expect(await ops.viewIssue(42)).toBeNull();
    const forge = emptyForge();
    await make(forge).commentOnIssue(3, 'On it');
    expect(forge.comments).toEqual([{ number: 3, body: 'On it' }]);
  });

  it('reads a file at a ref, and tells an absent file from one it cannot show', async () => {
    const forge = emptyForge();
    forge.files.set('main:AGENTS.md', 'Run the tests.\nÜmlaut kept.');
    forge.files.set('release/2:AGENTS.md', 'Release rules.');
    forge.files.set('main:docs', { dir: true });
    forge.files.set('main:huge.md', { large: true });
    const ops = make(forge);
    expect(await ops.readFile('AGENTS.md', 'main')).toEqual({
      content: 'Run the tests.\nÜmlaut kept.',
      revision: 'sha-27',
    });
    // The ref is part of the request: another branch's file is another answer.
    expect(await ops.readFile('AGENTS.md', 'release/2')).toMatchObject({
      content: 'Release rules.',
    });
    expect(await ops.readFile('AGENTS.md', 'develop')).toBeNull();
    // A 404 for a branch that does not exist (or a repository the token cannot
    // see) is not "no AGENTS.md" and must not be reported as one.
    await expect(ops.readFile('AGENTS.md', 'gone')).rejects.toThrow(/not found/u);
    expect(await ops.readFile('docs', 'main')).toBeNull();
    // Shown as empty, an uninlined file would read as "no rules" — it must fail.
    await expect(ops.readFile('huge.md', 'main')).rejects.toThrow(/did not return its content/u);
  });

  it('follows one symlink inside the repository and refuses one that leaves it', async () => {
    const forge = emptyForge();
    forge.files.set('main:AGENTS.md', { symlink: 'docs/CLAUDE (1).md' });
    forge.files.set('main:docs/CLAUDE (1).md', 'Shared rules.');
    forge.files.set('release/2:AGENTS.md', { symlink: '../outside.md' });
    forge.files.set('develop:AGENTS.md', { symlink: 'LINK.md' });
    forge.files.set('develop:LINK.md', { symlink: 'AGENTS.md' });
    const ops = make(forge);
    expect(await ops.readFile('AGENTS.md', 'main')).toMatchObject({ content: 'Shared rules.' });
    await expect(ops.readFile('AGENTS.md', 'release/2')).rejects.toThrow(/symlink/u);
    await expect(ops.readFile('AGENTS.md', 'develop')).rejects.toThrow(/symlink/u);
    forge.files.set('main:LINKED.md', { symlink: 'docs' });
    forge.files.set('main:docs', { dir: true });
    forge.files.set('main:DANGLING.md', { symlink: 'nowhere.md' });
    await expect(ops.readFile('LINKED.md', 'main')).rejects.toThrow(/symlink/u);
    await expect(ops.readFile('DANGLING.md', 'main')).rejects.toThrow(/symlink/u);
  });
});

it('strips every stacked Forgejo WIP prefix', () => {
  expect(withoutWipPrefix('WIP: [WIP] wip:  Add search')).toBe('Add search');
  expect(withoutWipPrefix('Wipe cache')).toBe('Wipe cache');
});

// Absence is what `pr create` relies on to avoid a duplicate, so only a complete
// scan of the open pull requests may report that the branch has none, while a
// long closed history must not block it.
it.each([
  ['open', 'rejects', 'too many open pull requests'],
  ['all', 'resolves', null],
] as const)('bounds the Forgejo scan of %s pull requests', async (endless, outcome, message) => {
  const transport = new ForgejoTransport('https://git.example.org', () => Promise.resolve('t'));
  vi.spyOn(transport, 'json').mockImplementation((path: string) =>
    Promise.resolve(
      path.includes(`/pulls?state=${endless}&`)
        ? [
            {
              number: 1,
              title: 'Other',
              state: 'open',
              head: { ref: 'other' },
              base: { ref: 'main' },
            },
          ]
        : [],
    ),
  );
  const operations = createForgejoRepositoryOperations(transport, { owner: 'team', repo: 'site' });
  const lookup = operations.findPullRequest({ head: 'feat/7-search' });
  if (outcome === 'rejects') await expect(lookup).rejects.toThrow(message);
  else await expect(lookup).resolves.toBeNull();
});

it('finds an older open GitHub PR beyond closed history and foreign-head pages', async () => {
  const forge = emptyForge();
  const original = forge.pulls[0]!;
  forge.pulls.push(
    ...Array.from({ length: 50 }, (_, i) => ({
      ...original,
      number: 100 + i,
      updated: '2026-05-01T00:00:00Z',
    })),
  );
  forge.pulls.push(
    ...Array.from({ length: 50 }, (_, i) => ({
      ...original,
      number: 200 + i,
      state: 'open' as const,
      headRepo: 'fork/site',
      updated: '2026-04-01T00:00:00Z',
    })),
  );
  forge.pulls.push({ ...original, number: 300, state: 'open', updated: '2026-02-01T00:00:00Z' });
  expect(await githubFake(forge).findPullRequest({ head: original.head })).toMatchObject({
    number: 300,
    state: 'open',
  });
});

describe('GitHub commitPublished', () => {
  const sha = 'a'.repeat(40);
  const other = 'b'.repeat(40);
  const host = (routes: Record<string, unknown>) =>
    createGitHubRepositoryOperations({
      project: { owner: 'acme', repo: 'app' },
      token: () => Promise.resolve('token'),
      fetch: (url: string) => {
        const path = url.replace('https://api.github.com/repos/acme/app', '').split('?')[0]!;
        const body = path in routes ? routes[path] : 404;
        const status = typeof body === 'number' ? body : 200;
        return Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(body) });
      },
    }).commitPublished!(sha);
  const base = { '': { default_branch: 'main' } };
  const diverged = { [`/compare/${sha}...main`]: { status: 'diverged' } };
  const pulls = (merged_at: string | null, head: string) => ({
    [`/commits/${sha}/pulls`]: [{ merged_at, head: { sha: head } }],
  });

  it('accepts the default branch and a merged pull request that contains the commit', async () => {
    expect(await host({ ...base, [`/compare/${sha}...main`]: { status: 'ahead' } })).toBe(true);
    expect(await host({ ...base, ...diverged, ...pulls('2026-01-01', sha) })).toBe(true);
    const contained = { [`/compare/${sha}...${other}`]: { status: 'ahead' } };
    expect(await host({ ...base, ...diverged, ...pulls('2026-01-01', other), ...contained })).toBe(
      true,
    );
  });

  it('refuses unmerged, unrelated and unknown commits, and fails when GitHub does', async () => {
    expect(await host({ ...base, ...diverged, ...pulls(null, sha) })).toBe(false);
    const elsewhere = { [`/compare/${sha}...${other}`]: { status: 'diverged' } };
    expect(await host({ ...base, ...diverged, ...pulls('2026-01-01', other), ...elsewhere })).toBe(
      false,
    );
    expect(await host({ ...base, [`/commits/${sha}/pulls`]: 422 })).toBe(false);
    await expect(host({ ...base, [`/commits/${sha}/pulls`]: 500 })).rejects.toThrow('unavailable');
  });
});
