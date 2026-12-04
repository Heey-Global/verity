import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { EventStore, ProjectRecord } from '@verity/store';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createEmbeddedRepositoryAnalysisBindings,
  createEmbeddedRepositoryPullRequests,
} from './embedded-repositories.js';
import type { PullRequestStatus } from './forge-provider.js';
import { createGitHubRateBudget, trackGitHubFetch } from './github-rate-budget.js';
import { ExternalCallObserver, type ExternalObservation } from './metrics/external-calls.js';

afterEach(() => vi.useRealTimers());

const project = {
  id: 'p',
  kind: 'github',
  owner: 'team',
  repo: 'site',
  forgeConnectionId: null,
} as ProjectRecord;

function backend(openPullHeads: () => Promise<ReadonlySet<string> | null>) {
  const connections = { get: vi.fn(async () => undefined) };
  const githubForge = {
    openPullHeads: vi.fn(openPullHeads),
    mintProjectToken: async () => 'token',
  };
  const created = createEmbeddedRepositoryPullRequests(
    { forgeConnections: connections } as unknown as EventStore,
    githubForge as unknown as Parameters<typeof createEmbeddedRepositoryPullRequests>[1],
  );
  return { ...created, openPullHeads: githubForge.openPullHeads, connections };
}

// A Forgejo instance can cap its pages below 30, so a short page proves
// nothing there; and a provider that cannot list answers `null`, which reads
// every branch.
it('lists open pull request branches only where the listing can be complete', async () => {
  const listed = backend(async () => new Set(['feat/a']));
  expect(await listed.projectPullRequests.openBranches!(project)).toEqual(new Set(['feat/a']));
  expect(
    await listed.projectPullRequests.openBranches!({
      ...project,
      id: 'q',
      kind: 'forgejo',
      forgeConnectionId: 'forge',
    }),
  ).toBeNull();
  expect(listed.connections.get).not.toHaveBeenCalled();

  const failing = backend(async () => {
    throw new Error('offline');
  });
  expect(await failing.projectPullRequests.openBranches!(project)).toBeNull();
});

// Every session of the repository shares one listing; activity, reported with
// every tool call, may shorten it but must not turn each call into a listing.
it('shares a listing, shortens it on activity and forgets it on a mutation', async () => {
  vi.useFakeTimers({ now: 0 });
  const listed = backend(async () => new Set(['feat/a']));
  const openBranches = () => listed.projectPullRequests.openBranches!(project);
  await openBranches();
  vi.setSystemTime(5_000);
  await openBranches();
  listed.forgeStatusDeps.invalidateProjectPrStatus('p', ['feat/a']);
  await openBranches();
  expect(listed.openPullHeads).toHaveBeenCalledTimes(1);
  vi.setSystemTime(11_000);
  await openBranches();
  expect(listed.openPullHeads).toHaveBeenCalledTimes(2);
  vi.setSystemTime(12_000);
  await openBranches();
  expect(listed.openPullHeads).toHaveBeenCalledTimes(2);
  await listed.projectPullRequests.invalidate!(project);
  await openBranches();
  expect(listed.openPullHeads).toHaveBeenCalledTimes(3);
});

