import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EventStore, ProjectRecord, SessionRecord } from '@verity/store';
import Fastify from 'fastify';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createGitBranchService, type GitBranchService } from './branches.js';
import type { PullRequestStatus } from './forge-provider.js';
import type { ProjectPullRequestBackend } from './project-pull-requests.js';
import { registerSessionMergeRoutes } from './session-merge-routes.js';
import {
  createSessionRepositoryPullRequests,
  sessionPullRequestBarStatuses,
} from './session-repository-pull-requests.js';

it('resolves historical and module PRs, and merges an equal-number PR only in the selected repository', async () => {
  const sha = 'a'.repeat(40);
  const session = { sessionId: 's', projectId: 'p', worktree: '/site' } as SessionRecord;
  const project = { id: 'p', kind: 'github', owner: 'team', repo: 'site' } as ProjectRecord;
  const site = {
    id: 'default:p',
    projectId: 'p',
    kind: 'github',
    name: 'site',
    owner: 'team',
    repo: 'site',
    isDefault: true,
    removedAt: null,
  };
  const api = { ...site, id: 'api', name: 'api', repo: 'api', isDefault: false };
  const store = {
    sessionPullRequests: {
      listOpenObservations: async () => [],
      recordOpenObservations: async () => {},
    },
    getSession: async () => session,
    getProject: async () => project,
    listProjectRepositories: async () => [site, api],
    listSessionRepositoryWorkspaces: async () => [
      { repositoryId: 'api', worktree: '/api', branch: 'feat/deleted' },
      {
        repositoryId: 'default:p',
        worktree: '/site',
        branch: 'feat/site',
        pullRequests: [{ number: 8, head: 'feat/site' }],
      },
    ],
    upsertSessionRepositoryWorkspace: vi.fn().mockResolvedValue(undefined),
    recordRepositoryPullRequest: vi.fn().mockResolvedValue(undefined),
    appendPendingNote: vi.fn().mockResolvedValue(undefined),
  } as unknown as EventStore;
  const reset = vi.fn().mockResolvedValue({ base: 'main' });
  let legacyOnly = false;
  const branches = {
    sessionBranches: async (path: string) =>
      legacyOnly && path === '/site' ? [] : [path === '/api' ? 'feat/api' : 'feat/site'],
    current: async (path: string) => (path === '/api' ? 'feat/api' : 'feat/site'),
    headRevision: async () => sha,
    isDirty: async () => false,
    resetToMergedBase: reset,
  } as unknown as GitBranchService;
  let merged = false;
  let confirmDestination = true;
  const mergePR = vi.fn().mockImplementation(() => {
    merged = true;
    return Promise.resolve(true);
  });
  const hasOpenPullRequest = vi.fn().mockResolvedValue(false);
  const backend: ProjectPullRequestBackend = {
    list: vi.fn(),
    merge: mergePR,
    hasOpenPullRequest,
    status: async (
      target,
      branch,
      number = branch === 'feat/deleted' ? 99 : 7,
    ): Promise<PullRequestStatus> => ({
      number,
      url: `https://github.com/team/${target.repo}/pull/${number}`,
      title: 'Update',
      phase: merged && confirmDestination ? 'merged' : 'open',
      pipeline: 'success',
      mergeable: true,
      baseRef: 'main',
      headSha: sha,
      checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
    }),
  };
  const branchesForSession = async () => branches;
  const resolvePullRequests = createSessionRepositoryPullRequests(
    { eventStore: store, projectPullRequests: backend },
    branchesForSession,
  );
  const rows = await resolvePullRequests(session);
  expect(rows?.map(({ status }) => [status.repository.id, status.number])).toEqual([
    ['default:p', 8],
    ['default:p', 7],
    ['api', 7],
  ]);

  const app = Fastify();
  const invalidate = vi.fn();
  const beforePrCleanup = vi.fn();
  const afterPrCleanup = vi.fn().mockResolvedValue(undefined);
  const legacyMerge = vi.fn();
  registerSessionMergeRoutes(app, {
    eventStore: store,
    mergePr: legacyMerge,
    projectPullRequests: backend,
    resolvePullRequests,
    invalidateBranchResource: invalidate,
    beforePrCleanup,
    afterPrCleanup,
    provisioner: undefined,
    branchPrStatus: undefined,
    branchPrStatusForBranches: undefined,
    sandboxGit: undefined,
    conductor: {
      dispatchTurn: vi.fn(),
      runWhenIdle: async (_id, action) => action(),
      emitMerged: vi.fn().mockResolvedValue(undefined),
      tryRunExclusive: vi.fn(),
      runExclusive: async (_id, action) => action(),
    },
    branchesForSession,
    localMergeTarget: async () => undefined,
    sessionPrStatus: async () =>
      legacyOnly ? await backend.status(project, 'feat/site', 7) : null,
    compactPr: () => null,
    applyPrSummaryAction: vi.fn(),
    invalidatePrSummaryAction: vi.fn(),
  });
  try {
    const merge = (repositoryId?: string) => {
      merged = false;
      return app.inject({
        method: 'POST',
        url: '/sessions/s/pull-request/merge',
        payload: { number: 7, repositoryId, expectedHeadSha: sha },
      });
    };
    expect((await merge('unassigned')).statusCode).toBe(404);
    expect(mergePR).not.toHaveBeenCalled();
    expect((await merge('api')).json()).toEqual({ merged: true });
    expect(mergePR).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ repo: 'api' }),
      7,
      sha,
    );
    expect(legacyMerge).not.toHaveBeenCalled();
    expect(reset).toHaveBeenCalledExactlyOnceWith('/api', {
      base: 'main',
      trace: expect.any(Object),
      confirm: expect.any(Function),
      expectedHead: { branch: 'feat/api', sha },
    });
    expect(invalidate).toHaveBeenCalledWith('s');
    reset.mockClear();
    confirmDestination = false;
    expect((await merge('api')).json()).toEqual({ merged: true });
    expect(reset).not.toHaveBeenCalled();
    confirmDestination = true;
    hasOpenPullRequest.mockResolvedValueOnce(true);
    expect((await merge('api')).json()).toEqual({ merged: true });
    expect(reset).not.toHaveBeenCalled();
    hasOpenPullRequest.mockRejectedValueOnce(new Error('Forge unavailable'));
    expect((await merge('api')).json()).toEqual({ merged: true });
    expect(reset).not.toHaveBeenCalled();
    expect(beforePrCleanup).not.toHaveBeenCalled();
    expect((await merge()).json()).toEqual({ merged: true });
    expect(reset).toHaveBeenCalledWith('/site', {
      base: 'main',
      trace: expect.any(Object),
      confirm: expect.any(Function),
      expectedHead: { branch: 'feat/site', sha },
    });
    legacyOnly = true;
    expect((await merge('default:p')).json()).toEqual({ merged: true });
    expect(beforePrCleanup).toHaveBeenCalledWith(session);
    expect(afterPrCleanup).toHaveBeenCalledWith(
      session,
      expect.objectContaining({ number: 7, phase: 'merged' }),
    );
    const guardBase = vi.fn(async () => 'main');
    backend.defaultBranch = guardBase;
    const numberOnly = await merge();
    expect(numberOnly.statusCode).toBe(503);
    expect(numberOnly.json()).toMatchObject({ code: 'merge_status_unavailable' });
    expect(legacyMerge).not.toHaveBeenCalled();
    mergePR.mockClear();
    const unverifiable = await merge('default:p');
    expect(unverifiable.statusCode).toBe(503);
    expect(unverifiable.json()).toMatchObject({ code: 'merge_status_unavailable' });
    expect(mergePR).not.toHaveBeenCalled();
    // The base-branch guard reads past the hour the sweep keeps the answer.
    expect(guardBase).toHaveBeenCalledWith(expect.objectContaining({ repo: 'site' }), {
      fresh: true,
    });
    merged = false;
    backend.defaultBranch = async () => {
      throw new Error('Metadata unavailable');
    };
    const recorded = await resolvePullRequests(session, undefined, undefined, 'default:p', 8);
    expect(recorded?.map(({ status }) => status.number)).toEqual([8]);
    let refreshed = false;
    backend.defaultBranch = async () => 'main';
    backend.invalidate = async () => {
      refreshed = true;
    };
    const statusFor = backend.status.bind(backend);
    backend.status = async (...args) => {
      const status = await statusFor(...args);
      return refreshed && status ? { ...status, pipeline: 'running' } : status;
    };
    mergePR.mockClear();
    const pending = await merge('api');
    expect(pending.statusCode).toBe(409);
    expect(pending.json()).toMatchObject({ code: 'merge_status_pending' });
    expect(mergePR).not.toHaveBeenCalled();
    refreshed = false;
    legacyOnly = false;
    backend.defaultBranch = async (target) => {
      if (target.repo === 'api') throw new Error('Module forge unavailable');
      return 'main';
    };
    const partial = await resolvePullRequests(session);
    expect(partial?.find((row) => row.status.repository.id === 'default:p')?.status.mergeable).toBe(
      true,
    );
    expect(partial?.find((row) => row.status.repository.id === 'api')?.status).toMatchObject({
      mergeable: null,
      observationFailed: true,
    });
    backend.defaultBranch = async () => 'main';
    backend.status = async (...args) => {
      if (args[2] === 8) throw new Error('Historical PR unavailable');
      return statusFor(...args);
    };
    const sameRepository = await resolvePullRequests(session);
    expect(sameRepository?.find(({ status }) => status.number === 8)?.status).toMatchObject({
      observationFailed: true,
      mergeable: null,
    });
    expect(
      sameRepository?.find(({ status }) => status.repository.isDefault && status.number === 7)
        ?.status.mergeable,
    ).toBe(true);

    branches.sessionBranches = async () => ['feat/unavailable', 'feat/site', 'feat/unused'];
    backend.status = async (...args) => {
      if (args[1] === 'feat/unavailable' || args[1] === 'feat/unused')
        throw new Error('Unrelated ref unavailable');
      return statusFor(...args);
    };
    const discovered = await resolvePullRequests(session, undefined, undefined, 'default:p', 7);
    expect(discovered?.[0]).toMatchObject({ head: 'feat/site', status: { number: 7 } });

    backend.status = statusFor;
    branches.sessionBranches = async () => {
      throw new Error('Git unavailable');
    };
    const persisted = await resolvePullRequests(session, undefined, undefined, 'default:p', 8);
    expect(persisted?.[0]?.status.number).toBe(8);
  } finally {
    await app.close();
  }
});

