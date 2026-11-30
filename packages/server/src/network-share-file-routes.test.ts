import Fastify, { type FastifyInstance } from 'fastify';
import { EventStore, createSecretCipher } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Writable } from 'node:stream';

import {
  installNetworkShareFiles,
  NETWORK_SHARE_UPLOAD_ROUTE,
} from './network-share-file-routes.js';
import { NETWORK_SHARE_MAX_FILE_BYTES, NetworkShareError } from './network-share-smb.js';
import type { NetworkShareClient } from './network-share-smb.js';
import { createNetworkShareOperations } from './network-share-operations.js';
import { BINARY_UPLOAD_ROUTES } from './server-support.js';

const ADMIN = '00000000-0000-4000-8000-000000000001';

/** An SMB client whose every call is recorded; files answer as `hello`, version v1. */
function fakeClient() {
  const file = (content: Buffer, version: string) => ({
    kind: 'file' as const,
    size: content.byteLength,
    version,
  });
  return {
    test: vi.fn<NetworkShareClient['test']>(),
    info: vi.fn<NetworkShareClient['info']>(),
    list: vi.fn<NetworkShareClient['list']>(async () => [
      { name: 'kickoff.md', kind: 'file', size: 5 },
      { name: '.verity-1234.kickoff.md.file', kind: 'file', size: 5 },
      { name: 'Drafts', kind: 'folder', size: 0 },
    ]),
    read: vi.fn<NetworkShareClient['read']>(async () => ({
      content: Buffer.from('hello'),
      version: 'v1',
    })),
    create: vi.fn<NetworkShareClient['create']>(async (_target, _path, content) =>
      file(content, 'n1'),
    ),
    update: vi.fn<NetworkShareClient['update']>(async (_target, _path, content) =>
      file(content, 'n2'),
    ),
    createFolder: vi.fn<NetworkShareClient['createFolder']>(),
    rename: vi.fn<NetworkShareClient['rename']>(),
    deleteFile: vi.fn<NetworkShareClient['deleteFile']>(),
    deleteFolder: vi.fn<NetworkShareClient['deleteFolder']>(),
  } satisfies NetworkShareClient;
}
let ctx: TestDb;
let store: EventStore;
let app: FastifyInstance;
let client: ReturnType<typeof fakeClient>;
let logged: Array<Record<string, unknown>>;
let connectionId: string;
/** Owners read only; anna may write, ben may read, cleo has no level. */
let folderId: string;
/** A second folder on the same share that anna may write too. */
let otherId: string;
/** Whether the server has accounts; the routes then never act as the operator. */
let accounts: boolean;

beforeAll(async () => {
  ctx = await createTestDb();
  store = new EventStore(ctx.db, createSecretCipher('34'.repeat(32)));
});
afterAll(async () => {
  await ctx.close();
});

async function member(id: string) {
  await ctx.db
    .insertInto('users')
    .values({ id, role: 'member', status: 'active', display_name: id })
    .execute();
  await ctx.db
    .insertInto('project_memberships')
    .values({
      project_id: 'p1',
      user_id: id,
      can_read: true,
      can_execute: true,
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
  connectionId = await store.networkShares.createConnection({
    label: 'Studio NAS',
    host: 'nas.lan',
    port: null,
    share: 'team',
    username: 'verity',
    password: 'pw',
  });
  const grant = async (path: string) =>
    (await store.networkShares.grantFolder({
      projectId: 'p1',
      connectionId,
      path,
      name: path.split('/').at(-1) ?? path,
      accessMode: 'read-only',
    }))!;
  folderId = await grant('Projects/Briefs');
  otherId = await grant('Projects/Archive');
  for (const id of ['anna', 'ben', 'cleo']) await member(id);
  await store.networkShares.members.setLevels('p1', folderId, [
    { userId: 'anna', accessMode: 'read-write' },
    { userId: 'ben', accessMode: 'read-only' },
  ]);
  await store.networkShares.members.setLevels('p1', otherId, [
    { userId: 'anna', accessMode: 'read-write' },
  ]);
  client = fakeClient();
  logged = [];
  accounts = true;
  const sink = new Writable({
    write(chunk, _encoding, done) {
      for (const line of String(chunk).split('\n').filter(Boolean))
        logged.push(JSON.parse(line) as Record<string, unknown>);
      done();
    },
  });
  // Route permissions are paired-route-policy's job; this covers what each
  // permitted person may do in a folder with their own level.
  app = Fastify({ logger: { level: 'info', stream: sink } });
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    const user = request.headers['x-test-user'];
    request.localUserId = typeof user === 'string' && user !== '' ? user : null;
  });
  app.addContentTypeParser('application/octet-stream', (_request, payload, done) => {
    done(null, payload);
  });
  installNetworkShareFiles(app, { store, client, accountsEnabled: () => accounts });
});

