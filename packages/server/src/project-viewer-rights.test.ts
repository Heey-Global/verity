import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ADMINISTRATOR_VIEWER, createProjectViewerRights } from './project-viewer-rights.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});

const PROJECTS = ['own', 'shared', 'readonly', 'control', 'foreign'] as const;

beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.db
    .insertInto('users')
    .values([
      { id: 'admin', role: 'administrator', status: 'active', display_name: 'admin' },
      { id: 'member', role: 'member', status: 'active', display_name: 'member' },
      { id: 'gone', role: 'member', status: 'disabled', display_name: 'gone' },
    ])
    .execute();
  for (const id of PROJECTS)
    await ctx.db
      .insertInto('projects')
      .values({
        id,
        owner: 'acme',
        repo: id,
        container_name: `verity-acme--${id}`,
        state: 'active',
        created_by_user_id: ['own', 'control'].includes(id) ? 'member' : 'admin',
        ...(id === 'control' ? { kind: 'control_plane' } : {}),
      })
      .execute();
  const membership = (
    user_id: string,
    project_id: string,
    rights: { execute?: boolean; code?: boolean; manage?: boolean },
  ) => ({
    user_id,
    project_id,
    can_read: true,
    can_execute: rights.execute ?? false,
    can_code: rights.code ?? false,
    can_manage: rights.manage ?? false,
  });
  await ctx.db
    .insertInto('project_memberships')
    .values([
      membership('member', 'own', { execute: true, code: true, manage: true }),
      membership('member', 'shared', { execute: true, code: true }),
      membership('member', 'readonly', {}),
      // A member never holds rights in Verity Control, whatever the row says.
      membership('member', 'control', { execute: true, code: true, manage: true }),
      membership('gone', 'shared', { execute: true, code: true, manage: true }),
    ])
    // Creating a project already made its creator a member.
    .onConflict((conflict) =>
      conflict.columns(['project_id', 'user_id']).doUpdateSet((row) => ({
        can_execute: row.ref('excluded.can_execute'),
        can_code: row.ref('excluded.can_code'),
        can_manage: row.ref('excluded.can_manage'),
      })),
    )
    .execute();
});

const rights = (accounts = true) => createProjectViewerRights(ctx.store, () => accounts);

describe('a viewer’s project rights', () => {
  it('reads the whole list exactly as each project would answer on its own', async () => {
    // The list is one membership read; detail asks each right on its own. If
    // the two drift, a button shows on the Home row and vanishes on the page.
    for (const viewer of ['member', 'gone', 'admin']) {
      const listed = await rights().inProjects(viewer, PROJECTS);
      for (const project of PROJECTS)
        expect(listed.get(project), `${viewer} in ${project}`).toEqual(
          await rights().inProject(viewer, project),
        );
    }
  });

  it('tells a member’s rights apart per project', async () => {
    const listed = await rights().inProjects('member', PROJECTS);
    expect(listed.get('own')).toMatchObject({ canManage: true, canDelete: true });
    expect(listed.get('shared')).toMatchObject({
      canExecute: true,
      canCode: true,
      canManage: false,
      canDelete: false,
    });
    expect(listed.get('readonly')).toMatchObject({ canExecute: false, canCode: false });
    expect(listed.get('control')).toMatchObject({ canExecute: false, canManage: false });
    expect(listed.get('foreign')?.isAdministrator).toBe(false);
  });

  it('gives administrators and an instance without accounts every right', async () => {
    expect((await rights().inProjects('admin', ['foreign'])).get('foreign')).toBe(
      ADMINISTRATOR_VIEWER,
    );
    expect(await rights(false).inProject('member', 'readonly')).toBe(ADMINISTRATOR_VIEWER);
  });

  it('gives no one but administrators rights outside a project', async () => {
    expect(await rights().outsideProjects('admin')).toBe(ADMINISTRATOR_VIEWER);
    expect(await rights().outsideProjects('member')).toEqual({
      canExecute: false,
      canCode: false,
      canManage: false,
      isAdministrator: false,
      canDelete: false,
    });
  });
});