// A session repairing a Renovate pull request merges it from here; its head
// has no receipt, and what only dependency automation moved needs none.
it('under the review lock, merges a head only dependency automation moved', async () => {
  const sha = 'a'.repeat(40);
  const session = { sessionId: 's', projectId: 'p', worktree: '/site' } as SessionRecord;
  const project = { id: 'p', kind: 'github', owner: 'team', repo: 'site' } as ProjectRecord;
  const site = {
    id: 'default:p',
    projectId: 'p',
    kind: 'github',
    name: 'site',
    owner: 'team',
    repo: 'site',
    isDefault: true,
    removedAt: null,
  };
  const store = {
    sessionPullRequests: {
      listOpenObservations: async () => [],
      recordOpenObservations: async () => {},
    },
    codeReviews: { clearedHeads: async () => new Set<string>() },
    getSession: async () => session,
    getProject: async () => project,
    listProjectRepositories: async () => [site],
    listSessionRepositoryWorkspaces: async () => [
      { repositoryId: 'default:p', worktree: '/site', branch: 'renovate/zod-4.x' },
    ],
    upsertSessionRepositoryWorkspace: vi.fn().mockResolvedValue(undefined),
    recordRepositoryPullRequest: vi.fn().mockResolvedValue(undefined),
    appendPendingNote: vi.fn().mockResolvedValue(undefined),
  } as unknown as EventStore;
  const branches = {
    sessionBranches: async () => ['renovate/zod-4.x'],
    current: async () => 'renovate/zod-4.x',
    headRevision: async () => sha,
    isDirty: async () => false,
    resetToMergedBase: vi.fn().mockResolvedValue({ base: 'main' }),
  } as unknown as GitBranchService;
  let merged = false;
  const merge = vi.fn().mockImplementation(() => {
    merged = true;
    return Promise.resolve(true);
  });
  const automationOnlyHead = vi.fn<ProjectPullRequestBackend['automationOnlyHead'] & {}>();
  const backend: ProjectPullRequestBackend = {
    list: vi.fn(),
    merge,
    automationOnlyHead,
    hasOpenPullRequest: vi.fn().mockResolvedValue(false),
    status: async (target, _branch, number = 7): Promise<PullRequestStatus> => ({
      number,
      url: `https://github.com/team/${target.repo}/pull/${number}`,
      title: 'Update zod',
      phase: merged ? 'merged' : 'open',
      pipeline: 'success',
      mergeable: true,
      baseRef: 'main',
      headSha: sha,
      checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
    }),
  };
  const branchesForSession = async () => branches;
  const resolvePullRequests = createSessionRepositoryPullRequests(
    { eventStore: store, projectPullRequests: backend },
    branchesForSession,
  );
  const app = Fastify();
  registerSessionMergeRoutes(app, {
    eventStore: store,
    mergePr: vi.fn(),
    projectPullRequests: backend,
    resolvePullRequests,
    reviewLock: { applies: () => true, exempt: () => undefined, exempted: () => false },
    invalidateBranchResource: vi.fn(),
    beforePrCleanup: vi.fn(),
    afterPrCleanup: vi.fn().mockResolvedValue(undefined),
    provisioner: undefined,
    branchPrStatus: undefined,
    branchPrStatusForBranches: undefined,
    sandboxGit: undefined,
    conductor: {
      dispatchTurn: vi.fn(),
      runWhenIdle: async (_id, action) => action(),
      emitMerged: vi.fn().mockResolvedValue(undefined),
      tryRunExclusive: vi.fn(),
      runExclusive: async (_id, action) => action(),
    },
    branchesForSession,
    localMergeTarget: async () => undefined,
    sessionPrStatus: async () => null,
    compactPr: () => null,
    applyPrSummaryAction: vi.fn(),
    invalidatePrSummaryAction: vi.fn(),
  });
  const request = () => {
    merged = false;
    return app.inject({
      method: 'POST',
      url: '/sessions/s/pull-request/merge',
      payload: { number: 7, repositoryId: 'default:p', expectedHeadSha: sha },
    });
  };
  try {
    automationOnlyHead.mockResolvedValueOnce(false);
    const held = await request();
    expect(held.statusCode).toBe(409);
    expect(held.json()).toMatchObject({ code: 'merge_review_missing' });
    expect(merge).not.toHaveBeenCalled();
    automationOnlyHead.mockRejectedValueOnce(new Error('record unavailable'));
    expect((await request()).json()).toMatchObject({ code: 'merge_review_missing' });
    expect(merge).not.toHaveBeenCalled();

    automationOnlyHead.mockResolvedValueOnce(true);
    expect((await request()).json()).toEqual({ merged: true });
    expect(automationOnlyHead).toHaveBeenLastCalledWith(
      expect.objectContaining({ repo: 'site' }),
      'renovate/zod-4.x',
      sha,
    );
    expect(merge).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ repo: 'site' }),
      7,
      sha,
    );
  } finally {
    await app.close();
  }
});

