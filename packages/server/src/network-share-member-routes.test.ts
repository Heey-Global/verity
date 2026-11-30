import Fastify, { type FastifyInstance } from 'fastify';
import { EventStore, createSecretCipher } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { installNetworkShares } from './network-share-routes.js';
import type { NetworkShareClient } from './network-share-smb.js';

const ADMIN = '00000000-0000-4000-8000-000000000001';
let ctx: TestDb;
let store: EventStore;
let app: FastifyInstance;
let connectionId: string;
beforeAll(async () => {
  ctx = await createTestDb();
  store = new EventStore(ctx.db, createSecretCipher('ab'.repeat(32)));
});
afterAll(async () => {
  await ctx.close();
});

async function member(id: string, execute = true) {
  await ctx.db
    .insertInto('users')
    .values({ id, role: 'member', status: 'active', display_name: id.toUpperCase() })
    .execute();
  await ctx.db
    .insertInto('project_memberships')
    .values({
      project_id: 'p1',
      user_id: id,
      can_read: true,
      can_execute: execute,
      can_code: false,
      can_manage: false,
    })
    .execute();
}

beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.db
    .insertInto('users')
    .values({ id: ADMIN, role: 'administrator', status: 'active' })
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
  await store.upsertProject({
    id: 'p1',
    owner: 'acme',
    repo: 'p1',
    containerName: 'dev-acme-p1',
    state: 'active',
  });
  await member('anna');
  await member('ben');
  await member('cleo', false);
  connectionId = await store.networkShares.createConnection({
    label: 'Studio NAS',
    host: 'nas.lan',
    port: null,
    share: 'team',
    username: 'verity',
    password: 'pw',
  });
  const client = { list: vi.fn(async () => []) } as unknown as NetworkShareClient;
  // Route permissions are paired-route-policy's job (network-share-routes.test.ts);
  // this covers what each permitted viewer is shown and what a change does.
  app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    const user = request.headers['x-test-user'];
    request.localUserId = typeof user === 'string' ? user : null;
  });
  installNetworkShares(app, { store, client });
});

const call = (
  user: string | undefined,
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  payload?: object,
) =>
  app.inject({
    method,
    url,
    headers: user === undefined ? {} : { 'x-test-user': user },
    ...(payload === undefined ? {} : { payload }),
  });
const folders = '/projects/p1/network-shares/folders';

describe('member levels through the folder routes', () => {
  it('adds a folder with levels, and shows owners everyone and members themselves', async () => {
    const added = await call(ADMIN, 'POST', folders, {
      connectionId,
      path: 'Projects/Briefs',
      accessMode: 'none',
      members: [{ userId: 'anna', accessMode: 'read-write' }],
    });
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({
      accessMode: 'none',
      viewerAccess: 'none',
      members: [
        { userId: 'anna', displayName: 'ANNA', accessMode: 'read-write' },
        { userId: 'ben', displayName: 'BEN', accessMode: 'none' },
      ],
    });
    const owner = (await call(ADMIN, 'GET', folders)).json<{ members: { userId: string }[] }>();
    expect(owner.members.map((m) => m.userId)).toEqual(['anna', 'ben']);
    const anna = (await call('anna', 'GET', folders)).json();
    expect(anna.members).toEqual([{ userId: 'anna', displayName: 'ANNA' }]);
    expect(anna.folders[0]).toMatchObject({
      viewerAccess: 'read-write',
      members: [{ userId: 'anna', accessMode: 'read-write' }],
    });
    // Someone who only reads the project sees no one's levels, and has none.
    const cleo = (await call('cleo', 'GET', folders)).json();
    expect(cleo.folders[0]).toMatchObject({ viewerAccess: 'none', members: [] });
  });

  it('changes members’ levels without touching the others', async () => {
    const id = (
      await call(ADMIN, 'POST', folders, { connectionId, path: 'Projects/Briefs' })
    ).json<{ id: string }>().id;
    await call(ADMIN, 'PATCH', `${folders}/${id}`, {
      members: [{ userId: 'anna', accessMode: 'read-only' }],
    });
    const changed = await call(ADMIN, 'PATCH', `${folders}/${id}`, {
      accessMode: 'read-write',
      members: [{ userId: 'ben', accessMode: 'read-write' }],
    });
    expect(changed.json()).toMatchObject({
      accessMode: 'read-write',
      members: [
        { userId: 'anna', accessMode: 'read-only' },
        { userId: 'ben', accessMode: 'read-write' },
      ],
    });
  });

  it('refuses levels for people who are not team members, and empty changes', async () => {
    const id = (
      await call(ADMIN, 'POST', folders, { connectionId, path: 'Projects/Briefs' })
    ).json<{ id: string }>().id;
    for (const userId of ['cleo', ADMIN, 'stranger']) {
      const refused = await call(ADMIN, 'PATCH', `${folders}/${id}`, {
        members: [{ userId, accessMode: 'read-only' }],
      });
      expect(refused.statusCode).toBe(400);
    }
    expect((await call(ADMIN, 'PATCH', `${folders}/${id}`, {})).statusCode).toBe(400);
    // A refused change leaves the owners' level as it was.
    const mixed = await call(ADMIN, 'PATCH', `${folders}/${id}`, {
      accessMode: 'read-write',
      members: [{ userId: 'cleo', accessMode: 'read-only' }],
    });
    expect(mixed.statusCode).toBe(400);
    expect((await store.networkShares.projectFolder('p1', id))!.accessMode).toBe('read-only');
    const twice = await call(ADMIN, 'PATCH', `${folders}/${id}`, {
      members: [
        { userId: 'anna', accessMode: 'read-only' },
        { userId: 'anna', accessMode: 'read-write' },
      ],
    });
    expect(twice.statusCode).toBe(400);
  });

  it('shows the single operator everyone without accounts', async () => {
    await call(ADMIN, 'POST', folders, { connectionId, path: 'Projects/Briefs' });
    const listing = (await call(undefined, 'GET', folders)).json();
    expect(listing.folders[0]).toMatchObject({ viewerAccess: 'read-only' });
    expect(listing.members).toHaveLength(2);
  });
});
