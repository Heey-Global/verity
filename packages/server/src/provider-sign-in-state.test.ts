import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import type { AgentLoginService } from './agent-login.js';
import type { AuditRecorder } from './audit-recorder.js';
import { installManagedProviderAccounts } from './managed-provider-accounts.js';
import { registerProviderConnectionRoutes } from './provider-connection-routes.js';
import { createSignInRecorder } from './provider-sign-in-recorder.js';
import { legacyAdministratorId } from './view-state-routes.js';

// The sign-in state of an account (ADR 0023 §3a) against the real store: what a
// provider said is kept, a managed account turning expired is audited once,
// and both account lists report it.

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
    ])
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
});

function recorder() {
  const audited: Array<Parameters<AuditRecorder['managedAccount']>[0]> = [];
  const errors: unknown[] = [];
  const record = createSignInRecorder({
    store: db.store,
    audit: async (event) => {
      audited.push(event);
    },
    onError: (error) => errors.push(error),
  });
  return { record, audited, errors };
}

const connections = () => db.store.userProviderConnections;
const managedLena = async () => {
  const id = await connections().addManaged(ADMIN, 'claude', { credential: '{}' });
  await connections().assign(id, 'lena', { promotePrevious: () => true, newDefault: 'ifNone' });
  return id;
};
// The recorder writes in the background; its writes are done once both reads agree.
const settled = (id: string, state: 'ok' | 'expired') =>
  vi.waitFor(async () =>
    expect((await connections().status('lena')).find((a) => a.id === id)?.signIn).toBe(state),
  );

// The administrator hears of an expired managed account once, not on every
// refused token while it stays expired.
it('audits a managed account turning expired once', async () => {
  const { record, audited, errors } = recorder();
  const id = await managedLena();
  record(id, 'expired');
  await settled(id, 'expired');
  await vi.waitFor(() => expect(audited).toHaveLength(1));
  record(id, 'expired');
  // Written in the background: give a second audit the time to land.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(audited).toHaveLength(1);
  record(id, 'ok');
  await settled(id, 'ok');
  record(id, 'expired');
  await settled(id, 'expired');
  await vi.waitFor(() => expect(audited).toHaveLength(2));
  expect(audited[0]).toEqual({
    action: 'sign_in_expired',
    connectionId: id,
    provider: 'claude',
    assigneeId: 'lena',
    previousAssigneeId: 'lena',
    initiator: { kind: 'system', trigger: 'sign_in_check' },
  });
  expect(errors).toEqual([]);
});

it("records a person's own account without auditing it", async () => {
  const { record, audited } = recorder();
  const id = await connections().add('lena', 'codex', { credential: '{}' });
  record(id, 'expired');
  await settled(id, 'expired');
  expect(audited).toEqual([]);
});

const loginService: AgentLoginService = {
  start: vi.fn(),
  get: vi.fn(),
  submitCode: vi.fn(),
  close: () => undefined,
};

function routes(): FastifyInstance {
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  installManagedProviderAccounts(
    app,
    { deps: { eventStore: db.store } as never },
    { agentLogin: loginService, accounts: {} as never },
  );
  registerProviderConnectionRoutes(app, {
    store: db.store,
    agentLogin: loginService,
    administratorAccounts: { owns: () => false, status: async () => [] } as never,
    listOpenCodeModels: async () => [],
  });
  return app;
}

it('reports the state to the administrator and to the person it serves', async () => {
  const { record } = recorder();
  const expired = await managedLena();
  const own = await connections().add('lena', 'claude', { credential: '{}' });
  record(expired, 'expired');
  await settled(expired, 'expired');
  const app = routes();

  const managed = await app.inject({
    method: 'GET',
    url: '/managed-provider-accounts',
    headers: { 'x-test-user': ADMIN },
  });
  expect(managed.json<{ accounts: unknown[] }>().accounts).toEqual([
    expect.objectContaining({ id: expired, signIn: 'expired' }),
  ]);

  const mine = await app.inject({
    method: 'GET',
    url: '/me/provider-connections',
    headers: { 'x-test-user': 'lena' },
  });
  const listed = mine.json<{ connections: Array<{ id: string; signIn: string }> }>().connections;
  expect(Object.fromEntries(listed.map((c) => [c.id, c.signIn]))).toEqual({
    [expired]: 'expired',
    [own]: 'ok',
  });
});
