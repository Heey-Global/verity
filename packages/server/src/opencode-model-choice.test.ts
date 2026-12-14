import { InMemoryEventBus } from '@verity/session';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { openCodeAccessFor, openCodeProviderFor } from './opencode-access.js';
import { pairedRoutePolicy } from './paired-route-policy.js';
import { createPersonalProviderCredentials } from './personal-provider-credentials.js';
import { registerProviderConnectionRoutes } from './provider-connection-routes.js';
import { installSharedOpenCode } from './shared-opencode-routes.js';
import { personModelRefusal, resolveTurnAccount } from './turn-sandbox.js';
import { legacyAdministratorId } from './view-state-routes.js';

// Which of an OpenCode provider's models sessions may use, for a person's own
// account and for the shared access. A switched-off model must be gone
// everywhere a session could reach it — the listing, the turn and the model
// check — while a model the provider lists later is on without anyone choosing.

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
      { id: 'mia', role: 'member', status: 'active', display_name: 'Mia' },
    ])
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
});

const CATALOG = 'or/a\nor/b';

function app(): FastifyInstance {
  const server = Fastify();
  server.decorateRequest('localUserId', null);
  server.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  registerProviderConnectionRoutes(server, {
    store: db.store,
    administratorAccounts: { owns: (id: string) => id === ADMIN, status: async () => [] } as never,
    agentLogin: {} as never,
    listOpenCodeModels: async () => CATALOG.split('\n'),
  });
  installSharedOpenCode(
    server,
    { deps: { eventStore: db.store, bus: new InMemoryEventBus() } as never },
    {
      persist: async (_userId, _provider, write) => write(),
      listOpenCodeModels: async () => CATALOG.split('\n'),
    },
  );
  return server;
}

const as = (
  server: FastifyInstance,
  user: string,
  method: 'GET' | 'PUT',
  url: string,
  payload?: object,
) =>
  server.inject({ method, url, headers: { 'x-test-user': user }, ...(payload ? { payload } : {}) });

type Listed = { connections: Array<Record<string, unknown>> };

it("keeps a person's switched-off models out of their sessions, only on their own account", async () => {
  const id = await db.store.userProviderConnections.add('lena', 'opencode', {
    credential: 'sk-lena',
    baseUrl: 'https://own.example/v1',
    models: CATALOG,
  });
  const server = app();
  try {
    const choose = (user: string, disabled: string[]) =>
      as(server, user, 'PUT', `/me/provider-connections/accounts/${id}/models`, { disabled });
    // Someone else's account is not found, however its id was learned.
    expect((await choose('mia', ['or/b'])).statusCode).toBe(404);
    expect((await choose('lena', ['or/b'])).statusCode).toBe(204);

    const listed = (await as(server, 'lena', 'GET', '/me/provider-connections')).json<Listed>();
    expect(listed.connections).toEqual([
      expect.objectContaining({
        id,
        models: ['or/a'],
        catalogModels: ['or/a', 'or/b'],
        disabledModels: ['or/b'],
      }),
    ]);
    expect(await openCodeAccessFor(db.store, 'lena', id)).toMatchObject({ models: 'or/a' });
    const sandbox = { userId: 'lena', projectDefault: false };
    expect(
      await resolveTurnAccount(db.store, sandbox, 'opencode', 's1', `verity-${id}/or/b`),
    ).toMatchObject({ refusal: expect.any(String) });
    expect(
      await resolveTurnAccount(db.store, sandbox, 'opencode', 's1', `verity-${id}/or/a`),
    ).toEqual({ openCodeConnectionId: id });

    // A later discovery keeps the choice and turns the new model on.
    const current = await db.store.userProviderConnections.getById(id);
    await db.store.userProviderConnections.updateCredential(id, {
      credential: current!.credential,
      models: 'or/a\nor/b\nor/c',
    });
    expect((await openCodeProviderFor(db.store, 'lena', id))?.models).toBe('or/a\nor/c');

    // Every model off leaves nothing to run, never everything.
    expect((await choose('lena', ['or/a', 'or/b', 'or/c'])).statusCode).toBe(204);
    expect(
      await resolveTurnAccount(db.store, sandbox, 'opencode', 's1', `verity-${id}/or/a`),
    ).toMatchObject({ refusal: expect.any(String) });
    expect((await openCodeProviderFor(db.store, 'lena', id))?.models).toBe('');

    expect((await choose('lena', [])).statusCode).toBe(204);
    expect((await openCodeProviderFor(db.store, 'lena', id))?.models).toBe('or/a\nor/b\nor/c');
    expect(
      (
        await as(server, 'lena', 'PUT', `/me/provider-connections/accounts/${id}/models`, {
          disabled: 'or/a',
        })
      ).statusCode,
    ).toBe(400);
  } finally {
    await server.close();
  }
});

