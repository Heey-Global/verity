import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ProjectRecord } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import { createEmbeddedSessionStorage } from './embedded-session-storage.js';
import { createGitHubRateBudget, trackGitHubFetch } from './github-rate-budget.js';
import { ExternalCallObserver, type ExternalObservation } from './metrics/external-calls.js';

const captured = vi.hoisted<{ session: unknown; cache: unknown }>(() => ({
  session: undefined,
  cache: undefined,
}));
vi.mock('./session-storage.js', () => ({
  SessionStorage: class {
    constructor(deps: unknown) {
      captured.session = deps;
    }
  },
}));
vi.mock('./runner-cache-storage.js', () => ({
  RunnerCacheStorage: class {
    constructor(deps: unknown) {
      captured.cache = deps;
    }
  },
}));
vi.mock('./session-storage-access.js', () => ({ sessionStorageAccess: () => ({}) }));

type Context = Parameters<typeof createEmbeddedSessionStorage>[0];
function context(): Context {
  return {
    config: {},
    eventStore: {} as Context['eventStore'],
    projectDocker: undefined,
    localNetwork: undefined,
    provisioner: undefined,
    withStorageProjectMutation: async (_id, run) => run(),
    devServers: () => undefined,
    localPreviewManager: undefined,
    preparedWorktreeImages: new Map(),
    defaultProjectImage: 'project:stable',
    maintenanceImages: undefined,
    cachedProjectTokenMint: async () => undefined,
    dataVolumeRoot: undefined,
    readProjectStatus: async () => null,
    log: () => {
      throw new Error('app not created yet');
    },
  };
}
describe('embedded session storage bootstrap', () => {
  it('omits storage when its host roots are unavailable without reading the future app', () => {
    expect(createEmbeddedSessionStorage(context())).toEqual({
      sessionStorage: undefined,
      runnerCacheStorage: undefined,
    });
  });
  it('defers logger access until storage callbacks execute', () => {
    const ctx = context();
    ctx.config = { hostCloneRoot: '/host/clones' };
    ctx.dataVolumeRoot = '/host/data';
    ctx.projectDocker = {} as NonNullable<Context['projectDocker']>;
    ctx.provisioner = { withProjectExclusiveMutation: vi.fn() } as unknown as NonNullable<
      Context['provisioner']
    >;
    createEmbeddedSessionStorage(ctx);
    const info = vi.fn();
    const warn = vi.fn();
    ctx.log = () => ({ info, warn }) as unknown as ReturnType<Context['log']>;
    const session = captured.session as { log: (summary: object) => void };
    const cache = captured.cache as { onFailure: (failure: object) => void };
    const summary = { completed: true };
    const failure = { code: 'runtime-not-idle' };
    session.log(summary);
    cache.onFailure(failure);
    expect(info).toHaveBeenCalledWith(summary, 'session storage pass complete');
    expect(warn).toHaveBeenCalledWith(
      failure,
      'Runner cache maintenance failed; unverified caches retained',
    );
  });

  // Its pull request checks go through the same repository status reader as
  // the overview, QA and the sweep; unnamed, a report cannot tell them apart.
  it('names session storage as the reader of its pull request checks', async () => {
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
      const ctx = context();
      ctx.config = { hostCloneRoot: '/host/clones' };
      ctx.projectDocker = {} as NonNullable<Context['projectDocker']>;
      ctx.provisioner = { withProjectExclusiveMutation: vi.fn() } as unknown as NonNullable<
        Context['provisioner']
      >;
      ctx.readProjectStatus = async () => {
        await (await tracked(url)).text();
        return null;
      };
      createEmbeddedSessionStorage(ctx);
      const session = captured.session as {
        pr: (project: ProjectRecord, branch: string) => Promise<unknown>;
      };
      await session.pr({ id: 'p' } as ProjectRecord, 'feature');
      expect(observed.map((call) => call.cause)).toEqual([
        'github:repository-status:session-storage',
      ]);
    } finally {
      observer.setActive(false);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
