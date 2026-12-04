import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import type { AgentLoginPublic, AgentLoginService } from './agent-login.js';
import { registerProviderConnectionRoutes } from './provider-connection-routes.js';
import { legacyAdministratorId } from './view-state-routes.js';

// Several accounts per person (ADR 0023 §3a), against the real store: every
// route acts only on the asking person's own accounts.

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await truncateAll(db.db);
  await db.db
    .insertInto('users')
    .values([
      { id: legacyAdministratorId, role: 'administrator', status: 'active' },
      { id: 'lena', role: 'member', status: 'active' },
      { id: 'mia', role: 'member', status: 'active' },
    ])
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
});

function harness() {
  const login: AgentLoginPublic = {
    sessionId: 's1',
    provider: 'claude',
    status: 'ready',
    verificationUri: null,
    userCode: null,
    needsCode: true,
    configured: false,
    message: null,
  };
  const agentLogin = {
    start: vi.fn(async () => login),
    get: vi.fn(async () => login),
    submitCode: vi.fn(async () => login),
    close: () => undefined,
  } satisfies AgentLoginService;
  const persisted: Array<[string, string, string | null | undefined]> = [];
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  registerProviderConnectionRoutes(app, {
    store: db.store,
    agentLogin,
    administratorAccounts: {
      owns: (userId: string) => userId === legacyAdministratorId,
      status: async () => [],
    } as never,
    listOpenCodeModels: async () => [],
    persist: async (userId, provider, write, connectionId) => {
      persisted.push([userId, provider, connectionId]);
      await write();
    },
  });
  return { app, agentLogin, persisted };
}

const as = (
  app: FastifyInstance,
  user: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
) => app.inject({ method, url, headers: { 'x-test-user': user }, ...(payload ? { payload } : {}) });

type Listed = {
  connections: Array<{ id?: string; provider: string; label: string | null; isDefault: boolean }>;
};

it('adds, renames, chooses and removes accounts of the asking person only', async () => {
  const { app, agentLogin, persisted } = harness();
  const accounts = db.store.userProviderConnections;
  const pro = await accounts.add('lena', 'claude', { credential: 'pro', label: 'Pro' });
  const max = await accounts.add('lena', 'claude', { credential: 'max', label: 'Max 20x' });
  const mias = await accounts.add('mia', 'claude', { credential: 'mia' });

  // "Connect" on a provider adds another account rather than replacing one.
  await as(app, 'lena', 'POST', '/me/provider-connections/claude/login', { account: 'add' });
  expect(agentLogin.start).toHaveBeenLastCalledWith('claude', 'lena', { kind: 'add' });
  await as(app, 'lena', 'POST', '/me/provider-connections/claude/login', { account: max });
  expect(agentLogin.start).toHaveBeenLastCalledWith('claude', 'lena', {
    kind: 'replace',
    connectionId: max,
  });
  // Signing in someone else's account again is not hers to start.
  expect(
    (await as(app, 'lena', 'POST', '/me/provider-connections/claude/login', { account: mias }))
      .statusCode,
  ).toBe(404);

  const listed = (await as(app, 'lena', 'GET', '/me/provider-connections')).json<Listed>();
  expect(listed.connections.map((c) => [c.id, c.label, c.isDefault])).toEqual([
    [pro, 'Pro', true],
    [max, 'Max 20x', false],
  ]);
  expect(JSON.stringify(listed)).not.toMatch(/"pro"|"max"|"mia"/u);

  expect(
    (
      await as(app, 'lena', 'PUT', '/me/provider-connections/claude/default', {
        connectionId: mias,
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (await as(app, 'lena', 'PUT', '/me/provider-connections/claude/default', { connectionId: max }))
      .statusCode,
  ).toBe(204);
  expect((await accounts.get('lena', 'claude'))?.id).toBe(max);
  // A member always has a default once they have an account.
  expect(
    (
      await as(app, 'lena', 'PUT', '/me/provider-connections/claude/default', {
        connectionId: null,
      })
    ).statusCode,
  ).toBe(400);

  expect(
    (await as(app, 'lena', 'PATCH', `/me/provider-connections/accounts/${pro}`, { label: 'Work' }))
      .statusCode,
  ).toBe(204);
  expect((await accounts.getById(pro))?.label).toBe('Work');
  expect(
    (await as(app, 'lena', 'PATCH', `/me/provider-connections/accounts/${mias}`, { label: 'x' }))
      .statusCode,
  ).toBe(404);

  expect(
    (await as(app, 'lena', 'DELETE', `/me/provider-connections/accounts/${mias}`)).statusCode,
  ).toBe(404);
  expect(await accounts.getById(mias)).toBeDefined();
  expect(
    (await as(app, 'lena', 'DELETE', `/me/provider-connections/accounts/${max}`)).statusCode,
  ).toBe(204);
  // Removing the default leaves her the other account as default.
  expect((await accounts.get('lena', 'claude'))?.id).toBe(pro);
  // The removal ran in her queue and named the account, so only its refresher goes.
  expect(persisted).toContainEqual(['lena', 'claude', max]);
});

it("keeps the administrator's instance login as their default until they choose otherwise", async () => {
  const { app } = harness();
  const accounts = db.store.userProviderConnections;
  const extra = await accounts.add(legacyAdministratorId, 'claude', { credential: 'x' }, 'never');
  expect(
    (
      await as(app, legacyAdministratorId, 'PUT', '/me/provider-connections/claude/default', {
        connectionId: extra,
      })
    ).statusCode,
  ).toBe(204);
  expect((await accounts.get(legacyAdministratorId, 'claude'))?.id).toBe(extra);
  expect(
    (
      await as(app, legacyAdministratorId, 'PUT', '/me/provider-connections/claude/default', {
        connectionId: null,
      })
    ).statusCode,
  ).toBe(204);
  expect(await accounts.get(legacyAdministratorId, 'claude')).toBeUndefined();
  // Removing their only extra account does not make anything else their default.
  await accounts.setDefault(legacyAdministratorId, 'claude', extra);
  await as(app, legacyAdministratorId, 'DELETE', `/me/provider-connections/accounts/${extra}`);
  expect(await accounts.get(legacyAdministratorId, 'claude')).toBeUndefined();
});
