import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListeningProcess } from './listening-ports.js';
import { MANAGED_LISTING_REUSE_MS } from './managed-dev-server-listings.js';
import {
  ManagedDevServerManager,
  type ManagedDevServerRuntime,
} from './managed-dev-server-manager.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => ctx.close());

const start = Date.parse('2026-10-05T10:00:00Z');
let now: number;
let listeners: ListeningProcess[];
let alive: boolean;
let instanceId: string;
let manager: ManagedDevServerManager;
const scans = vi.fn<ManagedDevServerRuntime['listListeningProcesses']>(async () => [...listeners]);

beforeEach(async () => {
  now = start;
  listeners = [];
  alive = false;
  await truncateAll(ctx.db);
  await ctx.store.upsertProject({
    id: 'p1',
    owner: 'local',
    repo: 'demo',
    containerName: 'sandbox',
    state: 'active',
  });
  await ctx.store.createSession({
    sessionId: 's1',
    worktree: '/clone/s1',
    model: 'm',
    projectId: 'p1',
  });
  manager = new ManagedDevServerManager({
    store: ctx.store,
    runtime: {
      startManagedServer: async (_project, input) => {
        alive = true;
        instanceId = input.instanceId;
        listeners = [
          {
            port: Number(input.env.PORT),
            bind: 'any',
            pid: 1,
            cwd: '/work',
            command: 'node',
            instanceId,
            sessionId: 's1',
          },
        ];
        return { ok: true };
      },
      stopManagedServer: async () => {
        alive = false;
        listeners = [];
      },
      managedServerStatus: async () => ({ alive, exitCode: alive ? null : 1 }),
      managedServerLogs: async () => '',
      listListeningProcesses: scans,
    },
    networkPorts: [8100],
    sandboxWorktree: (_project, worktree) => worktree,
    now: () => now,
  });
  await manager.add('s1', { name: 'Demo', command: 'npm run dev' });
  await manager.start('s1', 'Demo', 'agent');
  now += 2_000;
  await manager.tick(true);
  expect(await state()).toBe('running');
  scans.mockClear();
});
afterEach(() => manager.close());

const state = async () => (await manager.view('s1'))[0]!.instance!.state;
const crash = () => {
  alive = false;
  listeners = [];
};

describe('supervision between scans of a healthy server', () => {
  // Without this every other test here passes while the Server scans on each pass.
  it('is what the periodic pass asks for', async () => {
    const timers = vi.spyOn(globalThis, 'setInterval');
    const periodic = new ManagedDevServerManager({
      store: ctx.store,
      runtime: {} as ManagedDevServerRuntime,
      networkPorts: [],
      sandboxWorktree: (_project, worktree) => worktree,
    });
    try {
      const tick = vi.spyOn(periodic, 'tick').mockResolvedValue();
      const pass = timers.mock.calls.at(-1)![0] as () => void;
      pass();
      expect(tick).toHaveBeenCalledExactlyOnceWith(true);
    } finally {
      await periodic.close();
      timers.mockRestore();
    }
  });

  it('scans once per interval instead of on every pass', async () => {
    for (let pass = 0; pass < 15; pass++) {
      now += 2_000;
      await manager.tick(true);
      // Evidence lapsing between scans would put sandbox maintenance off for good.
      expect(manager.hasUnverifiedServers('p1')).toBe(false);
    }
    expect(scans).toHaveBeenCalledTimes(30_000 / MANAGED_LISTING_REUSE_MS);
  });

  it('notices a crash on the next pass once the watcher reports a change', async () => {
    crash();
    // Every scan the watcher triggers arrives here, an empty one included.
    await manager.sweepOrphans((await ctx.store.getProject('p1'))!, []);
    now += 2_000;
    await manager.tick(true);
    expect(await state()).toBe('crashed');
  });

  it('notices a crash without a watcher once the scan is too old', async () => {
    crash();
    now += MANAGED_LISTING_REUSE_MS;
    await manager.tick(true);
    expect(await state()).toBe('crashed');
  });

  it('does not extend liveness evidence past the scan it came from', async () => {
    now += MANAGED_LISTING_REUSE_MS - 1;
    await manager.tick(true);
    expect(scans).not.toHaveBeenCalled();
    now += 6_002;
    expect(manager.hasVerifiedInstance(instanceId)).toBe(false);
  });

  it('does not take a scan from before a restart as proof of the new run', async () => {
    now += 1_000;
    await manager.restart('s1', 'Demo', 'agent');
    listeners = [];
    scans.mockClear();
    await manager.tick(true);
    expect(scans).toHaveBeenCalled();
    expect(await state()).toBe('starting');
  });
});
