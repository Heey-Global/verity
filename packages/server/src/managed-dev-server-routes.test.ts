import { EventEmitter } from 'node:events';
import { legacyAdministratorId } from './view-state-routes.js';
import type { Server } from 'node:http';
import Fastify, { type FastifyInstance } from 'fastify';
import type { EventStore } from '@verity/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GhTokenCapabilityRegistry } from './github-token-broker.js';
import { markInternalConnections } from './internal-listener.js';
import {
  ManagedDevServerError,
  type ManagedDevServerManager,
  type ManagedServerView,
} from './managed-dev-server-manager.js';
import {
  describeForAgent,
  registerManagedDevServerAgentRoute,
  registerManagedDevServerRoutes,
} from './managed-dev-server-routes.js';
import type { PreviewLifecycle } from './preview-lifecycle.js';
import { MANAGED_PLAINTEXT_AUTHORITY_PREFIX } from './managed-dev-server-secrets.js';

const SANDBOX_USER = '00000000-0000-4000-8000-000000000001';

const binding = {
  projectId: 'p1',
  userId: SANDBOX_USER,
  projectDefault: true,
  containerGeneration: 'g1',
  owner: 'o',
  repo: 'r',
};
const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function view(
  instance: Partial<NonNullable<ManagedServerView['instance']>> | null,
): ManagedServerView {
  return {
    id: 'srv',
    name: 'Curtis Demo',
    command: 'node server.mjs --port {port}',
    workdir: '.',
    approved: true,
    secretBindings: [],
    accessSwitches: true,
    instance:
      instance === null
        ? null
        : {
            id: 'inst',
            localShareId: 'local-share',
            localOn: true,
            sessionId: 's1',
            state: 'running',
            desired: 'running',
            detail: null,
            url: null,
            awaitingApproval: false,
            restartToApply: false,
            startedAt: null,
            sandboxPort: 41000,
            ...instance,
          },
    elsewhere: [],
  };
}

function agentApp(
  manager: Partial<ManagedDevServerManager>,
  internal = true,
  hiddenAliases: string[] = [],
  owner = 'other',
  retired: string[] = [],
  startGroup?: PreviewLifecycle['startGroup'],
) {
  const app = Fastify();
  apps.push(app);
  if (internal) {
    const connections = new EventEmitter();
    markInternalConnections(connections as unknown as Server, binding);
    app.addHook('onRequest', async (request) => {
      connections.emit('connection', request.raw.socket);
    });
  }
  registerManagedDevServerAgentRoute(app, {
    manager: manager as ManagedDevServerManager,
    startGroup,
    capabilities: {
      resolve: async (token: string) => (token === 'good' ? binding : undefined),
    } as unknown as GhTokenCapabilityRegistry,
    eventStore: {
      listRunningTurns: async () => [],
      safeSecrets: {
        hiddenPrivateNames: async (_projectId: string, personId: string | null) => [
          ...retired,
          ...(personId === owner ? [] : hiddenAliases),
        ],
      },
      getSession: async (id: string) =>
        id === 's1' ? { projectId: 'p1' } : id === 'foreign' ? { projectId: 'p2' } : undefined,
    } as unknown as EventStore,
  });
  return app;
}

const post = (app: FastifyInstance, payload: unknown, token = 'good') =>
  app.inject({
    method: 'POST',
    url: '/internal/dev-servers',
    headers: { authorization: `Bearer ${token}` },
    payload: payload as Record<string, unknown>,
  });

