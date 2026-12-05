import { InMemoryEventBus } from '@verity/session';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import type { SharedOpenCodeAuditEvent } from './audit-recorder.js';
import {
  openCodeAccessByPerson,
  openCodeAccessFor,
  openCodeProviderFor,
} from './opencode-access.js';
import { createPersonalProviderCredentials } from './personal-provider-credentials.js';
import { installSharedOpenCode } from './shared-opencode-routes.js';
import { registerProviderConnectionRoutes } from './provider-connection-routes.js';
import { personalTurnRefusal, resolveTurnAccount } from './turn-sandbox.js';
import { legacyAdministratorId } from './view-state-routes.js';

// Shared OpenCode access (ADR 0023 §3b) against the real store: one key the
// administrator gives to selected people or every member. A person's own key
// wins, nobody else ever falls back to it or to the instance login, and its
// use is told apart per person.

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
      { id: 'gone', role: 'member', status: 'disabled' },
    ])
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
});

const SHARED = { baseUrl: 'https://shared.example/v1', models: 'or/a\nor/b' };

async function shareWith(...people: string[]): Promise<string> {
  const { id } = await db.store.sharedOpenCode.save(ADMIN, { ...SHARED, credential: 'sk-shared' });
  for (const person of people) await db.store.sharedOpenCode.setGrant(id, person, true);
  return id;
}

it("serves a person's own key first, else the shared access granted to them, else nothing", async () => {
  const id = await shareWith('lena', 'mia');
  await db.store.userProviderConnections.set('mia', 'opencode', {
    credential: 'sk-mia',
    baseUrl: 'https://own.example/v1',
    models: 'own/m',
  });

  expect(await openCodeAccessFor(db.store, 'lena')).toMatchObject({
    source: 'shared',
    id,
    apiKey: 'sk-shared',
  });
  expect(await openCodeAccessFor(db.store, 'mia')).toMatchObject({
    source: 'own',
    apiKey: 'sk-mia',
  });
  expect(await openCodeProviderFor(db.store, 'mia')).toMatchObject({
    source: 'own',
    models: 'own/m',
  });
  // The instance owner keeps the instance OpenCode; the shared access is never
  // theirs by fallback, not even with All members.
  await db.store.sharedOpenCode.setAllMembers(id, true);
  expect(await openCodeAccessFor(db.store, ADMIN)).toBeUndefined();
  expect(await openCodeAccessFor(db.store, 'gone')).toBeUndefined();
  await db.store.sharedOpenCode.setAllMembers(id, false);

  await db.store.sharedOpenCode.setGrant(id, 'lena', false);
  expect(await openCodeAccessFor(db.store, 'lena')).toBeUndefined();
  expect(await openCodeProviderFor(db.store, 'lena')).toBeUndefined();
});

// The gateway serves each person only what their projected entry names. A
// revoked person must drop out on the next projection, and a person with a key
// of their own must keep it rather than be moved to the shared one.
it("projects the shared key for granted people without their own, and drops a revoked person's", async () => {
  const id = await shareWith('lena', 'mia');
  await db.store.userProviderConnections.set('mia', 'opencode', {
    credential: 'sk-mia',
    baseUrl: 'https://own.example/v1',
  });
  const credentials = createPersonalProviderCredentials({ store: db.store });
  const opencodeOf = async (userId: string) =>
    (await credentials.people()).people.find((person) => person.userId === userId)?.opencode;

  expect(await opencodeOf('lena')).toEqual({ baseUrl: SHARED.baseUrl, apiKey: 'sk-shared' });
  expect(await opencodeOf('mia')).toEqual({ baseUrl: 'https://own.example/v1', apiKey: 'sk-mia' });
  expect(await opencodeOf(ADMIN)).toBeUndefined();

  await db.store.sharedOpenCode.setGrant(id, 'lena', false);
  expect(await opencodeOf('lena')).toBeUndefined();
  await db.store.sharedOpenCode.setAllMembers(id, true);
  expect(await opencodeOf('lena')).toEqual({ baseUrl: SHARED.baseUrl, apiKey: 'sk-shared' });
  expect(await opencodeOf('gone')).toBeUndefined();

  expect((await openCodeAccessByPerson(db.store)).map((access) => access.userId).sort()).toEqual([
    'lena',
    'mia',
  ]);
});

