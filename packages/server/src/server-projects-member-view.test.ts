// What an invited member is shown of the instance and a shared project
// (ADR 0023 §1). The app hides what these answers leave out; a regression here
// shows a member the instance's own project or offers controls the routes
// refuse, without any test of the routes themselves failing.
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createAuthTokenRegistry } from './auth.js';
import { bus, conductor, ctx } from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

type Rights = { execute: boolean; code: boolean; manage: boolean };

async function user(id: string, role: 'administrator' | 'member') {
  await ctx.db
    .insertInto('users')
    .values({ id, role, status: 'active' })
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
}

async function member(userId: string, projectId: string, rights: Rights) {
  await user(userId, 'member');
  await ctx.db
    .insertInto('project_memberships')
    .values({
      project_id: projectId,
      user_id: userId,
      can_read: true,
      can_execute: rights.execute,
      can_code: rights.code,
      can_manage: rights.manage,
    })
    .execute();
}

describe('a shared project as an invited member sees it', () => {
  let server: FastifyInstance;
  const tokens = new Map<string, string>();
  const get = (as: string, url: string) =>
    server.inject({ method: 'GET', url, headers: { authorization: `Bearer ${tokens.get(as)}` } });

  beforeEach(async () => {
    await ctx.store.upsertProject({
      id: 'p-shared',
      owner: 'acme',
      repo: 'shared',
      containerName: 'dev-acme-shared',
      state: 'active',
    });
    await ctx.store.updateVeritySettings({ advancedModeEnabled: true });
    await user('admin', 'administrator');
    await member('reader', 'p-shared', { execute: false, code: false, manage: false });
    await member('runner', 'p-shared', { execute: true, code: false, manage: false });
    await member('creator', 'p-shared', { execute: true, code: true, manage: true });
    // The store never rewrites a project's creator; set it as creation would.
    await sql`update projects set created_by_user_id = 'creator' where id = 'p-shared'`.execute(
      ctx.db,
    );
    const registry = await createAuthTokenRegistry(ctx.store, { enabled: true });
    for (const id of ['admin', 'reader', 'runner', 'creator'])
      tokens.set(id, (await registry.mintFor(id, id)).token);
    server = buildServer({ eventStore: ctx.store, bus, conductor, authRegistry: registry });
  });
  afterEach(async () => {
    await server.close();
  });

  it('lists Verity Control for administrators only', async () => {
    const kinds = async (as: string) =>
      (await get(as, '/projects')).json<{ id: string; kind?: string }[]>().map((p) => p.kind);
    expect(await kinds('admin')).toContain('control_plane');
    expect(await kinds('runner')).not.toContain('control_plane');
    expect((await get('runner', '/projects')).json<{ id: string }[]>().map((p) => p.id)).toEqual([
      'p-shared',
    ]);
  });

  it('marks the projects where the member cannot work with code', async () => {
    const shared = async (as: string) =>
      (await get(as, '/projects'))
        .json<{ id: string; viewerCanCode?: boolean }[]>()
        .find((p) => p.id === 'p-shared');
    expect(await shared('runner')).toMatchObject({ viewerCanCode: false });
    expect(await shared('creator')).not.toHaveProperty('viewerCanCode');
  });

  it('says who administers the instance and who may delete the project', async () => {
    const viewer = async (as: string) =>
      (await get(as, '/projects/p-shared')).json<{ viewer: unknown }>().viewer;
    expect(await viewer('admin')).toMatchObject({ isAdministrator: true, canDelete: true });
    expect(await viewer('creator')).toMatchObject({ isAdministrator: false, canDelete: true });
    // Managing the team is not owning the project: DELETE refuses a non-creator.
    expect(await viewer('runner')).toEqual({
      canExecute: true,
      canCode: false,
      canManage: false,
      isAdministrator: false,
      canDelete: false,
    });
  });

  it('carries the same rights on the project row and in its sessions as on the project page', async () => {
    await ctx.store.createSession({
      sessionId: 's-shared',
      worktree: '/wt/s-shared',
      model: 'm',
      projectId: 'p-shared',
    });
    // The list shows an administrator only projects they belong to; belonging
    // without any project right must still report every right.
    await member('admin', 'p-shared', { execute: false, code: false, manage: false });
    // Home gates its buttons by the row, the session screen by the session and
    // the project page by the detail; one disagreeing offers a refused action.
    for (const as of ['admin', 'reader', 'runner', 'creator']) {
      const page = (await get(as, '/projects/p-shared')).json<{ viewer: unknown }>().viewer;
      const row = (await get(as, '/projects'))
        .json<{ id: string; viewer?: unknown }[]>()
        .find((p) => p.id === 'p-shared');
      expect(row?.viewer, as).toEqual(page);
      expect((await get(as, '/sessions/s-shared')).json<{ viewer: unknown }>().viewer, as).toEqual(
        page,
      );
    }
  });

  it('offers models to members, but a project only to those who may run turns in it', async () => {
    expect((await get('runner', '/models')).statusCode).toBe(200);
    expect((await get('runner', '/models?projectId=p-shared')).statusCode).toBe(200);
    expect((await get('reader', '/models?projectId=p-shared')).statusCode).toBe(403);
  });
});