// QA monitoring lists every open pull request every two minutes. It used to
// read each one's status at a viewer's cadence, so every pass went back to
// GitHub for every pull request, and its calls were indistinguishable from the
// sweep's and the viewers' in the report.
it('reads a monitored pull request again only when its head moves, and says who asked', async () => {
  vi.useFakeTimers({ now: 0, toFake: ['Date'] });
  const server = createServer((_request, response) => response.end('{}'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const observed: ExternalObservation[] = [];
  const observer = new ExternalCallObserver((call) => observed.push(call));
  observer.setActive(true);
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/repos/team/site/pulls`;
    const tracked = trackGitHubFetch(
      createGitHubRateBudget({ now: () => 0 }),
      'repository-status',
      fetch,
    );
    let head = 'aaa';
    const prStatusForBranch = vi.fn(async (): Promise<PullRequestStatus> => {
      await (await tracked(url)).text();
      return {
        number: 7,
        title: 'Feature',
        url: 'https://github.com/team/site/pull/7',
        phase: 'open',
        headSha: head,
        pipeline: 'success',
        mergeable: true,
        checks: { completed: 1, total: 1, failed: 0, pending: 0, successful: 1 },
      };
    });
    const githubForge = {
      mintProjectToken: async () => 'token',
      discover: async () => ({
        pulls: [{ number: 7, branch: 'feat/a', sha: head, fork: false }],
        runs: [],
        nextPage: null,
      }),
      repositoryPrService: () => ({ prStatusForBranch }),
    };
    const eventStore = {
      forgeConnections: { get: vi.fn(async () => undefined) },
      repairs: { invalidateObservation: vi.fn(async () => undefined), incidents: async () => [] },
    } as unknown as EventStore;
    const forge = githubForge as unknown as Parameters<
      typeof createEmbeddedRepositoryPullRequests
    >[1];
    const { readProjectStatus, projectPullRequests } = createEmbeddedRepositoryPullRequests(
      eventStore,
      forge,
    );
    const { repairDiscovery } = createEmbeddedRepositoryAnalysisBindings({
      eventStore,
      githubForge: forge,
      githubQAAnalysis: vi.fn() as never,
      githubQAMetrics: vi.fn() as never,
      readProjectStatus,
      projectPullRequests,
    });
    for (let pass = 0; pass < 4; pass += 1) {
      vi.setSystemTime(pass * 120_000);
      expect((await repairDiscovery!(project, 1)).statuses).toHaveLength(1);
    }
    expect(prStatusForBranch).toHaveBeenCalledTimes(1);
    head = 'bbb';
    vi.setSystemTime(480_000);
    expect((await repairDiscovery!(project, 1)).statuses[0]?.status.headSha).toBe('bbb');
    expect(prStatusForBranch).toHaveBeenCalledTimes(2);
    expect(new Set(observed.map((call) => call.cause))).toEqual(
      new Set(['github:repository-status:qa-monitoring']),
    );
  } finally {
    observer.setActive(false);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// The sweep resolves every session's pull requests with the default branch.
// GitHub never answers the repository resource with 304, so kept for a minute
// it cost a charged request per project each minute.
it('keeps the default branch an hour, retries a failure and reads fresh on request', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(0);
  const defaultBranch = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('offline'));
  defaultBranch.mockResolvedValue('main');
  const githubForge = {
    mintProjectToken: async () => 'token',
    repositoryOperations: () => ({ defaultBranch }),
  };
  const { projectPullRequests } = createEmbeddedRepositoryPullRequests(
    { forgeConnections: { get: vi.fn() } } as unknown as EventStore,
    githubForge as unknown as Parameters<typeof createEmbeddedRepositoryPullRequests>[1],
  );
  const read = (options?: { fresh?: boolean }) =>
    projectPullRequests.defaultBranch!(project, options);
  await expect(read()).rejects.toThrow('offline');
  vi.setSystemTime(5_000);
  expect(await read()).toBe('main');
  vi.setSystemTime(5_000 + 59 * 60_000);
  expect(await read()).toBe('main');
  expect(defaultBranch).toHaveBeenCalledTimes(2);
  // A failed fresh read leaves the kept answer.
  defaultBranch.mockRejectedValueOnce(new Error('offline'));
  await expect(read({ fresh: true })).rejects.toThrow('offline');
  expect(await read()).toBe('main');
  defaultBranch.mockResolvedValue('trunk');
  expect(await read({ fresh: true })).toBe('trunk');
  // A fresh answer serves the next ordinary read.
  expect(await read()).toBe('trunk');
  expect(defaultBranch).toHaveBeenCalledTimes(4);
  vi.setSystemTime(5_000 + 59 * 60_000 + 60 * 60_000);
  await read();
  expect(defaultBranch).toHaveBeenCalledTimes(5);
});