// The sweep read every branch of every session, and most branches have no
// pull request; one listing of the open ones now spares those reads. A
// viewer still reads every branch, and an unknown listing must not hide one.
it('reads in the background only the branches the open pull request listing names', async () => {
  const session = { sessionId: 's', projectId: 'p', worktree: '/site' } as SessionRecord;
  const project = { id: 'p', kind: 'github', owner: 'team', repo: 'site' } as ProjectRecord;
  const site = {
    id: 'default:p',
    projectId: 'p',
    kind: 'github',
    name: 'site',
    owner: 'team',
    repo: 'site',
    isDefault: true,
    removedAt: null,
  };
  const store = {
    sessionPullRequests: {
      listOpenObservations: async () => [],
      recordOpenObservations: async () => {},
    },
    getProject: async () => project,
    listProjectRepositories: async () => [site],
    listSessionRepositoryWorkspaces: async () => [],
  } as unknown as EventStore;
  const branches = {
    sessionBranches: async () => ['feat/open', 'feat/local', 'main'],
  } as unknown as GitBranchService;
  const status = vi.fn<ProjectPullRequestBackend['status']>().mockResolvedValue(null);
  let listed: ReadonlySet<string> | null = new Set(['feat/open']);
  const openBranches = vi.fn(async () => listed);
  const resolve = createSessionRepositoryPullRequests(
    {
      eventStore: store,
      projectPullRequests: { list: vi.fn(), merge: vi.fn(), status, openBranches },
    },
    async () => branches,
  );
  const readHeads = async (background: boolean) => {
    status.mockClear();
    await resolve(session, undefined, undefined, undefined, undefined, { background });
    return status.mock.calls.map(([, head]) => head);
  };

  // The first background read has nothing to keep and reads every branch.
  expect(await readHeads(true)).toEqual(['feat/open', 'feat/local']);
  expect(await readHeads(true)).toEqual(['feat/open']);
  expect(await readHeads(false)).toEqual(['feat/open', 'feat/local']);
  listed = null;
  expect(await readHeads(true)).toEqual(['feat/open', 'feat/local']);
});