it('lets a granted person start OpenCode turns, attributed to the shared access', async () => {
  const id = await shareWith('lena');
  const sandbox = (userId: string) => ({ userId, projectDefault: false });
  expect(await personalTurnRefusal(db.store, sandbox('lena'), 'opencode')).toBeUndefined();
  expect(await resolveTurnAccount(db.store, sandbox('lena'), 'opencode', 's1')).toEqual({
    sharedOpenCode: id,
  });
  // Not granted: refused before anything runs, as without the shared access.
  expect(await personalTurnRefusal(db.store, sandbox('mia'), 'opencode')).toMatch(/Connect/u);
  // Claude is never served by it.
  expect(await personalTurnRefusal(db.store, sandbox('lena'), 'claude')).toMatch(/Connect/u);

  await db.store.userProviderConnections.set('lena', 'opencode', {
    credential: 'sk-lena',
    baseUrl: 'https://own.example/v1',
  });
  expect(await resolveTurnAccount(db.store, sandbox('lena'), 'opencode', 's1')).toEqual({});
});

function harness(beforeWrite?: () => Promise<void>) {
  const bus = new InMemoryEventBus();
  let seq = 0;
  const audited: SharedOpenCodeAuditEvent[] = [];
  const persisted: Array<[string, string]> = [];
  const listOpenCodeModels = vi.fn(async (_baseUrl: string, apiKey: string) => {
    if (!apiKey.startsWith('sk-')) throw new Error('401');
    return ['or/a', 'or/b'];
  });
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  installSharedOpenCode(
    app,
    {
      deps: {
        eventStore: db.store,
        bus,
        audit: {
          recorder: {
            sharedOpenCode: async ({
              initiator,
              ...event
            }: SharedOpenCodeAuditEvent & { initiator: unknown }) => {
              expect(initiator).toEqual({ kind: 'user', userId: ADMIN });
              audited.push(event);
            },
          },
        },
      } as never,
    },
    {
      persist: async (userId, provider, write) => {
        persisted.push([userId, provider]);
        await beforeWrite?.();
        await write();
      },
      listOpenCodeModels,
    },
  );
  const result = (turnId: string | undefined, inputTokens: number, outputTokens: number) =>
    bus.publish(
      's1',
      {
        seq: ++seq,
        ts: Date.now(),
        event: {
          t: 'result',
          usage: { inputTokens, outputTokens, cacheReadTokens: 0, cacheCreationTokens: 0 },
          stopReason: 'end_turn',
        },
      },
      turnId,
    );
  return { app, audited, persisted, result, listOpenCodeModels };
}

const as = (
  app: FastifyInstance,
  user: string,
  method: 'GET' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
) => app.inject({ method, url, headers: { 'x-test-user': user }, ...(payload ? { payload } : {}) });

it.each([SHARED.baseUrl, 'https://replacement.example/v1'])(
  'rejects a keyless edit when the validated credential is replaced at %s',
  async (baseUrl) => {
    const { app, listOpenCodeModels, audited } = harness();
    const replacement = { ...SHARED, baseUrl };
    try {
      await db.store.sharedOpenCode.save(ADMIN, { ...SHARED, credential: 'sk-original' });
      listOpenCodeModels.mockImplementationOnce(async () => {
        await db.store.sharedOpenCode.save(ADMIN, { ...replacement, credential: 'sk-replacement' });
        return ['old/model'];
      });

      const response = await as(app, ADMIN, 'PUT', '/shared-opencode', { baseUrl: SHARED.baseUrl });
      expect(response.statusCode).toBe(409);
      expect(await db.store.sharedOpenCode.credential()).toMatchObject({
        baseUrl: replacement.baseUrl,
        apiKey: 'sk-replacement',
        models: replacement.models,
      });
      expect(audited).toEqual([]);
    } finally {
      await app.close();
    }
  },
);