describe('verity-dev-server broker route', () => {
  // The capability binds the sandbox to its project; a wrong token or a request
  // from outside the project socket must not reach the manager at all.
  it('rejects a bad capability and a connection outside the project socket', async () => {
    const start = vi.fn();
    expect(
      (await post(agentApp({ start }), { action: 'start', sessionId: 's1', name: 'x' }, 'bad'))
        .statusCode,
    ).toBe(401);
    expect(
      (await post(agentApp({ start }, false), { action: 'start', sessionId: 's1', name: 'x' }))
        .statusCode,
    ).toBe(401);
    expect(start).not.toHaveBeenCalled();
  });

  // The website gets the address of its paused API; started alone it would call a dead port.
  it.each(['start', 'restart'] as const)(
    'brings back what was paused beside a server on %s',
    async (action) => {
      const group = vi.fn();
      const act = vi.fn(async () => view({ state: 'starting' }));
      const app = agentApp(
        { status: async () => view(null), [action]: act },
        true,
        [],
        'other',
        [],
        async (sessionId, serverId, start) => {
          expect(act).not.toHaveBeenCalled();
          group(sessionId, serverId);
          return start();
        },
      );
      const response = await post(app, { action, sessionId: 's1', name: 'Demo' });
      expect(response.statusCode).toBe(200);
      // By id: the name would make the server count as its own neighbour.
      expect(group).toHaveBeenCalledWith('s1', view(null).id);
      expect(act).toHaveBeenCalledOnce();
    },
  );

  // The session id is attribution only. One project's sandbox must not drive
  // servers of another project's session.
  it('refuses a session of another project', async () => {
    const start = vi.fn();
    const response = await post(agentApp({ start }), {
      action: 'start',
      sessionId: 'foreign',
      name: 'x',
    });
    expect(response.statusCode).toBe(404);
    expect(start).not.toHaveBeenCalled();
  });

  it.each(['other', SANDBOX_USER])(
    'omits private mappings from a personless agent list (owner %s)',
    async (owner) => {
      const current = view({ state: 'running' });
      const app = agentApp(
        {
          view: async () => [
            {
              ...current,
              secretBindings: [
                { env: 'PERSONAL', secretAlias: 'PRIVATE_TOKEN' },
                { env: 'TEAM', secretAlias: 'TEAM_TOKEN' },
              ],
            },
          ],
        },
        true,
        ['PRIVATE_TOKEN'],
        owner,
      );
      const result = await post(app, { action: 'list', sessionId: 's1' });
      expect(result.statusCode).toBe(200);
      expect(result.body).not.toContain('PRIVATE_TOKEN');
      expect(result.body).toContain('TEAM_TOKEN');
    },
  );

  it('omits a deleted personal alias from agent listings', async () => {
    const result = await post(
      agentApp(
        {
          view: async () => [
            {
              ...view({ state: 'running' }),
              secretBindings: [{ env: 'TOKEN', secretAlias: 'DELETED' }],
            },
          ],
        },
        true,
        [],
        'other',
        ['DELETED'],
      ),
      { action: 'list', sessionId: 's1' },
    );
    expect(result.statusCode).toBe(200);
    expect(result.body).not.toContain('DELETED');
  });

  it('starts as the agent, never as the operator', async () => {
    const start = vi.fn(async () => view({ state: 'starting' }));
    const response = await post(agentApp({ start }), {
      action: 'start',
      sessionId: 's1',
      name: 'Curtis Demo',
    });
    expect(response.json()).toEqual({ server: 'Curtis Demo: starting' });
    expect(start).toHaveBeenCalledWith('s1', 'Curtis Demo', 'agent', { person: binding.userId });
  });

  it('turns manager errors into their status codes', async () => {
    const add = vi.fn(async () => {
      throw new ManagedDevServerError('a server named like "Web" already exists', 409);
    });
    const response = await post(agentApp({ add }), {
      action: 'add',
      sessionId: 's1',
      name: 'Web',
      command: 'vite',
    });
    expect(response.statusCode).toBe(409);
    expect(
      (await post(agentApp({ add }), { action: 'add', sessionId: 's1', name: 'Web' })).statusCode,
    ).toBe(400);
  });
});