it('tells a failed search from a session without pull requests', async () => {
  const project = { id: 'p', kind: 'github', owner: 'team', repo: 'site' } as ProjectRecord;
  const repository = {
    ...project,
    id: 'default:p',
    projectId: 'p',
    name: 'site',
    isDefault: true,
    removedAt: null,
  };
  const status = vi
    .fn<ProjectPullRequestBackend['status']>()
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValue(null);
  const resolve = createSessionRepositoryPullRequests(
    {
      eventStore: {
        getProject: async () => project,
        listProjectRepositories: async () => [repository],
        listSessionRepositoryWorkspaces: async () => [],
      } as unknown as EventStore,
      projectPullRequests: { list: vi.fn(), merge: vi.fn(), status },
    },
    async () => ({ sessionBranches: async () => ['feat/a'] }) as unknown as GitBranchService,
  );
  const session = { sessionId: 's', projectId: 'p', worktree: '/site' } as SessionRecord;
  expect(await resolve(session)).toEqual([]);
  expect(resolve.isIncomplete('s')).toBe(true);
  expect(resolve.isIncomplete('other')).toBe(false);
  expect(await resolve(session)).toEqual([]);
  expect(resolve.isIncomplete('s')).toBe(false);
});

// A branch can carry the next pull request after its first one merged. A failed
// branch read then kept the merged one as "open, unknown", and the progress bar
// followed it instead of the open one.
it('drops an unread pull request once its branch names a newer open one', async () => {
  const project = { id: 'p', kind: 'github', owner: 'team', repo: 'site' } as ProjectRecord;
  const repository = {
    ...project,
    id: 'default:p',
    projectId: 'p',
    name: 'site',
    isDefault: true,
    removedAt: null,
  };
  const pull = (number: number, headRef: string): PullRequestStatus => ({
    number,
    headRef,
    title: 'Update',
    url: `https://github.com/team/site/pull/${String(number)}`,
    phase: 'open',
    pipeline: 'success',
    mergeable: true,
    checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
  });
  const listProjectRepositories = vi.fn().mockResolvedValue([repository]);
  const status = vi
    .fn<ProjectPullRequestBackend['status']>()
    .mockResolvedValueOnce(pull(1, 'feat/a'))
    .mockResolvedValueOnce(pull(2, 'feat/b'))
    .mockRejectedValue(new Error('unavailable'));
  const resolve = createSessionRepositoryPullRequests(
    {
      eventStore: {
        sessionPullRequests: {
          listOpenObservations: async () => [],
          recordOpenObservations: async () => {},
        },
        getProject: async () => project,
        listProjectRepositories,
        listSessionRepositoryWorkspaces: async () => [],
      } as unknown as EventStore,
      projectPullRequests: { list: vi.fn(), merge: vi.fn(), status },
    },
    async () =>
      ({ sessionBranches: async () => ['feat/a', 'feat/b'] }) as unknown as GitBranchService,
  );
  const session = { sessionId: 's', projectId: 'p', worktree: '/site' } as SessionRecord;
  await resolve(session);
  const rows = await resolve(session, pull(3, 'feat/a'));
  expect(
    sessionPullRequestBarStatuses(rows!).map((row) => [row.number, row.headRef, row.pipeline]),
  ).toEqual([
    [3, 'feat/a', 'success'],
    [2, 'feat/b', 'unknown'],
  ]);
});