it('lets only an administrator set up, grant, revoke and remove the access, audited each time', async () => {
  const { app, audited, persisted, listOpenCodeModels } = harness();
  expect((await as(app, 'lena', 'GET', '/shared-opencode')).statusCode).toBe(403);
  expect(
    (await as(app, 'lena', 'PUT', '/shared-opencode', { baseUrl: SHARED.baseUrl, apiKey: 'sk-x' }))
      .statusCode,
  ).toBe(403);
  // A new access needs a key that answers with models.
  expect(
    (await as(app, ADMIN, 'PUT', '/shared-opencode', { baseUrl: SHARED.baseUrl })).statusCode,
  ).toBe(400);
  expect(
    (await as(app, ADMIN, 'PUT', '/shared-opencode', { baseUrl: SHARED.baseUrl, apiKey: 'bad' }))
      .statusCode,
  ).toBe(400);
  const saved = await as(app, ADMIN, 'PUT', '/shared-opencode', {
    baseUrl: SHARED.baseUrl,
    apiKey: 'sk-shared',
    label: 'OpenRouter',
  });
  expect(saved.statusCode).toBe(200);
  const { id } = saved.json<{ id: string }>();
  // Every change reprojects everyone's OpenCode through the credential queue.
  expect(persisted).toEqual([[ADMIN, 'opencode']]);

  const grant = (userId: string, granted: boolean) =>
    as(app, ADMIN, 'PUT', `/shared-opencode/grants/${userId}`, { granted });
  expect((await grant('gone', true)).statusCode).toBe(400);
  expect((await grant(ADMIN, true)).statusCode).toBe(400);
  expect((await grant('lena', true)).statusCode).toBe(204);
  expect((await grant('lena', true)).statusCode).toBe(204);
  expect(
    (await as(app, ADMIN, 'PUT', '/shared-opencode/all-members', { allMembers: true })).statusCode,
  ).toBe(204);
  expect((await grant('lena', false)).statusCode).toBe(204);

  const listed = (await as(app, ADMIN, 'GET', '/shared-opencode')).json<{
    access: { id: string; models: string[]; allMembers: boolean; grantees: string[] };
    people: Array<{ id: string }>;
  }>();
  expect(listed.access).toMatchObject({
    id,
    models: ['or/a', 'or/b'],
    allMembers: true,
    grantees: [],
  });
  expect(listed.people.map((person) => person.id)).toEqual(['lena', 'mia']);
  expect(JSON.stringify(listed)).not.toContain('sk-shared');

  // The stored key only goes to the host it was given for: a path change keeps
  // it, another host must bring its own, or the key could be sent anywhere.
  expect(
    (await as(app, ADMIN, 'PUT', '/shared-opencode', { baseUrl: 'https://shared.example/v2' }))
      .statusCode,
  ).toBe(200);
  expect(
    (await as(app, ADMIN, 'PUT', '/shared-opencode', { baseUrl: 'https://attacker.example/v1' }))
      .statusCode,
  ).toBe(400);
  expect(listOpenCodeModels).not.toHaveBeenCalledWith('https://attacker.example/v1', 'sk-shared');
  expect(await db.store.sharedOpenCode.credential()).toMatchObject({
    apiKey: 'sk-shared',
    baseUrl: 'https://shared.example/v2',
  });
  // A malformed change is refused, not an internal error.
  expect((await grant('lena', 'yes' as never)).statusCode).toBe(400);

  expect((await as(app, ADMIN, 'DELETE', '/shared-opencode')).statusCode).toBe(204);
  expect((await as(app, ADMIN, 'DELETE', '/shared-opencode')).statusCode).toBe(404);
  // Repeating a grant changes nothing and is not audited twice.
  expect(audited).toEqual([
    { action: 'saved', accessId: id },
    { action: 'granted', accessId: id, userId: 'lena' },
    { action: 'all_members', accessId: id, allMembers: true },
    { action: 'revoked', accessId: id, userId: 'lena' },
    { action: 'saved', accessId: id },
    { action: 'removed', accessId: id },
  ]);
});