it('lets the administrator choose the shared models, and members get only those', async () => {
  const { id } = await db.store.sharedOpenCode.save(ADMIN, {
    baseUrl: 'https://shared.example/v1',
    models: CATALOG,
    credential: 'sk-shared',
  });
  await db.store.sharedOpenCode.setGrant(id, 'lena', true);
  const server = app();
  try {
    expect(
      (await as(server, 'lena', 'PUT', '/shared-opencode/models', { disabled: ['or/a'] }))
        .statusCode,
    ).toBe(403);
    expect(
      (await as(server, ADMIN, 'PUT', '/shared-opencode/models', { disabled: ['or/a'] }))
        .statusCode,
    ).toBe(204);

    expect((await as(server, ADMIN, 'GET', '/shared-opencode')).json()).toMatchObject({
      access: { models: ['or/b'], catalogModels: ['or/a', 'or/b'], disabledModels: ['or/a'] },
    });
    const member = (await as(server, 'lena', 'GET', '/me/provider-connections')).json<Listed>();
    expect(member.connections).toEqual([expect.objectContaining({ id, models: ['or/b'] })]);
    // The member never sees the administrator's choice, only its result.
    expect(member.connections[0]).not.toHaveProperty('disabledModels');

    expect(await personModelRefusal(db.store, 'p1', 'lena', `verity-${id}/or/a`)).toEqual(
      expect.any(String),
    );
    expect(await personModelRefusal(db.store, 'p1', 'lena', `verity-${id}/or/b`)).toBeUndefined();
    const projected = (await createPersonalProviderCredentials({ store: db.store }).people())
      .people;
    expect(projected.find((person) => person.userId === 'lena')?.opencode).toEqual({
      baseUrl: 'https://shared.example/v1',
      apiKey: 'sk-shared',
    });

    // A new address re-discovers the catalog; the choice holds for what remains.
    await db.store.sharedOpenCode.save(ADMIN, {
      baseUrl: 'https://shared.example/v1',
      models: 'or/a\nor/b\nor/new',
      credential: 'sk-shared',
    });
    expect((await openCodeProviderFor(db.store, 'lena', id))?.models).toBe('or/b\nor/new');
  } finally {
    await server.close();
  }
});

it('keeps every model of an account nobody has chosen for', async () => {
  const id = await db.store.userProviderConnections.add('mia', 'opencode', {
    credential: 'sk-mia',
    baseUrl: 'https://own.example/v1',
    models: CATALOG,
  });
  expect((await openCodeProviderFor(db.store, 'mia', id))?.models).toBe(CATALOG);
  expect((await db.store.userProviderConnections.status('mia'))[0]).toMatchObject({
    models: CATALOG,
    catalogModels: CATALOG,
    disabledModels: null,
  });
});

// Paired devices reach the shared choice exactly as the other shared-access
// writes — administrators only — and a person's own choice as an active user.
it('classifies both model-choice routes like their siblings', () => {
  expect(pairedRoutePolicy('PUT', '/shared-opencode/models')).toEqual(
    pairedRoutePolicy('PUT', '/shared-opencode/all-members'),
  );
  expect(pairedRoutePolicy('PUT', '/shared-opencode/models').kind).toBe('administrator');
  expect(
    pairedRoutePolicy('PUT', '/me/provider-connections/accounts/:connectionId/models'),
  ).toEqual(pairedRoutePolicy('PATCH', '/me/provider-connections/accounts/:connectionId'));
});
