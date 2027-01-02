import { EventStore } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ManagedDevServerManager } from './managed-dev-server-manager.js';
import { PAUSED_DETAIL } from './managed-dev-server-options.js';

let ctx: TestDb;
let store: EventStore;
let manager: ManagedDevServerManager;
let instanceId: string;
const stop = vi.fn(async () => undefined);

beforeAll(async () => {
  ctx = await createTestDb();
  store = new EventStore(ctx.db);
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await truncateAll(ctx.db);
  vi.clearAllMocks();
  await store.upsertProject({
    id: 'p1',
    owner: 'local',
    repo: 'shop',
    containerName: 'shop',
    state: 'active',
  });
  await store.createSession({ sessionId: 's1', projectId: 'p1', worktree: '/wt', model: 'test' });
  manager = new ManagedDevServerManager({
    store,
    runtime: {
      stopManagedServer: stop,
      managedServerStatus: async () => ({ alive: true, exitCode: null }),
      listListeningProcesses: async () => [],
    } as never,
    canSupervise: () => false,
    networkPorts: [8100],
    sandboxWorktree: (_project, worktree) => worktree,
  });
  const entry = await manager.add('s1', { name: 'Shop', command: 'npm run dev' });
  const instance = await store.managedDevServers.ensureInstance({
    serverId: entry.id,
    sessionId: 's1',
    sandboxPorts: [41_000],
  });
  instanceId = instance.id;
  await store.managedDevServers.updateInstance(instanceId, {
    desired: 'running',
    state: 'running',
    localAccess: true,
  });
});
afterEach(async () => manager.close());

const instance = async () => (await store.managedDevServers.getInstance(instanceId))!;

it('marks a paused server, and only that stop, for the next visit', async () => {
  expect(await manager.pause(await instance())).toBe(true);
  expect(stop).toHaveBeenCalledOnce();
  expect(await instance()).toMatchObject({
    desired: 'stopped',
    state: 'stopped',
    detail: PAUSED_DETAIL,
    localAccess: true,
  });
  // Someone asked for it to be off: a visitor must not bring it back.
  await manager.stop('s1', 'Shop');
  expect((await instance()).detail).toBeNull();
});

it('leaves it running when the process could not be stopped', async () => {
  stop.mockRejectedValueOnce(new Error('Docker unavailable'));
  await expect(manager.pause(await instance())).rejects.toThrow('Docker unavailable');
  expect((await instance()).desired).toBe('running');
});

it('does nothing to a server that stopped meanwhile', async () => {
  const seen = await instance();
  await manager.stop('s1', 'Shop');
  stop.mockClear();
  expect(await manager.pause(seen)).toBe(false);
  expect(stop).not.toHaveBeenCalled();
});

// Otherwise the next visit would start it in the sandbox of someone who was removed.
it.each(['stopped', 'crashed'] as const)(
  'takes a %s server of a removed person out of reach of visits',
  async (state) => {
    await store.managedDevServers.updateInstance(instanceId, {
      lastRunUserId: 'lena',
      desired: 'stopped',
      state,
      detail: PAUSED_DETAIL,
    });
    await manager.stopForPerson('p1', 'someone-else');
    expect(await instance()).toMatchObject({ state, detail: PAUSED_DETAIL });
    await manager.stopForPerson('p1', 'lena');
    expect(await instance()).toMatchObject({ state: 'stopped', detail: null });
  },
);