it.each([
  { path: '/shared-opencode/all-members', payload: { allMembers: true }, replacementGrantees: [] },
  { path: '/shared-opencode/grants/lena', payload: { granted: true }, replacementGrantees: [] },
  {
    path: '/shared-opencode/grants/lena',
    payload: { granted: false },
    replacementGrantees: ['lena'],
  },
])(
  'rejects a queued permission change after the access is replaced ($payload)',
  async ({ path, payload, replacementGrantees }) => {
    const originalId = await shareWith('lena');
    let replacementId: string | undefined;
    const { app, audited } = harness(async () => {
      await db.store.sharedOpenCode.remove();
      replacementId = await shareWith(...replacementGrantees);
    });
    try {
      expect((await as(app, ADMIN, 'PUT', path, payload)).statusCode).toBe(409);
      expect(replacementId).not.toBe(originalId);
      expect(await db.store.sharedOpenCode.status()).toMatchObject({
        id: replacementId,
        allMembers: false,
        grantees: replacementGrantees,
      });
      expect(audited).toEqual([]);
    } finally {
      await app.close();
    }
  },
);

it("adds each finished turn's tokens to the person who ran it", async () => {
  const { app, result } = harness();
  const id = await shareWith('lena', 'mia');
  await db.store.sharedOpenCode.recordTurn({
    turnId: 'first',
    accessId: id,
    userId: 'lena',
    sessionId: 's1',
    model: 'or/a',
  });
  await db.store.sharedOpenCode.recordTurn({
    turnId: 'second',
    accessId: id,
    userId: 'mia',
    sessionId: 's1',
    model: 'or/b',
  });
  // Another provider and older producers without an id cannot settle either turn.
  result('untracked', 9, 9);
  result(undefined, 9, 9);
  result('first', 100, 20);
  result('second', 1000, 200);

  await vi.waitFor(async () => {
    const usage = (await as(app, ADMIN, 'GET', '/shared-opencode/usage?days=30')).json<{
      days: number;
      tokens: number;
      people: Array<{ id: string; name: string | null; tokens: number; turns: number }>;
    }>();
    expect(usage).toMatchObject({
      days: 30,
      tokens: 1320,
      people: [
        { id: 'mia', name: 'Mia', tokens: 1200, turns: 1 },
        { id: 'lena', name: 'Lena', tokens: 120, turns: 1 },
      ],
    });
  });
  expect((await as(app, 'lena', 'GET', '/shared-opencode/usage')).statusCode).toBe(403);
});

it("lists the shared access among a granted member's accounts as managed, never with its key", async () => {
  const id = await shareWith('lena');
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  registerProviderConnectionRoutes(app, {
    store: db.store,
    administratorAccounts: { owns: () => false, status: async () => [] } as never,
    agentLogin: {} as never,
    listOpenCodeModels: async () => [],
  });
  type Listed = { connections: Array<Record<string, unknown>> };
  const listed = (await as(app, 'lena', 'GET', '/me/provider-connections')).json<Listed>();
  expect(listed.connections).toEqual([
    expect.objectContaining({
      id,
      provider: 'opencode',
      // Members learn where it goes, not its path, query or credentials.
      baseUrl: 'https://shared.example',
      models: ['or/a', 'or/b'],
      managed: true,
      shared: true,
      isDefault: true,
    }),
  ]);
  expect(JSON.stringify(listed)).not.toContain('sk-shared');
  expect((await as(app, 'mia', 'GET', '/me/provider-connections')).json<Listed>()).toMatchObject({
    connections: [],
  });
});
