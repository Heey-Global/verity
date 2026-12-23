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
import { createServerModels } from './server-models.js';
import { modelAccounts, sharedProjectPeople } from './server-people.js';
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
  await db.store.sharedOpenCode.setAllMembers(id, true);
  expect(await openCodeAccessFor(db.store, ADMIN)).toMatchObject({ source: 'shared', id });
  expect(await openCodeAccessFor(db.store, 'gone')).toBeUndefined();
  await db.store.sharedOpenCode.setAllMembers(id, false);

  await db.store.sharedOpenCode.setGrant(id, 'lena', false);
  expect(await openCodeAccessFor(db.store, 'lena')).toBeUndefined();
  expect(await openCodeProviderFor(db.store, 'lena')).toBeUndefined();
});

// The gateway serves each person only what their projected entry names. A
// revoked person must drop out on the next projection, and a person with a key
// of their own must keep it rather than be moved to the shared one.
it('projects shared access beside existing personal accounts and removes revoked access', async () => {
  const id = await shareWith('lena', 'mia');
  await db.store.userProviderConnections.set('mia', 'opencode', {
    credential: 'sk-mia',
    baseUrl: 'https://own.example/v1',
  });
  const credentials = createPersonalProviderCredentials({ store: db.store });
  const person = async (userId: string) =>
    (await credentials.people()).people.find((person) => person.userId === userId);
  const opencodeOf = async (userId: string) => (await person(userId))?.opencode;

  expect(await opencodeOf('lena')).toEqual({ baseUrl: SHARED.baseUrl, apiKey: 'sk-shared' });
  expect(await opencodeOf('mia')).toEqual({ baseUrl: 'https://own.example/v1', apiKey: 'sk-mia' });
  expect(await opencodeOf(ADMIN)).toBeUndefined();
  expect((await person('mia'))?.openCodeAccounts).toContainEqual({
    connectionId: id,
    baseUrl: SHARED.baseUrl,
    apiKey: 'sk-shared',
  });

  await db.store.sharedOpenCode.setGrant(id, 'lena', false);
  expect(await opencodeOf('lena')).toBeUndefined();
  await db.store.sharedOpenCode.setAllMembers(id, true);
  expect(await opencodeOf('lena')).toEqual({ baseUrl: SHARED.baseUrl, apiKey: 'sk-shared' });
  expect(await opencodeOf('gone')).toBeUndefined();

  expect((await openCodeAccessByPerson(db.store)).map((access) => access.userId).sort()).toEqual(
    [ADMIN, 'lena', 'mia', 'mia'].sort(),
  );
});

it('lets a granted person start OpenCode turns, attributed to the shared access', async () => {
  const id = await shareWith('lena');
  const sandbox = (userId: string) => ({ userId, projectDefault: false });
  expect(await personalTurnRefusal(db.store, sandbox('lena'), 'opencode')).toBeUndefined();
  expect(await resolveTurnAccount(db.store, sandbox('lena'), 'opencode', 's1')).toEqual({
    sharedOpenCode: id,
    openCodeConnectionId: id,
  });
  // Not granted: refused before anything runs, as without the shared access.
  expect(await personalTurnRefusal(db.store, sandbox('mia'), 'opencode')).toMatch(/Connect/u);
  // Claude is never served by it.
  expect(await personalTurnRefusal(db.store, sandbox('lena'), 'claude')).toMatch(/Connect/u);

  await db.store.userProviderConnections.set('lena', 'opencode', {
    credential: 'sk-lena',
    baseUrl: 'https://own.example/v1',
  });
  expect(await resolveTurnAccount(db.store, sandbox('lena'), 'opencode', 's1')).toEqual({
    openCodeConnectionId: (await db.store.userProviderConnections.get('lena', 'opencode'))?.id,
  });
});

it('uses a named grant in the original sandbox and refuses it after revocation', async () => {
  const id = await shareWith(ADMIN);
  const sandbox = { userId: ADMIN, projectDefault: true };
  const model = `verity-${id}/or/a`;
  expect(await resolveTurnAccount(db.store, sandbox, 'opencode', 's1', model)).toEqual({
    sharedOpenCode: id,
    openCodeConnectionId: id,
  });
  expect(
    await resolveTurnAccount(db.store, { ...sandbox, personlessIn: 'p' }, 'opencode', 's1', model),
  ).toMatchObject({ refusal: expect.any(String) });
  expect(
    await resolveTurnAccount(db.store, sandbox, 'opencode', 's1', `verity-${id}/unlisted`),
  ).toMatchObject({ refusal: expect.any(String) });
  await db.store.sharedOpenCode.setGrant(id, ADMIN, false);
  expect(await resolveTurnAccount(db.store, sandbox, 'opencode', 's1', model)).toMatchObject({
    refusal: expect.any(String),
  });
});

