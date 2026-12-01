import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EventStore, createSecretCipher } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NetworkShareActor } from './network-share-access.js';
import type { NetworkShareClient } from './network-share-smb.js';
import { createNetworkShareTool, createServerNetworkShareTool } from './network-share-tool.js';
import { ControlPlaneSessionAuthorityError } from './session-handoff-tool.js';

// Keep the free-space reserve independent of the disk the tests run on.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const statfs = (async (path: string, options?: { bigint?: boolean }) => {
    const real = await actual.statfs(path, { bigint: true });
    return options?.bigint ? { ...real, bavail: 1n << 40n, bsize: 4096n } : real;
  }) as typeof actual.statfs;
  return { ...actual, statfs };
});

const ADMIN = '00000000-0000-4000-8000-000000000001';
let ctx: TestDb;
let store: EventStore;
let connectionId: string;
let folderId: string;
beforeAll(async () => {
  ctx = await createTestDb();
  store = new EventStore(ctx.db, createSecretCipher('12'.repeat(32)));
});
afterAll(async () => {
  await ctx.close();
});

async function member(id: string, execute = true) {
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
  await store.createSession({ sessionId: 's-p1', projectId: 'p1', worktree: '/p1', model: 't' });
  connectionId = await store.networkShares.createConnection({
    label: 'Studio NAS',
    host: 'nas.lan',
    port: null,
    share: 'team',
    username: 'verity',
    password: 'pw',
  });
  // The owners' own level is read only; members may hold more.
  folderId = (await store.networkShares.grantFolder({
    projectId: 'p1',
    connectionId,
    path: 'Projects/Briefs',
    name: 'Briefs',
    accessMode: 'read-only',
  }))!;
  await member('anna');
  await member('ben');
  await member('cleo', false);
  await store.networkShares.members.setLevels('p1', folderId, [
    { userId: 'anna', accessMode: 'read-write' },
    { userId: 'ben', accessMode: 'read-only' },
  ]);
});

function client(): NetworkShareClient {
  return {
    test: vi.fn(),
    info: vi.fn(),
    list: vi.fn(async () => [{ name: 'kickoff.md', kind: 'file' as const, size: 5 }]),
    read: vi.fn(async () => ({ content: Buffer.from('hello'), version: 'v1' })),
    create: vi.fn(async (_target, _path, content: Buffer) => ({
      kind: 'file' as const,
      size: content.byteLength,
      version: 'n1',
    })),
    update: vi.fn(),
    createFolder: vi.fn(),
    rename: vi.fn(),
    deleteFile: vi.fn(),
    deleteFolder: vi.fn(),
  };
}

const call = (request: object) => ({
  projectId: 'p1',
  sessionId: 's-p1',
  turnId: 't1',
  request,
});
const as = (actor: NetworkShareActor, logWrite?: (entry: object) => void) =>
  createNetworkShareTool({
    store,
    client: client(),
    actor: async () => actor,
    ...(logWrite ? { logWrite } : {}),
  });
const create = { action: 'create', folderId: '', path: 'new.md', content: 'hi' };
const user = (userId: string): NetworkShareActor => ({ kind: 'user', userId });

