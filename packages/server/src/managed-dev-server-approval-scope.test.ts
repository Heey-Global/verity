import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { MANAGED_APPROVAL_ONCE_MS, type ProjectRecord } from '@verity/store';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { ListeningProcess } from './listening-ports.js';
import type { LocalPreviewShare } from './local-preview-manager.js';
import {
  ManagedDevServerManager,
  type ManagedDevServerRuntime,
  type ManagedLocalShares,
} from './managed-dev-server-manager.js';
import { signedForOnce } from './managed-dev-server-approval-scope.js';

let ctx: TestDb;
let manager: ManagedDevServerManager;
let now = Date.parse('2026-12-23T10:00:00Z');
const listeners: ListeningProcess[] = [];
const started: { instanceId: string; env: Record<string, string> }[] = [];
const shares: LocalPreviewShare[] = [];

beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => ctx.close());

beforeEach(async () => {
  await truncateAll(ctx.db);
  listeners.length = started.length = shares.length = 0;
  now = Date.parse('2026-12-23T10:00:00Z');
  await ctx.store.upsertProject({
    id: 'p1',
    owner: 'local',
    repo: 'demo',
    containerName: 'sandbox',
    state: 'active',
  });
  for (const sessionId of ['s1', 's2'])
    await ctx.store.createSession({
      sessionId,
      worktree: `/clone/${sessionId}`,
      model: 'm',
      projectId: 'p1',
    });
  const alive = new Set<string>();
  const runtime: ManagedDevServerRuntime = {
    startManagedServer: vi.fn<ManagedDevServerRuntime['startManagedServer']>(
      async (_project, input) => {
        started.push(input);
        alive.add(input.instanceId);
        return { ok: true as const };
      },
    ),
    stopManagedServer: vi.fn<ManagedDevServerRuntime['stopManagedServer']>(
      async (_project, instanceId) => {
        alive.delete(instanceId);
        listeners.splice(
          0,
          listeners.length,
          ...listeners.filter((l) => l.instanceId !== instanceId),
        );
      },
    ),
    managedServerStatus: vi.fn<ManagedDevServerRuntime['managedServerStatus']>(
      async (_project, instanceId) => ({
        alive: alive.has(instanceId),
        exitCode: null,
      }),
    ),
    managedServerLogs: vi.fn<ManagedDevServerRuntime['managedServerLogs']>(async () => ''),
    listListeningProcesses: vi.fn<ManagedDevServerRuntime['listListeningProcesses']>(async () => [
      ...listeners,
    ]),
  };
  const ports = new Map<string, number>();
  const local: ManagedLocalShares = {
    create: vi.fn<ManagedLocalShares['create']>(async (sessionId, input) => {
      const share = {
        id: `local-${String(input.networkPort)}`,
        url: `http://verity.local:${String(input.networkPort)}`,
        projectId: 'p1',
        sessionId,
        targetPort: input.targetPort,
        staticPath: null,
        expiresAt: new Date(now + input.ttlSeconds * 1000),
      };
      shares.push(share);
      ports.set(share.id, input.networkPort);
      return share;
    }),
    stop: async (id) => {
      const index = shares.findIndex((share) => share.id === id);
      if (index >= 0) shares.splice(index, 1);
      return index >= 0;
    },
    list: (sessionId) => shares.filter((share) => share.sessionId === sessionId),
    heldPorts: () => new Map(shares.map((share) => [ports.get(share.id)!, share])),
    portOf: (id) => ports.get(id),
  };
  manager = new ManagedDevServerManager({
    store: ctx.store,
    runtime,
    canSupervise: () => true,
    localShares: local,
    networkPorts: [8100, 8101],
    sandboxWorktree: (_project: ProjectRecord, worktree: string) =>
      worktree.replace('/clone', '/work'),
    now: () => now,
  });
  await manager.add('s1', { name: 'Demo', command: 'node server.mjs' });
});

afterEach(() => manager.close());

const seen = { command: 'node server.mjs', workdir: '.' };

async function run(sessionId: string, restart = false) {
  if (restart) await manager.restart(sessionId, 'Demo', 'operator', 'owner');
  else await manager.start(sessionId, 'Demo', 'operator');
  const instanceId = started.at(-1)!.instanceId;
  listeners.push({
    port: Number(started.at(-1)!.env.PORT),
    bind: 'any',
    pid: 1,
    cwd: '/work',
    command: 'node',
    instanceId,
    sessionId,
  });
  await manager.tick();
}

// "Allow once" covers starts for five minutes; what already runs keeps running and published.
it('lets Allow once cover starts for five minutes and then asks again', async () => {
  await manager.approve('s1', 'Demo', seen, { approvedBy: 'owner', scope: 'once' });
  await run('s1');
  now += MANAGED_APPROVAL_ONCE_MS - 1;
  await run('s1', true);
  now += 1;
  const [view] = await manager.view('s1');
  expect(view).toMatchObject({ approved: false });
  expect(view!.instance).toMatchObject({ awaitingApproval: false });
  expect(view!.instance!.url).not.toBeNull();
  await expect(manager.restart('s1', 'Demo', 'operator', 'owner')).rejects.toThrow(/approve/u);
  await expect(manager.start('s1', 'Demo', 'operator')).rejects.toThrow(/approve/u);
});

it('lets Allow for this session cover only the approving session, without a time limit', async () => {
  await manager.approve('s1', 'Demo', seen, { approvedBy: 'owner', scope: 'session' });
  now += 24 * 3_600_000;
  await run('s1');
  expect((await manager.view('s1'))[0]).toMatchObject({ approved: true });
  expect((await manager.view('s2'))[0]).toMatchObject({ approved: false });
  await expect(manager.start('s2', 'Demo', 'operator')).rejects.toThrow(/approve/u);
});

// An app without these answers sends no scope and keeps the earlier meaning.
it('keeps an unscoped approval valid in every session until the command changes', async () => {
  await manager.approve('s1', 'Demo', seen, { approvedBy: 'owner' });
  now += 24 * 3_600_000;
  await run('s2');
  expect((await manager.view('s1'))[0]).toMatchObject({ approved: true });
});

// The Safe ends a signed approval at its signed end, so Allow once must not sign longer.
it('accepts Allow once only signed for at most five minutes', () => {
  const issuedAt = '2026-12-23T10:00:00Z';
  expect(signedForOnce({ issuedAt, expiresAt: '2026-12-23T10:05:00Z' })).toBe(true);
  expect(signedForOnce({ issuedAt, expiresAt: '2026-12-23T10:05:01Z' })).toBe(false);
  expect(signedForOnce({ issuedAt, expiresAt: '2026-12-23T21:59:00Z' })).toBe(false);
});

// A second session's answer must not take away the first one's.
it("keeps one session's Allow for this session when another answers Allow once", async () => {
  await manager.approve('s1', 'Demo', seen, { approvedBy: 'owner', scope: 'session' });
  await manager.approve('s2', 'Demo', seen, { approvedBy: 'owner', scope: 'once' });
  now += MANAGED_APPROVAL_ONCE_MS;
  expect((await manager.view('s1'))[0]).toMatchObject({ approved: true });
  expect((await manager.view('s2'))[0]).toMatchObject({ approved: false });
  await run('s1');
});
