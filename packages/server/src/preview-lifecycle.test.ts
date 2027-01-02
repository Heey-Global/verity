import { createServer, request as httpRequest, type Server } from 'node:http';
import { EventStore, type ManagedDevServerInstanceRecord } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalPreviewManager } from './local-preview-manager.js';
import { PAUSED_DETAIL } from './managed-dev-server-options.js';
import { PREVIEW_IDLE_MS, PreviewLifecycle, VISIT_START_LIMIT } from './preview-lifecycle.js';

let ctx: TestDb;
let store: EventStore;
let now: number;
let usage: ReturnType<LocalPreviewManager['usage']>;
let lifecycle: PreviewLifecycle;
let port: number;
const working = vi.fn(async () => [] as never[]);
const links = vi.fn(async () => [] as unknown[]);
const mayRun = vi.fn(async () => true);

async function freePort(): Promise<number> {
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return address.port;
}

const servers = {
  pause: vi.fn(async (instance: ManagedDevServerInstanceRecord) => {
    await store.managedDevServers.updateInstance(instance.id, {
      desired: 'stopped',
      state: 'stopped',
      detail: PAUSED_DETAIL,
    });
    return true;
  }),
  start: vi.fn(async (sessionId: string, serverId: string) => {
    const [instance] = await store.managedDevServers.listInstances({ sessionId, serverId });
    await store.managedDevServers.updateInstance(instance!.id, {
      desired: 'running',
      state: 'starting',
      detail: null,
    });
    return { instance: { state: 'starting' } } as never;
  }),
};
const local = {
  recovered: true,
  beforeListen: undefined as ((port: number) => Promise<void>) | undefined,
  usage: () => usage,
  stop: vi.fn(async () => true),
  heldPorts: () => new Map(),
  connectorAddress: async () => '127.0.0.1',
};
const publicLinks = {
  wakeUrl: undefined as string | undefined,
  followManaged: vi.fn(async () => undefined),
};

const build = () =>
  new PreviewLifecycle({
    store: new Proxy(store, {
      get: (target, key) =>
        key === 'listRunningTurns'
          ? working
          : key === 'listPublicPreviewShares'
            ? links
            : (Reflect.get(target, key) as unknown),
    }),
    servers,
    mayRun,
    local,
    links: publicLinks,
    now: () => now,
    listenHost: '127.0.0.1',
  });

/** A server the user approved for the session, running since `now`. */
async function running(name: string, networkPort: number | null = null, command = 'npm run dev') {
  const server = await store.managedDevServers.create({ projectId: 'p1', name, command });
  await store.managedDevServers.approve(server.id, { command, workdir: '.' });
  const instance = await store.managedDevServers.ensureInstance({
    serverId: server.id,
    sessionId: 's1',
    sandboxPorts: [41_000, 41_001, 41_002],
  });
  if (networkPort !== null)
    await store.managedDevServers.reserveNetworkPort(instance.id, [networkPort], {
      protect: new Set(),
      externallyUsed: new Set(),
    });
  await store.managedDevServers.updateInstance(instance.id, {
    desired: 'running',
    state: 'running',
    lastRunCommand: command,
    lastRunWorkdir: '.',
    startedAt: new Date(now),
    localAccess: true,
  });
  return { serverId: server.id, id: instance.id };
}
const state = async (id: string) => {
  const instance = await store.managedDevServers.getInstance(id);
  return [instance?.state, instance?.detail];
};
const used = (managedInstanceId: string, lastUsedAt: number | undefined, openConnections = 0) => ({
  share: { id: `local-${managedInstanceId}`, sessionId: 's1', staticPath: null } as never,
  managedInstanceId,
  lastUsedAt,
  openConnections,
});

beforeAll(async () => {
  ctx = await createTestDb();
  store = new EventStore(ctx.db);
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await truncateAll(ctx.db);
  vi.clearAllMocks();
  working.mockResolvedValue([]);
  links.mockResolvedValue([]);
  mayRun.mockResolvedValue(true);
  publicLinks.wakeUrl = undefined;
  now = Date.parse('2030-01-01T10:00:00Z');
  usage = [];
  port = await freePort();
  await store.upsertProject({
    id: 'p1',
    owner: 'local',
    repo: 'shop',
    containerName: 'shop',
    state: 'active',
  });
  await store.createSession({ sessionId: 's1', projectId: 'p1', worktree: '/wt', model: 'test' });
  lifecycle = build();
});
afterEach(async () => lifecycle.close());