describe('network share access per person', () => {
  it('lists each person only the folders they may use, at their own level', async () => {
    const list = async (actor: NetworkShareActor) =>
      ((await as(actor).invoke(call({ action: 'folders' }))) as { folders: { access: string }[] })
        .folders;
    expect((await list(user('anna'))).map((folder) => folder.access)).toEqual(['read-write']);
    expect((await list(user('ben'))).map((folder) => folder.access)).toEqual(['read-only']);
    expect(await list(user(ADMIN))).toEqual([expect.objectContaining({ access: 'read-only' })]);
    // Reading the project, or having no person at all, never reaches the folders.
    expect(await list(user('cleo'))).toEqual([]);
    expect(await list({ kind: 'nobody' })).toEqual([]);
    expect((await list({ kind: 'operator' })).map((folder) => folder.access)).toEqual([
      'read-only',
    ]);
  });

  it('lets a member write where the owners may only read, and no further', async () => {
    const request = { ...create, folderId };
    await expect(as(user('anna')).invoke(call(request))).resolves.toMatchObject({ path: 'new.md' });
    await expect(as(user('ben')).authorize(call(request))).rejects.toThrow('only read');
    await expect(as(user(ADMIN)).authorize(call(request))).rejects.toThrow('only read');
    await expect(
      as(user('cleo')).authorize(call({ action: 'list', folderId })),
    ).rejects.toBeInstanceOf(ControlPlaneSessionAuthorityError);
  });

  it('downloads under a read-only grant without requesting approval', async () => {
    const worktree = await mkdtemp(join(tmpdir(), 'verity-share-member-'));
    try {
      await store.createSession({
        sessionId: 's-download',
        projectId: 'p1',
        worktree,
        model: 't',
      });
      const request = {
        ...call({
          action: 'download',
          folderId,
          path: 'episode.mp3',
          workspacePath: 'episode.mp3',
        }),
        sessionId: 's-download',
      };
      const bytes = Buffer.from([0xff, 0x00, 0xfe]);
      const download = vi.fn<NonNullable<NetworkShareClient['download']>>(
        async (_target, _path, local) => {
          await writeFile(local, bytes);
          return bytes.length;
        },
      );
      const reader = createNetworkShareTool({
        store,
        client: { ...client(), download },
        actor: async () => user('ben'),
      });
      await expect(reader.standing(request)).resolves.toBe(true);
      await expect(reader.snapshot(request)).resolves.toBeUndefined();
      await expect(as(user('cleo')).invoke(request)).rejects.toBeInstanceOf(
        ControlPlaneSessionAuthorityError,
      );
      await expect(as({ kind: 'nobody' }).standing(request)).rejects.toBeInstanceOf(
        ControlPlaneSessionAuthorityError,
      );
      await expect(reader.invoke(request)).resolves.toEqual({ path: 'episode.mp3', size: 3 });
      expect(download.mock.calls[0]?.[1]).toBe('Projects/Briefs/episode.mp3');
      expect(await readFile(join(worktree, 'episode.mp3'))).toEqual(bytes);
      download.mockImplementationOnce(async (_target, _path, local) => {
        await writeFile(local, bytes);
        await store.networkShares.members.setLevels('p1', folderId, [
          { userId: 'ben', accessMode: 'none' },
        ]);
        return bytes.length;
      });
      const revoked = {
        ...request,
        request: { ...request.request, workspacePath: 'revoked.mp3' },
      };
      await expect(reader.invoke(revoked)).rejects.toBeInstanceOf(
        ControlPlaneSessionAuthorityError,
      );
      await expect(readFile(join(worktree, 'revoked.mp3'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      await rm(worktree, { recursive: true, force: true });
    }
  });

  it('ends access at once when a level or the right to edit is taken away', async () => {
    const tool = as(user('anna'));
    const request = { ...create, folderId };
    await tool.authorize(call(request));
    await store.networkShares.members.setLevels('p1', folderId, [
      { userId: 'anna', accessMode: 'read-only' },
    ]);
    await expect(tool.invoke(call(request))).rejects.toThrow('only read');
    await store.networkShares.members.setLevels('p1', folderId, [
      { userId: 'anna', accessMode: 'read-write' },
    ]);
    // Losing Edit touches no folder, so the call itself must notice.
    await ctx.db
      .updateTable('project_memberships')
      .set({ can_execute: false })
      .where('user_id', '=', 'anna')
      .execute();
    await expect(tool.invoke(call({ action: 'list', folderId }))).rejects.toBeInstanceOf(
      ControlPlaneSessionAuthorityError,
    );
  });

  it('checks the person again right before the share is reached', async () => {
    // Access ends after the call was checked but before it reaches the share.
    let calls = 0;
    const tool = createNetworkShareTool({
      store,
      client: client(),
      actor: async () => (calls++ === 0 ? user('anna') : { kind: 'nobody' }),
    });
    await expect(tool.invoke(call({ action: 'list', folderId }))).rejects.toThrow(
      'no longer available',
    );
  });

  it('names the person a change was made for in the log', async () => {
    const logWrite = vi.fn();
    await as(user('anna'), logWrite).invoke(call({ ...create, folderId }));
    expect(logWrite).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'anna', action: 'create', path: 'Projects/Briefs/new.md' }),
    );
  });
});

describe('who a server call acts for', () => {
  const server = (enabled: boolean, initiator: { userId: string } | undefined) =>
    createServerNetworkShareTool(
      {
        eventStore: Object.assign(Object.create(store) as EventStore, {
          runningTurnInitiator: async () => initiator,
        }),
        networkShareClient: client(),
        authRegistry: { isEnabled: () => enabled },
      },
      { info: vi.fn() },
    );
  const folders = async (tool: ReturnType<typeof server>) =>
    ((await tool.invoke(call({ action: 'folders' }))) as { folders: unknown[] }).folders.length;

  it('acts for the turn’s person, which for an automation is its sponsor', async () => {
    expect(await folders(server(true, { userId: 'anna' }))).toBe(1);
    expect(await folders(server(true, { userId: 'cleo' }))).toBe(0);
  });

  it('gives a turn without a person nothing, and the single operator the folder level', async () => {
    expect(await folders(server(true, undefined))).toBe(0);
    expect(await folders(server(false, undefined))).toBe(1);
  });
});