describe('agent status line', () => {
  // The agent repeats this to the operator; it names the network address or the
  // next step, never a port inside the sandbox.
  it('reports address, pending approval, or crash with a log hint', () => {
    expect(describeForAgent(view({ url: 'http://verity.local:8104' }))).toBe(
      'Curtis Demo: running at http://verity.local:8104',
    );
    expect(describeForAgent(view({ url: 'http://localhost:8104' }))).toBe(
      'Curtis Demo: running on port 8104 of the Verity server. Show it to the user as a preview.',
    );
    expect(describeForAgent(view({ awaitingApproval: true }))).toBe(
      'Curtis Demo: running. The user approves its command when they open its preview',
    );
    expect(
      describeForAgent(view({ state: 'crashed', detail: 'The server exited with code 1' })),
    ).toBe(
      'Curtis Demo: crashed. The server exited with code 1 Read the output with: verity-dev-server logs "Curtis Demo"',
    );
    expect(describeForAgent(view(null))).toBe('Curtis Demo: stopped');
  });
});

describe('Preview sheet routes', () => {
  it('starts as the operator and maps an unapproved start to 409', async () => {
    const app = Fastify();
    apps.push(app);
    const start = vi.fn(async () => {
      throw new ManagedDevServerError('Review and approve the command first', 409);
    });
    registerManagedDevServerRoutes(app, {
      manager: { start } as unknown as ManagedDevServerManager,
    });
    const response = await app.inject({
      method: 'POST',
      url: '/sessions/s1/managed-dev-servers/srv/start',
    });
    expect(response.statusCode).toBe(409);
    expect(start).toHaveBeenCalledWith('s1', 'srv', 'operator', {
      local: undefined,
      person: legacyAdministratorId,
    });
  });

  // Opening a website from the card must bring back its paused API too, not only a visit.
  it('starts through the group of the session', async () => {
    const app = Fastify();
    apps.push(app);
    const order: string[] = [];
    registerManagedDevServerRoutes(app, {
      manager: {
        start: async () => {
          order.push('server');
          return {};
        },
      } as unknown as ManagedDevServerManager,
      startGroup: async (sessionId, serverId, start) => {
        order.push(`${sessionId}/${serverId}`);
        return start();
      },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/sessions/s1/managed-dev-servers/srv/start',
    });
    expect(response.statusCode).toBe(200);
    expect(order).toEqual(['s1/srv', 'server']);
  });

  // Shared online alone starts the server without a network address; the route
  // must pass that through rather than drop it.
  it('passes the Local switch state through start and the local route', async () => {
    const app = Fastify();
    apps.push(app);
    const start = vi.fn(async () => view({}));
    const setLocal = vi.fn(async () => view({}));
    registerManagedDevServerRoutes(app, {
      manager: { start, setLocal } as unknown as ManagedDevServerManager,
    });
    await app.inject({
      method: 'POST',
      url: '/sessions/s1/managed-dev-servers/srv/start',
      payload: { local: false },
    });
    expect(start).toHaveBeenCalledWith('s1', 'srv', 'operator', {
      local: false,
      person: legacyAdministratorId,
    });
    const off = await app.inject({
      method: 'POST',
      url: '/sessions/s1/managed-dev-servers/srv/local',
      payload: { on: false },
    });
    expect(off.statusCode).toBe(200);
    expect(setLocal).toHaveBeenCalledWith('s1', 'srv', false, legacyAdministratorId);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/sessions/s1/managed-dev-servers/srv/local',
          payload: {},
        })
      ).statusCode,
    ).toBe(400);
  });

  it('approves only with the command and subdirectory the app showed', async () => {
    const app = Fastify();
    apps.push(app);
    const approve = vi.fn(async () => []);
    registerManagedDevServerRoutes(app, {
      manager: { approve } as unknown as ManagedDevServerManager,
    });
    const url = '/sessions/s1/managed-dev-servers/srv/approve';
    expect((await app.inject({ method: 'POST', url, payload: {} })).statusCode).toBe(400);
    await app.inject({
      method: 'POST',
      url,
      payload: { command: 'node server.mjs', workdir: '.' },
    });
    expect(approve).toHaveBeenCalledWith(
      's1',
      'srv',
      { command: 'node server.mjs', workdir: '.' },
      { local: undefined, approvedBy: legacyAdministratorId },
    );
  });

  // The app offers Allow once and Allow for this session only to a Server that says so.
  it('passes the start card answer on and tells the app which answers it takes', async () => {
    const app = Fastify();
    apps.push(app);
    const approve = vi.fn(async () => [{ id: 'srv' }]);
    const view = vi.fn(async () => [{ id: 'srv' }]);
    registerManagedDevServerRoutes(app, {
      manager: { approve, view } as unknown as ManagedDevServerManager,
    });
    const url = '/sessions/s1/managed-dev-servers/srv/approve';
    const seen = { command: 'node server.mjs', workdir: '.' };
    const answer = await app.inject({ method: 'POST', url, payload: { ...seen, scope: 'once' } });
    expect(answer.json()).toEqual({ servers: [{ id: 'srv', allowOnce: true }] });
    expect(approve).toHaveBeenCalledWith(
      's1',
      'srv',
      seen,
      expect.objectContaining({ scope: 'once' }),
    );
    expect(
      (await app.inject({ method: 'POST', url, payload: { ...seen, scope: 'forever' } }))
        .statusCode,
    ).toBe(400);
    const list = await app.inject({ method: 'GET', url: '/sessions/s1/managed-dev-servers' });
    expect(list.json()).toEqual({ servers: [{ id: 'srv', allowOnce: true }] });
  });
});

