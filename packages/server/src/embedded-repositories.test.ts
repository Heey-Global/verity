import type { EventStore, ProjectRecord } from '@verity/store';
import { afterEach, expect, it, vi } from 'vitest';
import { createEmbeddedRepositoryPullRequests } from './embedded-repositories.js';
import type { ForgeDiscoveryPage } from './forge-provider.js';

afterEach(() => vi.useRealTimers());

const project = {
  id: 'p',
  kind: 'github',
  owner: 'team',
  repo: 'site',
  forgeConnectionId: null,
} as ProjectRecord;

const page = (pulls: ForgeDiscoveryPage['pulls'], extra: Partial<ForgeDiscoveryPage> = {}) =>
  ({
    pulls,
    runs: [],
    nextPage: null,
    workflowsSupported: true,
    ...extra,
  }) satisfies ForgeDiscoveryPage;
const pull = (number: number, branch: string, fork = false) => ({
  number,
  branch,
  sha: 'a'.repeat(40),
  fork,
});

function backend(discover: (pageNumber: number) => Promise<ForgeDiscoveryPage>) {
  const connections = { get: vi.fn(async () => undefined) };
  const githubForge = {
    discover: vi.fn((_ref: unknown, n: number) => discover(n)),
    mintProjectToken: async () => 'token',
  };
  const created = createEmbeddedRepositoryPullRequests(
    { forgeConnections: connections } as unknown as EventStore,
    githubForge as unknown as Parameters<typeof createEmbeddedRepositoryPullRequests>[1],
  );
  return { ...created, discover: githubForge.discover, connections };
}

// One listing of a repository's open pull requests replaces a status read of
// every session branch. A listing that misses a pull request would hide it
// from the sweep, so anything short of the whole list reads every branch.
it('lists open pull request branches, and refuses to name a partial list', async () => {
  const listed = backend(async () =>
    page([pull(1, 'feat/a'), pull(2, 'feat/fork', true), pull(3, 'feat/b')]),
  );
  expect(await listed.projectPullRequests.openBranches!(project)).toEqual(
    new Set(['feat/a', 'feat/b']),
  );

  const failed = backend(async () =>
    page([], { errors: [{ category: 'rate', step: 'pulls', checkedAt: '' }] }),
  );
  expect(await failed.projectPullRequests.openBranches!(project)).toBeNull();

  const thrown = backend(async () => {
    throw new Error('offline');
  });
  expect(await thrown.projectPullRequests.openBranches!(project)).toBeNull();

  // A Forgejo instance can cap its pages below 30, so a short page proves nothing.
  expect(
    await listed.projectPullRequests.openBranches!({
      ...project,
      kind: 'forgejo',
      forgeConnectionId: 'forge',
    }),
  ).toBeNull();
  expect(listed.connections.get).not.toHaveBeenCalled();

  const full = Array.from({ length: 30 }, (_, index) => pull(index + 1, `feat/${index}`));
  const truncated = backend(async () => page(full));
  expect(await truncated.projectPullRequests.openBranches!(project)).toBeNull();
  expect(truncated.discover).toHaveBeenCalledTimes(3);
});

// Every session of the repository shares one listing; activity, reported with
// every tool call, may shorten it but must not turn each call into a listing.
it('shares a listing, shortens it on activity and forgets it on a mutation', async () => {
  vi.useFakeTimers({ now: 0 });
  const listed = backend(async () => page([pull(1, 'feat/a')]));
  const openBranches = () => listed.projectPullRequests.openBranches!(project);
  await openBranches();
  vi.setSystemTime(5_000);
  await openBranches();
  listed.forgeStatusDeps.invalidateProjectPrStatus('p', ['feat/a']);
  await openBranches();
  expect(listed.discover).toHaveBeenCalledTimes(1);
  vi.setSystemTime(11_000);
  await openBranches();
  expect(listed.discover).toHaveBeenCalledTimes(2);
  vi.setSystemTime(12_000);
  await openBranches();
  expect(listed.discover).toHaveBeenCalledTimes(2);
  await listed.projectPullRequests.invalidate!(project);
  await openBranches();
  expect(listed.discover).toHaveBeenCalledTimes(3);
});