// The session's own status names the next pull request of a branch whose list read
// does not: shown as "Status unavailable", it had no Merge although GitHub allowed it.
// Real git on purpose: a stub offered a revision the service never gives when detached.
it.each([
  ['its branch still answers with the merged one before', 'attached', 'feat/a', true],
  ['the worktree is detached at its commit', 'detached', 'feat/a', true],
  ['the worktree is detached at another commit', 'elsewhere', 'feat/a', false],
  ['the worktree previews a branch the session never used', 'detached', 'feat/own', false],
])('reads an open pull request when %s', async (_, checkout, recorded, readable) => {
  const repo = mkdtempSync(join(tmpdir(), 'verity-reused-branch-'));
  onTestFinished(() => rmSync(repo, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env }).trim();
  const commit = (message: string) => {
    const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
    git(...identity, 'commit', '--allow-empty', '--no-verify', '--no-gpg-sign', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  const mergedSha = commit('merged');
  git('checkout', '-q', ...(checkout === 'attached' ? ['-b', 'feat/a'] : ['--detach']));
  const openSha = commit('next');
  git('update-ref', 'refs/remotes/origin/feat/a', openSha);
  if (checkout === 'elsewhere') commit('not pushed');
  const branches = createGitBranchService({
    git: async (args) => execFileSync('git', [...args], { encoding: 'utf8', env }),
  });
  const project = { id: 'p', kind: 'github', owner: 'team', repo: 'site' } as ProjectRecord;
  const pull = (number: number, phase: 'open' | 'merged', sha: string): PullRequestStatus => ({
    number,
    title: 'Update',
    url: `https://github.com/team/site/pull/${String(number)}`,
    phase,
    headSha: sha,
    pipeline: 'success',
    mergeable: phase === 'open' ? true : null,
    checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
  });
  const merged = pull(1, 'merged', mergedSha);
  const open = { ...pull(2, 'open', openSha), headRef: 'feat/a' };
  const resolve = createSessionRepositoryPullRequests(
    {
      eventStore: {
        sessionPullRequests: {
          listOpenObservations: async () => [],
          recordOpenObservations: async () => {},
        },
        getProject: async () => project,
        getSessionPrVisibility: async () => undefined,
        listProjectRepositories: async () => [
          {
            ...project,
            id: 'default:p',
            projectId: 'p',
            name: 'site',
            isDefault: true,
            removedAt: null,
          },
        ],
        listSessionRepositoryWorkspaces: async () => [
          { repositoryId: 'default:p', pullRequests: [{ number: 1, head: recorded }] },
        ],
      } as unknown as EventStore,
      projectPullRequests: {
        list: vi.fn(),
        merge: vi.fn(),
        defaultBranch: async () => 'main',
        status: async (_project, _head, number) => (number === 2 ? open : merged),
      },
    },
    async () => branches,
  );
  const session = { sessionId: 's', projectId: 'p', worktree: repo } as SessionRecord;
  const shown = sessionPullRequestBarStatuses((await resolve(session, open))!);
  expect(shown.find((row) => row.number === 2)).toMatchObject({
    headRef: 'feat/a',
    ...(readable
      ? { pipeline: 'success', mergeable: true }
      : { pipeline: 'unknown', mergeable: null }),
  });
  // Merge resolves the pull request by number; it must find what the bar offers.
  const target = await resolve(session, undefined, undefined, 'default:p', 2);
  expect(target?.find((row) => row.status.number === 2)?.head).toBe(
    readable ? 'feat/a' : undefined,
  );
});

// A pull request found on a branch is not recorded by number. Once it leaves
// the open listing, its branch must be read once more, or the sweep never sees
// it merged and its row keeps the last open state.
it('reads a branch once more after its pull request leaves the open listing', async () => {
  const session = { sessionId: 's', projectId: 'p', worktree: '/site' } as SessionRecord;
  const project = { id: 'p', kind: 'github', owner: 'team', repo: 'site' } as ProjectRecord;
  const observations = new Set<string>();
  const store = {
    sessionPullRequests: {
      listOpenObservations: async () => [...observations],
      recordOpenObservations: async (_session: string, _repo: string, urls: string[]) => {
        for (const url of urls) observations.add(url);
      },
    },
    getProject: async () => project,
    listProjectRepositories: async () => [
      {
        id: 'default:p',
        projectId: 'p',
        kind: 'github',
        name: 'site',
        owner: 'team',
        repo: 'site',
        isDefault: true,
        removedAt: null,
      },
    ],
    listSessionRepositoryWorkspaces: async () => [],
  } as unknown as EventStore;
  const branches = {
    sessionBranches: async () => ['feat/a'],
    branchRevisions: async () =>
      new Map([
        ['feat/a', new Map([[revision, 1000]])],
        ['feat/b', new Map([[headSha, 1000]])],
      ]),
  } as unknown as GitBranchService;
  let revision = 'different-commit';
  const headSha = 'remote-commit';
  let phase: PullRequestStatus['phase'] = 'open';
  let unreadable = false;
  const status = vi.fn<ProjectPullRequestBackend['status']>(async () => ({
    number: 5,
    url: 'https://github.com/team/site/pull/5',
    title: 'Update',
    phase,
    headSha,
    ...(unreadable ? { observationFailed: true } : {}),
    pipeline: 'success',
    mergeable: phase === 'open' ? true : null,
    checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
  }));
  let listed = new Set(['feat/a']);
  const createResolver = () =>
    createSessionRepositoryPullRequests(
      {
        eventStore: store,
        projectPullRequests: {
          list: vi.fn(),
          merge: vi.fn(),
          status,
          openBranches: async () => listed,
        },
      },
      async () => branches,
    );
  const resolve = createResolver();
  const sweep = () =>
    resolve(session, undefined, undefined, undefined, undefined, { background: true });

  expect(sessionPullRequestBarStatuses((await sweep()) ?? []).map((row) => row.phase)).toEqual([
    'open',
  ]);
  expect(observations.size).toBe(0);
  phase = 'merged';
  expect(sessionPullRequestBarStatuses((await sweep()) ?? [])).toEqual([]);
  phase = 'open';
  revision = headSha;
  expect(sessionPullRequestBarStatuses((await sweep()) ?? []).map((row) => row.phase)).toEqual([
    'open',
  ]);
  phase = 'merged';
  listed = new Set();
  // A merged status that could not be read is no final answer: the next sweep reads it.
  unreadable = true;
  expect((await sweep())?.[0]?.status.observationFailed).toBe(true);
  unreadable = false;
  const [settled] = (await sweep()) ?? [];
  expect(settled?.status.phase).toBe('merged');
  expect(settled?.status.observationFailed).toBeUndefined();
  status.mockClear();
  expect(sessionPullRequestBarStatuses((await sweep()) ?? []).map((row) => row.phase)).toEqual([
    'merged',
  ]);
  expect(status).not.toHaveBeenCalled();
  const afterRestart = await createResolver()(session);
  expect(sessionPullRequestBarStatuses(afterRestart ?? []).map((row) => row.phase)).toEqual([
    'merged',
  ]);
});

// After a restart the sweep has no earlier rows. Skipping branches then would
// drop a pull request merged meanwhile, which only reading the branch shows.
it('reads every branch on its first background read of a repository', async () => {
  const session = { sessionId: 's', projectId: 'p', worktree: '/site' } as SessionRecord;
  const project = { id: 'p', kind: 'github', owner: 'team', repo: 'site' } as ProjectRecord;
  const store = {
    sessionPullRequests: {
      listOpenObservations: async () => [],
      recordOpenObservations: async () => {},
    },
    getProject: async () => project,
    listProjectRepositories: async () => [
      {
        id: 'default:p',
        projectId: 'p',
        kind: 'github',
        name: 'site',
        owner: 'team',
        repo: 'site',
        isDefault: true,
        removedAt: null,
      },
    ],
    listSessionRepositoryWorkspaces: async () => [],
  } as unknown as EventStore;
  const branches = { sessionBranches: async () => ['feat/a'] } as unknown as GitBranchService;
  const status = vi.fn<ProjectPullRequestBackend['status']>(async () => ({
    number: 5,
    url: 'https://github.com/team/site/pull/5',
    title: 'Update',
    phase: 'merged',
    pipeline: 'success',
    mergeable: null,
    checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
  }));
  const resolve = createSessionRepositoryPullRequests(
    {
      eventStore: store,
      projectPullRequests: {
        list: vi.fn(),
        merge: vi.fn(),
        status,
        openBranches: async () => new Set<string>(),
      },
    },
    async () => branches,
  );
  const legacy = await status(project, 'feat/a');
  const rows = await resolve(session, legacy, undefined, undefined, undefined, {
    background: true,
  });
  expect(legacy?.phase).toBe('merged');
  expect(rows?.map((row) => row.status.phase)).toEqual(['merged']);
  expect(sessionPullRequestBarStatuses(rows ?? [])).toEqual([]);
});

// A branch whose read failed leaves no row, and so no sign it ever had a pull
// request; skipping it next time would hide a pull request merged since.
it('reads every branch again after a background read missed one', async () => {
  const session = { sessionId: 's', projectId: 'p', worktree: '/site' } as SessionRecord;
  const project = { id: 'p', kind: 'github', owner: 'team', repo: 'site' } as ProjectRecord;
  const store = {
    sessionPullRequests: {
      listOpenObservations: async () => [],
      recordOpenObservations: async () => {},
    },
    getProject: async () => project,
    listProjectRepositories: async () => [
      {
        id: 'default:p',
        projectId: 'p',
        kind: 'github',
        name: 'site',
        owner: 'team',
        repo: 'site',
        isDefault: true,
        removedAt: null,
      },
    ],
    listSessionRepositoryWorkspaces: async () => [],
  } as unknown as EventStore;
  const branches = { sessionBranches: async () => ['feat/a'] } as unknown as GitBranchService;
  const status = vi
    .fn<ProjectPullRequestBackend['status']>()
    .mockRejectedValueOnce(new Error('forge unavailable'))
    .mockResolvedValue(null);
  const resolve = createSessionRepositoryPullRequests(
    {
      eventStore: store,
      projectPullRequests: {
        list: vi.fn(),
        merge: vi.fn(),
        status,
        openBranches: async () => new Set<string>(),
      },
    },
    async () => branches,
  );
  const sweep = () =>
    resolve(session, undefined, undefined, undefined, undefined, { background: true });
  await sweep();
  await sweep();
  expect(status).toHaveBeenCalledTimes(2);
  await sweep();
  expect(status).toHaveBeenCalledTimes(2);
});

it('associates reflog commits with the branch checked out at each entry', async () => {
  const branches = createGitBranchService({
    git: async (args) => {
      if (args.includes('symbolic-ref')) return 'feature-b\n';
      expect(args).toContain('reflog');
      return [
        'new-b\tHEAD@{5}\tcommit: update feature-b',
        'start-b\tHEAD@{4}\tcheckout: moving from feature-a to feature-b',
        'tip-a\tHEAD@{3}\tcommit: update feature-a',
        'start-a\tHEAD@{2}\tcheckout: moving from main to feature-a',
        'tip-main\tHEAD@{1}\tcommit: update main',
      ].join('\n');
    },
  });
  expect(await branches.branchRevisions?.('/worktree')).toEqual(
    new Map([
      [
        'feature-b',
        new Map([
          ['new-b', 5000],
          ['start-b', 4000],
        ]),
      ],
      [
        'feature-a',
        new Map([
          ['tip-a', 3000],
          ['start-a', 2000],
        ]),
      ],
      ['main', new Map([['tip-main', 1000]])],
    ]),
  );
});