it('forwards alias-only registration metadata and rejects accidental value fields', async () => {
  const secretBindings = [{ secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' }];
  const add = vi.fn(async () => ({
    id: 'srv',
    projectId: 'p1',
    name: 'API',
    nameKey: 'API',
    command: 'node server.mjs',
    workdir: '.',
    approved: false,
    approvedBy: null,
    approvedSessions: null,
    secretBindings,
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
  const app = agentApp({ add });
  const body = {
    action: 'add',
    sessionId: 's1',
    name: 'API',
    command: 'node server.mjs',
    secretBindings,
  };
  const response = await post(app, body);
  expect(response.statusCode).toBe(200);
  expect(add).toHaveBeenCalledWith(
    's1',
    {
      name: 'API',
      command: 'node server.mjs',
      workdir: undefined,
      secretBindings,
    },
    binding.userId,
  );
  expect(response.json<{ message: string }>().message).toContain('when they open its preview');
  expect(
    (
      await post(app, {
        ...body,
        secretBindings: [{ ...secretBindings[0], value: 'synthetic-key' }],
      })
    ).statusCode,
  ).toBe(400);
  expect(add).toHaveBeenCalledTimes(1);
});

it('passes the exact displayed secret mapping through Preview approval', async () => {
  const app = Fastify();
  apps.push(app);
  const approve = vi.fn(async () => []);
  registerManagedDevServerRoutes(app, {
    manager: { approve } as unknown as ManagedDevServerManager,
  });
  const seen = {
    command: 'node server.mjs',
    workdir: '.',
    secretBindings: [{ secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' }],
  };
  const response = await app.inject({
    method: 'POST',
    url: '/sessions/s1/managed-dev-servers/srv/approve',
    payload: seen,
  });
  expect(response.statusCode).toBe(200);
  expect(approve).toHaveBeenCalledWith('s1', 'srv', seen, {
    local: undefined,
    approvedBy: legacyAdministratorId,
  });
});

// ADR 0038: the statement reaches the manager, which checks it against the server.
it('forwards a device-signed approval and refuses a malformed one', async () => {
  const app = Fastify();
  apps.push(app);
  const approve = vi.fn(async () => []);
  registerManagedDevServerRoutes(app, {
    manager: { approve } as unknown as ManagedDevServerManager,
  });
  const seen = {
    command: 'node server.mjs',
    workdir: '.',
    secretBindings: [{ secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' }],
  };
  const deviceApproval = {
    statement: {
      v: 1,
      kind: 'dev-server',
      safe: 'a'.repeat(64),
      approvalId: 'AAECAwQFBgcICQoLDA0ODw',
      deviceKeyId: 'c'.repeat(64),
      issuedAt: '2026-12-12T10:00:00Z',
      expiresAt: '2026-12-12T22:00:00Z',
      projectId: 'p1',
      secrets: [
        {
          alias: 'ATTENDEE_API_KEY',
          env: 'API_KEY',
          secretId: 'sec-1',
          version: 1,
          ownerProjectId: 'p1',
          valueSha256: 'b'.repeat(64),
          delivery: 'plaintext',
        },
      ],
      requestSha256: 'd'.repeat(64),
    },
    signature: 'A'.repeat(86),
  };
  const url = '/sessions/s1/managed-dev-servers/srv/approve';
  const sent = await app.inject({ method: 'POST', url, payload: { ...seen, deviceApproval } });
  expect(sent.statusCode).toBe(200);
  expect(approve).toHaveBeenCalledWith('s1', 'srv', seen, {
    local: undefined,
    approvedBy: legacyAdministratorId,
    deviceApproval,
  });
  const malformed = { ...deviceApproval, signature: 'not a signature' };
  expect(
    (await app.inject({ method: 'POST', url, payload: { ...seen, deviceApproval: malformed } }))
      .statusCode,
  ).toBe(400);
  expect(approve).toHaveBeenCalledOnce();
});

it('forwards the displayed provider snapshot and reports stale approval conflicts', async () => {
  const app = Fastify();
  apps.push(app);
  const approve = vi.fn(async () => {
    throw new ManagedDevServerError(
      'The secret provider changed. Refresh and review it again.',
      409,
    );
  });
  registerManagedDevServerRoutes(app, {
    manager: { approve } as unknown as ManagedDevServerManager,
  });
  const seen = {
    command: 'node server.mjs',
    workdir: '.',
    secretBindings: [{ secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' }],
    providerSnapshot: {
      provider: 'doppler',
      project: 'demo',
      config: 'staging',
      authority: 'managed-doppler-v1:' + 'a'.repeat(64),
    },
  };
  const response = await app.inject({
    method: 'POST',
    url: '/sessions/s1/managed-dev-servers/srv/approve',
    payload: seen,
  });
  expect(response.statusCode).toBe(409);
  expect(approve).toHaveBeenCalledWith('s1', 'srv', seen, {
    local: undefined,
    approvedBy: legacyAdministratorId,
  });
  const invalid = await app.inject({
    method: 'POST',
    url: '/sessions/s1/managed-dev-servers/srv/approve',
    payload: { ...seen, providerSnapshot: { ...seen.providerSnapshot, provider: 'unknown' } },
  });
  expect(invalid.statusCode).toBe(400);
  expect(approve).toHaveBeenCalledOnce();
});

// The app showed which secrets the server reads in plaintext only if it says so; an older
// app echoes the authority without having warned, and must not approve it (ADR 0036).
it('approves an authority naming plaintext only with the acknowledgement', async () => {
  const app = Fastify();
  apps.push(app);
  const approve = vi.fn(async () => []);
  registerManagedDevServerRoutes(app, {
    manager: { approve } as unknown as ManagedDevServerManager,
  });
  const seen = {
    command: 'node server.mjs',
    workdir: '.',
    secretBindings: [{ secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' }],
    providerSnapshot: {
      provider: 'doppler',
      project: 'demo',
      config: 'staging',
      authority: MANAGED_PLAINTEXT_AUTHORITY_PREFIX + 'a'.repeat(64),
    },
  };
  const url = '/sessions/s1/managed-dev-servers/srv/approve';
  const older = await app.inject({ method: 'POST', url, payload: seen });
  expect(older.statusCode).toBe(409);
  expect(older.json()).toMatchObject({ code: 'plaintext_update_required' });
  expect(approve).not.toHaveBeenCalled();

  const warned = await app.inject({
    method: 'POST',
    url,
    payload: { ...seen, plaintextAcknowledged: true },
  });
  expect(warned.statusCode).toBe(200);
  expect(approve).toHaveBeenCalledWith('s1', 'srv', seen, {
    local: undefined,
    approvedBy: legacyAdministratorId,
  });
});