describe('stopping what nobody uses', () => {
  it('pauses a server 30 minutes after its last use, across a Server restart', async () => {
    const shop = await running('Shop');
    now += PREVIEW_IDLE_MS - 1;
    usage = [used(shop.id, now)];
    await lifecycle.tick();
    await lifecycle.close();
    // The restarted process has no request of its own to go by.
    usage = [];
    lifecycle = build();
    now += PREVIEW_IDLE_MS - 1;
    await lifecycle.tick();
    expect(await state(shop.id)).toEqual(['running', null]);
    now += 1;
    await lifecycle.tick();
    expect(await state(shop.id)).toEqual(['stopped', PAUSED_DETAIL]);
  });

  it('keeps a server with an open socket, and the API behind a used website', async () => {
    const shop = await running('Shop');
    const api = await running('API');
    now += 2 * PREVIEW_IDLE_MS;
    usage = [used(shop.id, undefined, 1)];
    await lifecycle.tick();
    expect(await state(shop.id)).toEqual(['running', null]);
    expect(await state(api.id)).toEqual(['running', null]);
  });

  it('keeps running while a link is live and counts the 30 minutes from its end', async () => {
    const shop = await running('Shop');
    links.mockResolvedValue([
      { state: 'active', expiresAt: new Date(now + 90 * 60_000), managedInstanceId: shop.id },
    ]);
    now += 89 * 60_000;
    await lifecycle.tick();
    links.mockResolvedValue([]);
    now += PREVIEW_IDLE_MS - 1;
    await lifecycle.tick();
    expect(await state(shop.id)).toEqual(['running', null]);
    now += 1;
    await lifecycle.tick();
    expect(await state(shop.id)).toEqual(['stopped', PAUSED_DETAIL]);
  });

  it('leaves servers alone while the agent works or nobody approved them', async () => {
    const shop = await running('Shop');
    now += 2 * PREVIEW_IDLE_MS;
    working.mockResolvedValue([{ sessionId: 's1' }] as never);
    await lifecycle.tick();
    expect(await state(shop.id)).toEqual(['running', null]);

    working.mockResolvedValue([]);
    await store.managedDevServers.update(shop.serverId, { command: 'npm run other' });
    await store.managedDevServers.updateInstance(shop.id, { lastRunCommand: 'npm run other' });
    now += 2 * PREVIEW_IDLE_MS;
    await lifecycle.tick();
    expect(await state(shop.id)).toEqual(['running', null]);
  });

  it('looks after the others when one server cannot be stopped', async () => {
    const stuck = await running('Stuck');
    const shop = await running('Shop', port);
    now += PREVIEW_IDLE_MS;
    servers.pause.mockRejectedValueOnce(new Error('Docker unavailable'));
    await lifecycle.tick();
    expect(await state(stuck.id)).toEqual(['running', null]);
    expect(await state(shop.id)).toEqual(['stopped', PAUSED_DETAIL]);
    expect((await fetch(`http://127.0.0.1:${String(port)}/`)).status).toBe(503);
  });

  it('closes an unused folder that was shown, not one shared from an older app', async () => {
    const folder = (id: string, staticPath: string) => ({
      share: { id, sessionId: 's1', staticPath } as never,
      managedInstanceId: null,
      lastUsedAt: undefined,
      openConnections: 0,
    });
    await store.sessionPreviews.show({
      sessionId: 's1',
      name: 'Drafts',
      kind: 'folder',
      path: 'drafts',
      serverId: null,
      startPage: '/',
    });
    usage = [folder('shown', 'drafts'), folder('older', 'dist')];
    await lifecycle.tick();
    expect(local.stop).not.toHaveBeenCalled();
    now += PREVIEW_IDLE_MS;
    await lifecycle.tick();
    expect(local.stop.mock.calls).toEqual([['shown']]);
  });
});

