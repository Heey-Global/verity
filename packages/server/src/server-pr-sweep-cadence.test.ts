import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import {
  branchSvc,
  bus,
  conductor,
  createExistingSession,
  ctx,
} from './server-fixture.test-helper.js';
import {
  createGitHubRateBudget,
  trackGitHubFetch,
  withGitHubReader,
} from './github-rate-budget.js';
import { ExternalCallObserver, type ExternalObservation } from './metrics/external-calls.js';
import { buildServer, type ServerDeps } from './server.js';

// The repair sweep reads the pull requests of every session every 30 s,
// watched or not. Read at a viewer's cadence, each pass asked the forge again
// for every branch, and the sweep spent most of the API quota on sessions
// nobody had open. Without the background mark the cache cannot tell the two
// readers apart, and every test of its cadence still passes.
it('reads unwatched sessions in the background and a viewed branch list as a viewer', async () => {
  await createExistingSession('s1');
  await ctx.store.upsertProject({
    id: 'p1',
    owner: 'team',
    repo: 'app',
    containerName: 'app',
    state: 'active',
  });
  await ctx.store.setSessionProject('s1', 'p1');
  branchSvc.current.mockResolvedValue('feature');
  branchSvc.switchable.mockResolvedValue(['main']);
  branchSvc.sessionBranches.mockResolvedValue(['feature']);
  const status = vi.fn().mockResolvedValue(null);
  const server = buildServer({
    eventStore: ctx.store,
    bus,
    conductor,
    branches: branchSvc as unknown as NonNullable<ServerDeps['branches']>,
    branchPrStatus: vi.fn(async () => null),
    pullRequestRepairPollMs: 20,
    projectPullRequests: {
      list: vi.fn().mockResolvedValue({ webUrl: '', pulls: [] }),
      status,
      merge: vi.fn().mockResolvedValue(false),
    },
  });
  try {
    await server.ready();
    await vi.waitFor(() =>
      expect(status).toHaveBeenCalledWith(expect.anything(), 'feature', undefined, {
        background: true,
      }),
    );
    // Only the route reads as a viewer; a sweep that did would read open state too.
    expect(status).not.toHaveBeenCalledWith(expect.anything(), 'feature', undefined, {
      background: false,
    });
    status.mockClear();
    await server.inject({ url: '/sessions/s1/branches' });
    expect(status).toHaveBeenCalledWith(expect.anything(), 'feature', undefined, {
      background: false,
    });
  } finally {
    await server.close();
  }
});

// Most sessions have been quiet for days. The sweep read their pull requests
// as often as an active session's; without the dormancy reaching the sweep,
// every cadence test still passes while it keeps doing so.
it('reads the pull requests of a session quiet for days only once a half hour', async () => {
  const dormantTree = await createExistingSession('s1');
  await createExistingSession('s2');
  const runningTree = await createExistingSession('s3');
  await ctx.store.upsertProject({
    id: 'p1',
    owner: 'team',
    repo: 'app',
    containerName: 'app',
    state: 'active',
  });
  await ctx.store.setSessionProject('s1', 'p1');
  await ctx.store.setSessionProject('s2', 'p1');
  await ctx.store.setSessionProject('s3', 'p1');
  for (const sessionId of ['s1', 's3'])
    await ctx.db
      .insertInto('session_event_stats')
      .values({
        session_id: sessionId,
        event_count: 1,
        last_event_seq: 1,
        last_activity_at: new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString(),
        revision: 1,
      })
      .onConflict((oc) =>
        oc.column('session_id').doUpdateSet({
          last_activity_at: new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString(),
        }),
      )
      .execute();
  branchSvc.current.mockResolvedValue('main');
  branchSvc.switchable.mockResolvedValue(['main']);
  branchSvc.sessionBranches.mockImplementation(async (worktree: string) =>
    worktree === dormantTree ? ['quiet'] : worktree === runningTree ? ['ci'] : ['busy'],
  );
  // CI running on a dormant session's pull request keeps it followed: a
  // repair or a ready notification waits for it to finish.
  const status = vi.fn(async (_project: unknown, branch: string) =>
    branch === 'ci'
      ? {
          number: 9,
          url: 'https://github.com/team/app/pull/9',
          title: 'CI',
          phase: 'open' as const,
          pipeline: 'running' as const,
          mergeable: null,
          checks: { completed: 0, total: 1, successful: 0, failed: 0, pending: 1 },
        }
      : null,
  );
  const server = buildServer({
    eventStore: ctx.store,
    bus,
    conductor,
    branches: branchSvc as unknown as NonNullable<ServerDeps['branches']>,
    branchPrStatus: vi.fn(async () => null),
    pullRequestRepairPollMs: 20,
    projectPullRequests: {
      list: vi.fn().mockResolvedValue({ webUrl: '', pulls: [] }),
      status,
      merge: vi.fn().mockResolvedValue(false),
    },
  });
  const readsOf = (head: string) =>
    status.mock.calls.filter(([, branch]) => branch === head).length;
  try {
    await server.ready();
    await vi.waitFor(() => expect(readsOf('busy')).toBeGreaterThanOrEqual(4), { timeout: 5_000 });
    expect(readsOf('quiet')).toBe(1);
    expect(readsOf('ci')).toBeGreaterThanOrEqual(3);
  } finally {
    await server.close();
  }
});