it('advertises the same model from separate OpenCode accounts without changing the instance default', async () => {
  const sharedId = await shareWith(ADMIN);
  const personalId = await db.store.userProviderConnections.add(ADMIN, 'opencode', {
    credential: 'sk-personal',
    baseUrl: 'https://personal.example/v1',
    models: 'or/a',
  });
  await db.store.updateVeritySettings({
    opencodeApiKey: 'sk-instance',
    opencodeBaseUrl: 'https://instance.example/v1',
    opencodeModels: 'or/a',
  });
  await expect(modelAccounts(db.store, ADMIN)).resolves.toMatchObject({
    openCode: [
      'verity/or/a',
      `verity-${personalId}/or/a`,
      `verity-${sharedId}/or/a`,
      `verity-${sharedId}/or/b`,
    ],
    openCodeDefault: 'verity/or/a',
  });
});

it.each([false, true])(
  'retains an unavailable owner model in a shared session (legacy: %s)',
  async (legacy) => {
    const id = await shareWith(ADMIN);
    const model = legacy ? 'verity/or/a' : `verity-${id}/or/a`;
    await db.store.upsertProject({
      id: 'p1',
      owner: 'acme',
      repo: 'site',
      containerName: 'acme-site',
      state: 'active',
    });
    const session = { sessionId: 's1', projectId: 'p1', model };
    await db.store.createSession({ ...session, worktree: '/wt/one', createdByUserId: ADMIN });
    await db.store.sharedOpenCode.setGrant(id, ADMIN, false);
    const list = vi.spyOn(db.store, 'listProjectUserIds').mockResolvedValue(['lena', ADMIN]);
    try {
      const { personSessionModel } = sharedProjectPeople(
        { deps: { eventStore: db.store } } as never,
        {
          availableModels: async () => ({
            models: ['claude-sonnet-4-6'],
            default: 'claude-sonnet-4-6',
          }),
        },
      );
      expect(await personSessionModel(session, ADMIN)).toBe(model);
      expect(await personSessionModel(session, 'lena')).toBe('claude-sonnet-4-6');
    } finally {
      list.mockRestore();
    }
  },
);