const base = () => `/projects/p1/network-shares/folders/${folderId}`;
const send = (user: string, method: 'GET' | 'POST' | 'PUT', url: string, body?: object | Buffer) =>
  app.inject({
    method,
    url,
    headers: {
      'x-test-user': user,
      ...(Buffer.isBuffer(body) ? { 'content-type': 'application/octet-stream' } : {}),
    },
    ...(body === undefined ? {} : { payload: body }),
  });
const changes = () => logged.filter((entry) => entry.msg === 'Person changed a network share');

describe('network share files per person', () => {
  it('lists a folder for anyone who may read it, without Verity temporary files', async () => {
    for (const user of ['anna', 'ben']) {
      const listed = await send(user, 'GET', `${base()}/entries?path=Drafts`);
      expect(listed.statusCode).toBe(200);
      expect(listed.json()).toEqual({
        path: 'Drafts',
        entries: [
          { name: 'kickoff.md', kind: 'file', size: 5, path: 'Drafts/kickoff.md' },
          { name: 'Drafts', kind: 'folder', size: 0, path: 'Drafts/Drafts' },
        ],
      });
    }
    expect(client.list).toHaveBeenLastCalledWith(expect.anything(), 'Projects/Briefs/Drafts');
    // No level of her own: the folder does not exist for her.
    const refused = await send('cleo', 'GET', `${base()}/entries`);
    expect(refused.statusCode).toBe(404);
    expect(client.list).toHaveBeenCalledTimes(2);
  });

  it('reads text for preview and bytes for other apps', async () => {
    const text = await send('ben', 'GET', `${base()}/content?path=kickoff.md`);
    expect(text.json()).toEqual({ path: 'kickoff.md', content: 'hello', version: 'v1', size: 5 });
    const download = await send('ben', 'GET', `${base()}/download?path=kickoff.md`);
    expect(download.rawPayload.toString()).toBe('hello');
    expect(download.headers['content-disposition']).toBe("attachment; filename*=UTF-8''kickoff.md");
    client.read.mockResolvedValueOnce({ content: Buffer.from([0xff, 0xfe, 0x00]), version: 'b' });
    expect((await send('ben', 'GET', `${base()}/content?path=logo.png`)).statusCode).toBe(415);
  });

  it('refuses every change to someone who may only read, before the share is reached', async () => {
    const attempts = [
      send('ben', 'PUT', `${base()}/content`, {
        path: 'a.md',
        content: 'x',
        expectedVersion: null,
      }),
      send('ben', 'POST', `${base()}/files?name=a.md`, Buffer.from('x')),
      send('ben', 'POST', `${base()}/directories`, { path: 'New' }),
      send('ben', 'POST', `${base()}/rename`, { path: 'a.md', kind: 'file', newName: 'b.md' }),
      send('ben', 'POST', `${base()}/move`, { path: 'a.md', kind: 'file', toPath: 'Drafts/a.md' }),
      send('ben', 'POST', `${base()}/delete`, { path: 'a.md', kind: 'file' }),
    ];
    for (const reply of await Promise.all(attempts)) {
      expect(reply.statusCode).toBe(403);
      expect(reply.json()).toMatchObject({ code: 'read_only' });
    }
    for (const name of ['create', 'update', 'createFolder', 'rename', 'deleteFile'] as const)
      expect(client[name]).not.toHaveBeenCalled();
    expect(changes()).toEqual([]);
  });

  it('lets someone with Read & write change the folder and logs each change for them', async () => {
    const created = await send('anna', 'PUT', `${base()}/content`, {
      path: 'notes.md',
      content: 'hi',
      expectedVersion: null,
    });
    expect(created.json()).toMatchObject({ path: 'notes.md', version: 'n1', size: 2 });
    const saved = await send('anna', 'PUT', `${base()}/content`, {
      path: 'notes.md',
      content: 'hi there',
      expectedVersion: 'n1',
    });
    expect(saved.json()).toMatchObject({ version: 'n2' });
    expect(client.update).toHaveBeenCalledWith(
      expect.anything(),
      'Projects/Briefs/notes.md',
      Buffer.from('hi there'),
      'n1',
    );
    const uploaded = await send(
      'anna',
      'POST',
      `${base()}/files?path=Drafts&name=${encodeURIComponent('plan 2.pdf')}`,
      Buffer.from('%PDF'),
    );
    expect(uploaded.statusCode).toBe(201);
    expect(client.create).toHaveBeenLastCalledWith(
      expect.anything(),
      'Projects/Briefs/Drafts/plan 2.pdf',
      Buffer.from('%PDF'),
    );
    expect(
      (await send('anna', 'POST', `${base()}/directories`, { path: 'Drafts/New' })).statusCode,
    ).toBe(201);
    expect(
      (
        await send('anna', 'POST', `${base()}/rename`, {
          path: 'notes.md',
          kind: 'file',
          newName: 'brief.md',
        })
      ).json(),
    ).toEqual({ folderId, path: 'brief.md' });
    // Moving between two folders anna may write on the same share.
    const moved = await send('anna', 'POST', `${base()}/move`, {
      path: 'brief.md',
      kind: 'file',
      toFolderId: otherId,
      toPath: 'brief.md',
    });
    expect(moved.json()).toEqual({ folderId: otherId, path: 'brief.md' });
    expect(client.rename).toHaveBeenLastCalledWith(
      expect.anything(),
      'file',
      'Projects/Briefs/brief.md',
      'Projects/Archive/brief.md',
    );
    expect(
      (await send('anna', 'POST', `${base()}/delete`, { path: 'Drafts/New', kind: 'folder' }))
        .statusCode,
    ).toBe(204);
    expect(changes().map((entry) => [entry.action, entry.userId, entry.path])).toEqual([
      ['create', 'anna', 'Projects/Briefs/notes.md'],
      ['update', 'anna', 'Projects/Briefs/notes.md'],
      ['create', 'anna', 'Projects/Briefs/Drafts/plan 2.pdf'],
      ['create_folder', 'anna', 'Projects/Briefs/Drafts/New'],
      ['rename', 'anna', 'Projects/Briefs/notes.md'],
      ['move', 'anna', 'Projects/Briefs/brief.md'],
      ['delete', 'anna', 'Projects/Briefs/Drafts/New'],
    ]);
    // The log never carries what was written.
    expect(JSON.stringify(changes())).not.toContain('hi there');
  });

  it('deletes a file only as the version it confirms, reading it when none is named', async () => {
    await send('anna', 'POST', `${base()}/delete`, { path: 'kickoff.md', kind: 'file' });
    expect(client.deleteFile).toHaveBeenLastCalledWith(
      expect.anything(),
      'Projects/Briefs/kickoff.md',
      'v1',
    );
    client.deleteFile.mockRejectedValueOnce(new NetworkShareError('conflict'));
    const conflict = await send('anna', 'POST', `${base()}/delete`, {
      path: 'kickoff.md',
      kind: 'file',
      expectedVersion: 'old',
    });
    expect(conflict.statusCode).toBe(409);
    // A change that reached the share and failed is logged as failed.
    expect(changes().at(-1)).toMatchObject({ action: 'delete', outcome: 'failed' });
  });

  it('keeps every path inside the granted folder and the folder itself unchanged', async () => {
    const escape = await send('anna', 'GET', `${base()}/entries?path=..%2FSecret`);
    expect(escape.statusCode).toBe(400);
    const moveOut = await send('anna', 'POST', `${base()}/move`, {
      path: 'kickoff.md',
      kind: 'file',
      toPath: '../kickoff.md',
    });
    expect(moveOut.statusCode).toBe(400);
    const renameRoot = await send('anna', 'POST', `${base()}/rename`, {
      path: '',
      kind: 'folder',
      newName: 'Gone',
    });
    expect(renameRoot.statusCode).toBe(400);
    const slashName = await send('anna', 'POST', `${base()}/files?name=a%2Fb.md`, Buffer.from('x'));
    expect(slashName.statusCode).toBe(400);
    expect(client.list).not.toHaveBeenCalled();
    expect(client.rename).not.toHaveBeenCalled();
    expect(client.create).not.toHaveBeenCalled();
  });

  it('stops working once the folder is no longer shared or moved to another target', async () => {
    await store.networkShares.updateConnection(connectionId, { host: 'other-nas.lan' });
    const stale = await send('anna', 'GET', `${base()}/entries`);
    expect(stale.statusCode).toBe(404);
    expect(stale.json()).toMatchObject({ code: 'unavailable' });
    expect(client.list).not.toHaveBeenCalled();
  });

  it('refuses an upload past the file limit without writing anything', async () => {
    const tooLarge = await send(
      'anna',
      'POST',
      `${base()}/files?name=big.bin`,
      Buffer.alloc(NETWORK_SHARE_MAX_FILE_BYTES + 1),
    );
    expect(tooLarge.statusCode).toBe(413);
    expect(client.create).not.toHaveBeenCalled();
  });

  // The server's upload parser streams only the routes it lists; left out, a
  // picked file's own type (text/plain, application/json) reaches the route
  // parsed, or refused, instead of as its bytes.
  it('streams uploads through the server upload parser', () => {
    expect(BINARY_UPLOAD_ROUTES.has(NETWORK_SHARE_UPLOAD_ROUTE)).toBe(true);
  });

  // With accounts, every call acts for a person; a call that reaches a route
  // without one must not fall back to the owners' level.
  it('gives a call without a person no access while the server has accounts', async () => {
    const anonymous = () =>
      app.inject({ method: 'GET', url: `${base()}/entries`, headers: { 'x-test-user': '' } });
    expect((await anonymous()).statusCode).toBe(404);
    expect(client.list).not.toHaveBeenCalled();
    // Without accounts the one operator holds the owners' level, here read only.
    accounts = false;
    expect((await anonymous()).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `${base()}/directories`,
          headers: { 'x-test-user': '' },
          payload: { path: 'New' },
        })
      ).statusCode,
    ).toBe(403);
  });

  // The NAS counts every failed sign-in, whoever caused it; people and agents
  // must pause together, or the share sees twice the attempts before a lockout.
  it('pauses sign-ins refused for anyone, people and agents alike', async () => {
    const folder = (await store.networkShares.projectFolder('p1', folderId))!;
    const levels = async () => () => 'read-write' as const;
    const refusing = {
      ...client,
      list: vi.fn<NetworkShareClient['list']>(async () =>
        Promise.reject(new NetworkShareError('sign_in_failed')),
      ),
    };
    const people = createNetworkShareOperations({ store, client: refusing });
    const agents = createNetworkShareOperations({ store, client: refusing });
    await expect(
      people.run(levels, 'read', folder, (target) => refusing.list(target, folder.path)),
    ).rejects.toMatchObject({ code: 'sign_in_failed' });
    await expect(
      agents.run(levels, 'read', folder, (target) => refusing.list(target, folder.path)),
    ).rejects.toMatchObject({ code: 'sign_in_failed' });
    // The second caller never reached the share.
    expect(refusing.list).toHaveBeenCalledTimes(1);
  });
});
