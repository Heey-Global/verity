import type { EventStore, ProjectRecord } from '@verity/store';
import { afterEach, expect, it, vi } from 'vitest';
import { createEmbeddedRepositoryPullRequests } from './embedded-repositories.js';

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
