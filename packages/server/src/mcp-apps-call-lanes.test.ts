import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerMcpAppsRoutes } from './mcp-apps-routes.js';
import { connectionFingerprint, type McpAppEvent } from './mcp-apps.js';
import { dashboardFixture } from './mcp-apps-fixture.test-helper.js';

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const APP_A = '00000000-0000-4000-8000-00000000000a';
const APP_B = '00000000-0000-4000-8000-00000000000b';

function setup() {
  const fixture = dashboardFixture();
  // An app-only tool the server declares read-only, next to the fixture's write-capable refresh.
  const preview = {
    name: 'preview',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true as boolean },
    _meta: { ui: { visibility: ['app'] } },
  };
  (fixture.tools as Record<string, unknown>[]).push(preview);
  const connection = { id: 'c', url: 'https://mcp.example.com', authorization: 'Bearer a' };
  const card = (appId: string): McpAppEvent => ({
    t: 'mcp_app',
    appId,
    projectId: 'p',
    sessionId: 's',
    turnId: 't',
    connectionId: 'c',
    connectionFingerprint: connectionFingerprint(connection),
    toolName: 'dashboard',
    resourceUri: 'ui://dashboard',
    input: {},
    result: { content: [] },
  });
  const events = [card(APP_A), card(APP_B)];
  let user: string | null = 'user-a';
  let connected = true;
  const authorizeRequest = vi.fn(async () => true);
  // Holds every tools/call until released, so tests can observe waiting calls.
  let gate: Promise<void> = Promise.resolve();
  const callStarted = vi.fn();
  const rpc: typeof fixture.rpc = async (...args) => {
    if (args[1] === 'tools/call') {
      callStarted();
      await gate;
    }
    return fixture.rpc(...args);
  };
  const app = Fastify();
  apps.push(app);
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = user;
  });
  registerMcpAppsRoutes(app, {
    authorizeRequest,
    captureDocumentAccess: () => () => authorizeRequest(),
    resolveConnection: async () => (connected ? connection : undefined),
    getProjectId: async () => 'p',
    getApp: async (_sessionId, appId) => events.findLast((event) => event.appId === appId),
    rpc,
    closeSession: async () => undefined,
  });
  const call = (name: string, appId = APP_A) =>
    app.inject({
      method: 'POST',
      url: `/sessions/s/mcp-apps/${appId}/call`,
      payload: { name, arguments: {} },
    });
  const executed = () => fixture.calls.filter((c) => c.method === 'tools/call').length;
  return {
    call,
    authorizeRequest,
    executed,
    callStarted,
    disconnect: () => {
      connected = false;
    },
    started: () => fixture.calls.filter((c) => c.method === 'tools/list').length,
    hold() {
      let open!: () => void;
      gate = new Promise((resolve) => (open = resolve));
      return open;
    },
    actAs: (id: string | null) => (user = id),
  };
}

describe('MCP Apps calls without a Verity approval', () => {
  // The person acting holds execute rights and the project enabled the connection;
  // an extra approval per click made app forms unusable without adding protection.
  it('runs read-only and write tools the server exposes to the app', async () => {
    const f = setup();
    expect((await f.call('preview')).statusCode).toBe(200);
    expect((await f.call('refresh')).statusCode).toBe(200);
    expect((await f.call('refresh', APP_B)).statusCode).toBe(200);
    expect(f.executed()).toBe(3);
  });

  it('rechecks the caller before every call and runs nothing once access is gone', async () => {
    const f = setup();
    f.authorizeRequest.mockResolvedValueOnce(false);
    expect((await f.call('refresh')).statusCode).toBe(403);
    expect(f.executed()).toBe(0);
    expect((await f.call('refresh')).statusCode).toBe(200);
    expect(f.authorizeRequest).toHaveBeenCalledTimes(2);
  });

  it('withholds the result when the connection is revoked during the call', async () => {
    const f = setup();
    const open = f.hold();
    const response = f.call('refresh');
    try {
      await vi.waitFor(() => expect(f.callStarted).toHaveBeenCalledOnce());
      f.disconnect();
    } finally {
      open();
    }
    expect((await response).statusCode).toBe(404);
    expect(f.executed()).toBe(1);
  });

  it('runs calls without a known account, which the session rights already admitted', async () => {
    const f = setup();
    f.actAs(null);
    expect((await f.call('refresh')).statusCode).toBe(200);
  });
});

describe('MCP Apps call queue', () => {
  it('runs calls of one session one after another', async () => {
    const f = setup();
    const open = f.hold();
    const first = f.call('preview');
    const second = f.call('preview');
    await vi.waitFor(() => expect(f.started()).toBeGreaterThanOrEqual(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The second call waits for the lane rather than reaching the server in parallel.
    expect(f.started()).toBe(1);
    open();
    expect((await first).statusCode).toBe(200);
    expect((await second).statusCode).toBe(200);
    expect(f.executed()).toBe(2);
  });

  it('bounds the number of waiting calls per session', async () => {
    const f = setup();
    const open = f.hold();
    const running = f.call('refresh');
    await vi.waitFor(() => expect(f.started()).toBe(1));
    const waiting = Array.from({ length: 7 }, () => f.call('refresh'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const overflow = await f.call('refresh');
    expect(overflow.statusCode).toBe(409);
    open();
    expect((await running).statusCode).toBe(200);
    expect((await Promise.all(waiting)).map((r) => r.statusCode)).toEqual(Array(7).fill(200));
  });
});