// A dormant session's read that the forge did not answer must not count as
// its half-hourly read: the sweep would leave its rows unknown for half an
// hour instead of trying again with the next pass.
it('reads a dormant session again at once after a failed read', async () => {
  await createExistingSession('s1');
  await ctx.store.upsertProject({
    id: 'p1',
    owner: 'team',
    repo: 'app',
    containerName: 'app',
    state: 'active',
  });
  await ctx.store.setSessionProject('s1', 'p1');
  const quietSince = new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString();
  await ctx.db
    .insertInto('session_event_stats')
    .values({
      session_id: 's1',
      event_count: 1,
      last_event_seq: 1,
      last_activity_at: quietSince,
      revision: 1,
    })
    .onConflict((oc) => oc.column('session_id').doUpdateSet({ last_activity_at: quietSince }))
    .execute();
  branchSvc.current.mockResolvedValue('main');
  branchSvc.switchable.mockResolvedValue(['main']);
  branchSvc.sessionBranches.mockResolvedValue(['quiet']);
  let now = Date.now();
  const open = {
    number: 4,
    url: 'https://github.com/team/app/pull/4',
    title: 'Quiet',
    phase: 'open' as const,
    pipeline: 'success' as const,
    mergeable: true,
    checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
  };
  const status = vi.fn().mockResolvedValue(open);
  const server = buildServer({
    eventStore: ctx.store,
    bus,
    conductor,
    branches: branchSvc as unknown as NonNullable<ServerDeps['branches']>,
    branchPrStatus: vi.fn(async () => null),
    pullRequestRepairPollMs: 20,
    pullRequestCacheNow: () => now,
    projectPullRequests: {
      list: vi.fn().mockResolvedValue({ webUrl: '', pulls: [] }),
      status,
      merge: vi.fn().mockResolvedValue(false),
    },
  });
  try {
    await server.ready();
    await vi.waitFor(() => expect(status).toHaveBeenCalledTimes(1));
    status.mockRejectedValue(new Error('forge unavailable'));
    now += 31 * 60_000;
    await vi.waitFor(() => expect(status.mock.calls.length).toBeGreaterThanOrEqual(3), {
      timeout: 5_000,
    });
  } finally {
    await server.close();
  }
});

// The overview's background reads and a viewer's go through the same status
// reader. Unnamed, a diagnostic report counted the sweep's reads as the
// overview's, and a cadence change for background reads looked like it had
// done nothing.
it('names the background reads of a session apart from a viewer reading its branches', async () => {
  await createExistingSession('s1');
  branchSvc.current.mockResolvedValue('feature');
  branchSvc.switchable.mockResolvedValue(['main']);
  branchSvc.sessionBranches.mockResolvedValue(['feature']);
  const observed: ExternalObservation[] = [];
  const observer = new ExternalCallObserver((call) => observed.push(call));
  const forge = createServer((_request, response) => response.end('[]'));
  await new Promise<void>((resolve) => forge.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(forge.address() as AddressInfo).port}/repos/team/app/pulls`;
  const tracked = trackGitHubFetch(
    createGitHubRateBudget({ now: () => 0 }),
    'repository-status',
    fetch,
  );
  // Names its reads itself, as the embedded status reader does: the
  // background name has to enclose it rather than be replaced by it.
  const branchPrStatus = vi.fn(async () =>
    withGitHubReader('session-overview', async () => {
      await (await tracked(url)).text();
      return null;
    }),
  );
  const serve = (pullRequestRepairPollMs: number) =>
    buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<ServerDeps['branches']>,
      branchPrStatus,
      pullRequestRepairPollMs,
    });
  observer.setActive(true);
  try {
    const sweeping = serve(20);
    try {
      await sweeping.ready();
      await vi.waitFor(() => expect(observed.length).toBeGreaterThan(0));
    } finally {
      await sweeping.close();
    }
    expect(new Set(observed.map((call) => call.cause))).toEqual(
      new Set(['github:repository-status:session-background']),
    );
    // The sweep runs on its interval only, and closing waits for one in
    // flight, so the viewer's calls are the route's alone.
    const viewing = serve(60 * 60_000);
    try {
      await viewing.ready();
      observed.length = 0;
      await viewing.inject({ url: '/sessions/s1/branches' });
      await vi.waitFor(() => expect(observed.length).toBeGreaterThan(0));
    } finally {
      await viewing.close();
    }
    expect(new Set(observed.map((call) => call.cause))).toEqual(
      new Set(['github:repository-status:session-overview']),
    );
  } finally {
    observer.setActive(false);
    await new Promise<void>((resolve) => forge.close(() => resolve()));
  }
});
