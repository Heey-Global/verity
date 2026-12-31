import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { EventStore, ProjectRecord, SessionRecord } from '@verity/store';
import { expect, it } from 'vitest';
import { createEmbeddedWorktreeStatus } from './embedded-worktrees.js';
import type { PullRequestStatus } from './forge-provider.js';
import { createGitHubRateBudget, trackGitHubFetch } from './github-rate-budget.js';
import { ExternalCallObserver, type ExternalObservation } from './metrics/external-calls.js';

// The session overview reads pull request status through the same repository
// status reader as QA and the sweep. Unnamed, its calls were the largest
// single line of a diagnostic report, and nothing said which code made them.
it('names the session overview as the reader of its pull request status', async () => {
  const server = createServer((_request, response) => response.end('[]'));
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
    const project = { id: 'p', kind: 'github', owner: 'team', repo: 'site' } as ProjectRecord;
    const eventStore = {
      listSessions: async () => [{ worktree: '/w/s', projectId: 'p' } as SessionRecord],
      getProject: async () => project,
    } as unknown as EventStore;
    const read = createEmbeddedWorktreeStatus(
      eventStore,
      async () => {
        await (await tracked(url)).text();
        return null;
      },
      async () => undefined,
    );
    await read('feature', '/w/s');
    expect(observed.map((call) => call.cause)).toEqual([
      'github:repository-status:session-overview',
    ]);
  } finally {
    observer.setActive(false);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// The app can only tell that a branch moved on to its next pull request when the
// status names the branch it was found by.
it('names the branch a pull request status was found by', async () => {
  const project = { id: 'p', kind: 'github', owner: 'team', repo: 'site' } as ProjectRecord;
  const read = createEmbeddedWorktreeStatus(
    {
      listSessions: async () => [{ worktree: '/w/s', projectId: 'p' } as SessionRecord],
      getProject: async () => project,
    } as unknown as EventStore,
    async () => ({ number: 7 }) as PullRequestStatus,
    async () => undefined,
  );
  expect(await read('feature', '/w/s')).toEqual({ number: 7, headRef: 'feature' });
});
