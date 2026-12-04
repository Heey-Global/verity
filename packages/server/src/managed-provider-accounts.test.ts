import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import type { AgentLoginPublic, AgentLoginService } from './agent-login.js';
import type { AuditRecorder } from './audit-recorder.js';
import {
  installManagedProviderAccounts,
  managedProviderAccounts,
} from './managed-provider-accounts.js';
import { legacyAdministratorId } from './view-state-routes.js';

// Managed AI accounts (ADR 0023 §3a) against the real store: only an
// administrator manages them, each change runs in the queue of the person it
// served, and every change is audited without the credential.

const ADMIN = legacyAdministratorId;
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
      { id: ADMIN, role: 'administrator', status: 'active' },
      { id: 'lena', role: 'member', status: 'active', display_name: 'Lena' },
      { id: 'mia', role: 'member', status: 'active' },
      { id: 'gone', role: 'member', status: 'disabled' },
    ])
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
});

function harness() {
  const login = { sessionId: 's1', provider: 'claude' } as AgentLoginPublic;
  const agentLogin = {
    start: vi.fn(async () => login),
    get: vi.fn(async () => login),
    submitCode: vi.fn(async () => login),
    close: () => undefined,
  } satisfies AgentLoginService;
  const persisted: Array<[string, string, string | null | undefined]> = [];
  const audited: Array<Parameters<AuditRecorder['managedAccount']>[0]> = [];
  const accounts = managedProviderAccounts({
    store: db.store,
    persist: async (userId, provider, write, connectionId) => {
      persisted.push([userId, provider, connectionId]);
      await write();
    },
    ownsInstance: (userId) => userId === ADMIN,
    audit: async (event) => {
      audited.push(event);
    },
  });
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  installManagedProviderAccounts(
    app,
    { deps: { eventStore: db.store } as never },
    {
      agentLogin,
      accounts,
    },
  );
  return { app, agentLogin, accounts, persisted, audited };
}

const as = (
  app: FastifyInstance,
  user: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
) => app.inject({ method, url, headers: { 'x-test-user': user }, ...(payload ? { payload } : {}) });

type Listed = {
  accounts: Array<{ id: string; label: string | null; assignee: { id: string } | null }>;
  people: Array<{ id: string; name: string | null }>;
};

it('signs in, assigns, frees and removes a managed account, audited each time', async () => {
  const { app, agentLogin, accounts, persisted, audited } = harness();
  await as(app, ADMIN, 'POST', '/managed-provider-accounts/claude/login');
  expect(agentLogin.start).toHaveBeenLastCalledWith('claude', ADMIN, { kind: 'managed' });
  const id = await accounts.signedIn(ADMIN, 'claude', 'secret-login');
  expect(audited.at(-1)).toMatchObject({ action: 'signed_in', connectionId: id, assigneeId: null });

  const assign = (userId: string | null) =>
    as(app, ADMIN, 'PUT', `/managed-provider-accounts/${id}/assignee`, { userId });
  expect((await assign('gone')).statusCode).toBe(400);
  expect((await assign('lena')).statusCode).toBe(204);
  expect((await db.store.userProviderConnections.get('lena', 'claude'))?.id).toBe(id);
  // The administrator's own turns never fall back to it.
  expect(await db.store.userProviderConnections.get(ADMIN, 'claude')).toBeUndefined();

  expect((await assign('mia')).statusCode).toBe(204);
  // In the queue of the person it served, naming the account, so their
  // refresher for it ends before Mia's projection.
  expect(persisted.at(-1)).toEqual(['lena', 'claude', id]);
  expect(await db.store.userProviderConnections.get('lena', 'claude')).toBeUndefined();
  expect(audited.at(-1)).toMatchObject({
    action: 'assigned',
    assigneeId: 'mia',
    previousAssigneeId: 'lena',
    initiator: { kind: 'user', userId: ADMIN },
  });

  // A new sign-in runs in the holder's queue and keeps the holder.
  await as(app, ADMIN, 'POST', '/managed-provider-accounts/claude/login', { account: id });
  expect(agentLogin.start).toHaveBeenLastCalledWith('claude', ADMIN, {
    kind: 'managed',
    connectionId: id,
  });
  await accounts.signedIn(ADMIN, 'claude', 'renewed', id);
  expect(persisted.at(-1)).toEqual(['mia', 'claude', id]);
  expect((await db.store.userProviderConnections.get('mia', 'claude'))?.credential).toBe('renewed');

  await as(app, ADMIN, 'PATCH', `/managed-provider-accounts/${id}`, { label: 'Max 20x' });
  const listed = (await as(app, ADMIN, 'GET', '/managed-provider-accounts')).json<Listed>();
  expect(listed.accounts).toMatchObject([{ id, label: 'Max 20x', assignee: { id: 'mia' } }]);
  expect(JSON.stringify(listed)).not.toMatch(/secret-login|renewed/u);
  // Whom the account can go to: active people only, a disabled one never offered.
  expect(listed.people).toEqual([
    { id: ADMIN, name: null },
    { id: 'lena', name: 'Lena' },
    { id: 'mia', name: null },
  ]);

  expect((await assign(null)).statusCode).toBe(204);
  expect(audited.at(-1)).toMatchObject({ action: 'unassigned', previousAssigneeId: 'mia' });
  expect((await as(app, ADMIN, 'DELETE', `/managed-provider-accounts/${id}`)).statusCode).toBe(204);
  expect(audited.at(-1)).toMatchObject({ action: 'removed', connectionId: id });
  expect((await assign('lena')).statusCode).toBe(404);
  expect(JSON.stringify(audited)).not.toMatch(/secret-login|renewed/u);
});

it("refuses members, and never treats a person's own account as managed", async () => {
  const { app, agentLogin } = harness();
  const own = await db.store.userProviderConnections.add('lena', 'claude', { credential: 'own' });
  const managed = await db.store.userProviderConnections.addManaged(ADMIN, 'claude', {
    credential: 'm',
  });
  for (const [method, url, payload] of [
    ['GET', '/managed-provider-accounts', undefined],
    ['POST', '/managed-provider-accounts/claude/login', undefined],
    ['PATCH', `/managed-provider-accounts/${managed}`, { label: 'x' }],
    ['PUT', `/managed-provider-accounts/${managed}/assignee`, { userId: 'lena' }],
    ['DELETE', `/managed-provider-accounts/${managed}`, undefined],
  ] as const)
    expect((await as(app, 'lena', method, url, payload)).statusCode).toBe(403);
  expect(agentLogin.start).not.toHaveBeenCalled();
  expect((await db.store.userProviderConnections.getById(managed))?.userId).toBeNull();

  expect(
    (await as(app, ADMIN, 'PUT', `/managed-provider-accounts/${own}/assignee`, { userId: 'mia' }))
      .statusCode,
  ).toBe(404);
  expect((await as(app, ADMIN, 'DELETE', `/managed-provider-accounts/${own}`)).statusCode).toBe(
    404,
  );
  expect(
    (await as(app, ADMIN, 'POST', '/managed-provider-accounts/claude/login', { account: own }))
      .statusCode,
  ).toBe(404);
  expect((await db.store.userProviderConnections.getById(own))?.userId).toBe('lena');
});