describe('a visit to a stopped server', () => {
  const paused = async () => {
    const shop = await running('Shop', port);
    now += PREVIEW_IDLE_MS;
    await lifecycle.tick();
    return shop;
  };
  const open = async (init?: RequestInit) =>
    (await fetch(`http://127.0.0.1:${String(port)}/`, init)).text();

  it('starts it on its own address and hands the port back before it is published', async () => {
    const shop = await paused();
    const api = await running('API');
    await servers.pause((await store.managedDevServers.getInstance(api.id))!);
    expect(await open()).toContain('Starting…');
    expect(servers.start.mock.calls.map(([, serverId]) => serverId).sort()).toEqual(
      [shop.serverId, api.serverId].sort(),
    );
    await local.beforeListen!(port);
    const successor = createServer();
    await new Promise<void>((resolve, reject) => {
      successor.once('error', reject);
      successor.listen(port, '127.0.0.1', resolve);
    });
    await new Promise((resolve) => successor.close(resolve));
  });

  it('starts nothing as a person who may no longer run it', async () => {
    const api = await running('API');
    const shop = await running('Shop');
    now += PREVIEW_IDLE_MS;
    await lifecycle.tick();
    await store.managedDevServers.updateInstance(api.id, { lastRunUserId: 'lena' });
    mayRun.mockResolvedValue(false);
    expect(await lifecycle.visit(api.id)).toBe(false);
    expect(mayRun).toHaveBeenCalledWith('lena', 'p1');
    await lifecycle.visit(shop.id);
    expect(servers.start.mock.calls.map(([, serverId]) => serverId)).toEqual([shop.serverId]);
  });

  it('ignores the probes of a tab left open', async () => {
    await paused();
    expect(await open({ headers: { accept: 'text/x-vite-ping' } })).toContain('Currently offline');
    // Dev servers also reconnect by WebSocket, which fetch cannot send.
    const status = await new Promise((resolve, reject) => {
      httpRequest({
        port,
        host: '127.0.0.1',
        headers: { connection: 'Upgrade', upgrade: 'websocket' },
      })
        .on('response', (response) => resolve(response.resume().statusCode))
        .on('error', reject)
        .end();
    });
    expect(status).toBe(503);
    expect(servers.start).not.toHaveBeenCalled();
  });

  it('starts a crashed server at most three times in ten minutes', async () => {
    const shop = await running('Shop', port);
    const crash = () =>
      store.managedDevServers.updateInstance(shop.id, { desired: 'stopped', state: 'crashed' });
    for (let attempt = 0; attempt < VISIT_START_LIMIT; attempt++) {
      await crash();
      expect(await lifecycle.visit(shop.id)).toBe(true);
    }
    await crash();
    expect(await lifecycle.visit(shop.id)).toBe(false);
    now += 10 * 60_000;
    expect(await lifecycle.visit(shop.id)).toBe(true);
  });

  // The waiting page reloads every two seconds; counting those would end in "offline".
  it('counts a slow start once, however often its page reloads', async () => {
    const shop = await paused();
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => (finish = resolve));
    servers.start.mockImplementationOnce(async () => {
      await slow;
      return { instance: { state: 'starting' } } as never;
    });
    expect(await lifecycle.visit(shop.id)).toBe(true);
    const reloads = Array.from({ length: VISIT_START_LIMIT + 1 }, () => lifecycle.visit(shop.id));
    finish();
    expect(await Promise.all(reloads)).not.toContain(false);
    expect(servers.start).toHaveBeenCalledOnce();
  });

  it.each([
    ['it was stopped on request', () => ({ detail: null })],
    ['the command changed since', () => ({ lastRunCommand: 'npm run old' })],
  ])('starts nothing when %s', async (_case, patch) => {
    const shop = await paused();
    await store.managedDevServers.updateInstance(shop.id, patch());
    expect(await lifecycle.visit(shop.id)).toBe(false);
    expect(servers.start).not.toHaveBeenCalled();
  });

  it('starts nothing once Allow once ended', async () => {
    const shop = await paused();
    await store.managedDevServers.approve(shop.serverId, {
      command: 'npm run dev',
      workdir: '.',
      scope: { sessionId: 's1', until: now + 1 },
    });
    now += 2;
    expect(await lifecycle.visit(shop.id)).toBe(false);
    expect(servers.start).not.toHaveBeenCalled();
  });

  it('accepts a visit through a link only with its connector credential', async () => {
    const shop = await paused();
    links.mockResolvedValue([
      {
        state: 'active',
        expiresAt: new Date(now + 60_000),
        managedInstanceId: shop.id,
        connectorToken: 'the-connector-token-of-the-link',
      },
    ]);
    const wake = (token: string) =>
      fetch(publicLinks.wakeUrl!, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
    expect((await wake('some-other-token-of-same-size!!')).status).toBe(401);
    expect(servers.start).not.toHaveBeenCalled();
    expect(await (await wake('the-connector-token-of-the-link')).json()).toEqual({
      starting: true,
    });
    await store.managedDevServers.updateInstance(shop.id, { state: 'running' });
    await vi.waitFor(() => expect(publicLinks.followManaged).toHaveBeenCalledWith(shop.id), 3_000);
  });
});