it('selects the named OpenCode account for a member in a shared Control session', async () => {
  const account = await shareWith('lena');
  await db.store.upsertProject({
    id: 'verity-control',
    kind: 'control_plane',
    owner: 'verity',
    repo: 'control',
    containerName: 'verity-control',
    state: 'active',
  });
  const session = { sessionId: 's1', projectId: 'verity-control', model: 'verity/or/a' };
  const ctx = { deps: { eventStore: db.store } } as never;
  const list = vi.spyOn(db.store, 'listProjectUserIds').mockResolvedValue(['lena', ADMIN]);
  try {
    const { personSessionModel } = sharedProjectPeople(ctx, createServerModels(ctx));
    await expect(personSessionModel(session, 'lena')).resolves.toBe(`verity-${account}/or/a`);
  } finally {
    list.mockRestore();
  }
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
  expect((await grant(ADMIN, true)).statusCode).toBe(204);
  expect((await grant('lena', true)).statusCode).toBe(204);
  expect((await grant('lena', true)).statusCode).toBe(204);
  expect(
    (await as(app, ADMIN, 'PUT', '/shared-opencode/all-members', { allMembers: true })).statusCode,
  ).toBe(204);
  expect((await grant('lena', false)).statusCode).toBe(204);

  const listed = (await as(app, ADMIN, 'GET', '/shared-opencode')).json<{
    access: { id: string; models: string[]; allMembers: boolean; grantees: string[] };
    people: Array<{ id: string; isViewer: boolean; instanceOwner: boolean }>;
  }>();
  expect(listed.access).toMatchObject({
    id,
    models: ['or/a', 'or/b'],
    allMembers: true,
    grantees: [ADMIN],
  });
  expect(listed.people.map((person) => person.id)).toEqual(
    expect.arrayContaining([ADMIN, 'lena', 'mia']),
  );
  expect(listed.people).toHaveLength(3);
  expect(listed.people.find((person) => person.id === ADMIN)).toMatchObject({
    isViewer: true,
    instanceOwner: true,
  });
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
    { action: 'granted', accessId: id, userId: ADMIN },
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

it("adds each finished turn's tokens to the person who ran it, including the instance owner", async () => {
  const { app, result } = harness();
  const id = await shareWith('lena', 'mia', ADMIN);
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
  await db.store.sharedOpenCode.recordTurn({
    turnId: 'owner',
    accessId: id,
    userId: ADMIN,
    sessionId: 's1',
    model: 'or/a',
  });
  // Another provider and older producers without an id cannot settle either turn.
  result('untracked', 9, 9);
  result(undefined, 9, 9);
  result('first', 100, 20);
  result('second', 1000, 200);
  result('owner', 200, 40);

  await vi.waitFor(async () => {
    const usage = (await as(app, ADMIN, 'GET', '/shared-opencode/usage?days=30')).json<{
      days: number;
      tokens: number;
      people: Array<{ id: string; name: string | null; tokens: number; turns: number }>;
    }>();
    expect(usage).toMatchObject({
      days: 30,
      tokens: 1560,
      people: [
        { id: 'mia', name: 'Mia', tokens: 1200, turns: 1 },
        { id: ADMIN, name: null, tokens: 240, turns: 1 },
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

it('adds and edits named OpenCode accounts without overwriting the instance login', async () => {
  const sharedId = await shareWith(ADMIN);
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  const writeInstance = vi.fn();
  const listModels = vi.fn<(baseUrl: string, apiKey: string) => Promise<string[]>>(async () => [
    'common-model',
  ]);
  registerProviderConnectionRoutes(app, {
    store: db.store,
    administratorAccounts: {
      owns: (id: string) => id === ADMIN,
      status: async () => [
        {
          provider: 'opencode',
          baseUrl: 'https://legacy.example/v1',
          models: 'old',
          updatedAt: new Date(0),
        },
      ],
      set: writeInstance,
    } as never,
    agentLogin: {} as never,
    listOpenCodeModels: listModels,
  });
  try {
    const save = (userId: string, body: Record<string, unknown>) =>
      as(app, userId, 'PUT', '/me/provider-connections/opencode', body);
    const baseUrl = 'https://personal.example/v1';
    const add = { account: 'add', baseUrl, apiKey: 'secret-key', label: 'First' };
    expect((await save(ADMIN, add)).statusCode).toBe(200);
    expect((await save(ADMIN, { ...add, label: 'Second' })).statusCode).toBe(200);
    expect(writeInstance).not.toHaveBeenCalled();
    const accounts = await db.store.userProviderConnections.status(ADMIN);
    expect(accounts.map((account) => account.label).sort()).toEqual(['First', 'Second']);
    const first = accounts.find((account) => account.label === 'First')!;
    const edit = { account: first.id, baseUrl, label: 'Renamed' };
    expect((await save('lena', edit)).statusCode).toBe(404);
    expect((await save(ADMIN, { ...edit, baseUrl: 'https://another.example/v1' })).statusCode).toBe(
      400,
    );
    expect(listModels).toHaveBeenCalledTimes(2);
    expect((await save(ADMIN, edit)).statusCode).toBe(200);
    expect(listModels).toHaveBeenLastCalledWith(baseUrl, 'secret-key');
    const listed = await as(app, ADMIN, 'GET', '/me/provider-connections');
    expect(listed.json().connections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ baseUrl: 'https://legacy.example/v1', isDefault: true }),
        expect.objectContaining({ id: first.id, label: 'Renamed' }),
        expect.objectContaining({ id: sharedId, managed: true, isDefault: false }),
      ]),
    );
    expect(listed.body).not.toContain('secret-key');
    const makeDefault = await as(app, ADMIN, 'PUT', '/me/provider-connections/opencode/default', {
      connectionId: first.id,
    });
    expect(makeDefault.statusCode).toBe(400);
    const movedUrl = 'https://moved.example/v1';
    listModels.mockImplementationOnce(async () => {
      await db.store.userProviderConnections.updateCredential(first.id, {
        credential: 'secret-key',
        baseUrl: movedUrl,
        models: 'replacement',
      });
      return ['stale'];
    });
    expect((await save(ADMIN, edit)).statusCode).toBe(409);
    expect(await db.store.userProviderConnections.getById(first.id)).toMatchObject({
      baseUrl: movedUrl,
      models: 'replacement',
    });
    expect(
      (await as(app, ADMIN, 'DELETE', `/me/provider-connections/accounts/${first.id}`)).statusCode,
    ).toBe(204);
    expect(
      (await db.store.userProviderConnections.status(ADMIN)).map((account) => account.label),
    ).toEqual(['Second']);
    expect((await save('lena', add)).statusCode).toBe(200);
    expect((await save('lena', { ...add, label: 'Second' })).statusCode).toBe(200);
    const ambiguous = await save('lena', {
      baseUrl: 'https://other.example/v1',
      apiKey: 'replacement',
    });
    expect(ambiguous.statusCode).toBe(409);
    expect(
      (await db.store.userProviderConnections.status('lena')).map(({ baseUrl }) => baseUrl),
    ).toEqual([baseUrl, baseUrl]);
    for (let attempt = 0; attempt < 2; attempt++)
      expect(
        (await as(app, 'lena', 'DELETE', '/me/provider-connections/opencode')).statusCode,
      ).toBe(409);
    expect(
      (await db.store.userProviderConnections.status('lena'))
        .map((account) => account.label)
        .sort(),
    ).toEqual(['First', 'Second']);
  } finally {
    await app.close();
  }
});
