import { sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createSecretCipher } from './crypto.js';
import { NetworkShareMemberError } from './network-share-member-access.js';
import { migrationProvider } from './migrations.js';
import { ProjectTeamError, ProjectTeamStore } from './project-team.js';
import { createRawDb, createTestDb, truncateAll, type TestDb } from './testing.js';

const ADMIN = '00000000-0000-4000-8000-000000000001';
let ctx: TestDb;
let connectionId: string;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});

const shares = () => ctx.store.networkShares;
const members = () => shares().members;

async function person(
  id: string,
  rights: { execute?: boolean; manage?: boolean; role?: 'member' | 'administrator' } = {},
) {
  await ctx.db
    .insertInto('users')
    .values({ id, role: rights.role ?? 'member', status: 'active', display_name: id })
    .execute();
  await ctx.db
    .insertInto('project_memberships')
    .values({
      project_id: 'p1',
      user_id: id,
      can_read: true,
      can_execute: rights.execute ?? true,
      can_code: rights.manage ?? false,
      can_manage: rights.manage ?? false,
    })
    .execute();
}

const grant = (
  path = 'Projects/Briefs',
  accessMode: 'none' | 'read-only' | 'read-write' = 'read-write',
) =>
  shares().grantFolder({
    projectId: 'p1',
    connectionId,
    path,
    name: path.split('/').at(-1)!,
    accessMode,
  }) as Promise<string>;

beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.db
    .insertInto('users')
    .values({ id: ADMIN, role: 'administrator', status: 'active' })
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
  await ctx.store.upsertProject({
    id: 'p1',
    owner: 'acme',
    repo: 'app',
    containerName: 'verity-acme--app',
    state: 'active',
  });
  connectionId = await shares().createConnection({
    label: 'Studio NAS',
    host: 'nas.lan',
    port: null,
    share: 'team',
    username: 'verity',
    password: 'pw',
  });
});

describe('roles', () => {
  it('gives owners the folder level and team members their own', async () => {
    await person('anna');
    await person('ben', { execute: false });
    await person('mia', { manage: true });
    await ctx.db
      .insertInto('users')
      .values({ id: 'root', role: 'administrator', status: 'active' })
      .execute();
    expect(await members().role('p1', ADMIN)).toBe('owner'); // the creator
    expect(await members().role('p1', 'mia')).toBe('owner');
    expect(await members().role('p1', 'root')).toBe('owner');
    expect(await members().role('p1', 'anna')).toBe('member');
    // Reading a project never reaches its network folders.
    expect(await members().role('p1', 'ben')).toBe('none');
    expect(await members().role('p1', 'stranger')).toBe('none');
    // The creator holds the project even without a membership row of their own.
    await ctx.db.deleteFrom('project_memberships').where('user_id', '=', ADMIN).execute();
    await ctx.db.updateTable('users').set({ role: 'member' }).where('id', '=', ADMIN).execute();
    expect(await members().role('p1', ADMIN)).toBe('owner');
    await ctx.db
      .updateTable('users')
      .set({ role: 'administrator' })
      .where('id', '=', ADMIN)
      .execute();
    await ctx.db
      .updateTable('users')
      .set({ status: 'disabled' })
      .where('id', '=', 'anna')
      .execute();
    expect(await members().role('p1', 'anna')).toBe('none');
  });

  it('lists only members who may work with agents and are not owners', async () => {
    await person('anna');
    await person('ben', { execute: false });
    await person('mia', { manage: true });
    expect((await members().teamMembers('p1')).map((member) => member.userId)).toEqual(['anna']);
  });
});

describe('levels', () => {
  it('sets, clears and refuses levels, and binds approvals to them', async () => {
    await person('anna');
    await person('ben', { execute: false });
    const folderId = await grant();
    const before = (await shares().projectFolder('p1', folderId))!.revision;
    expect(
      await members().setLevels('p1', folderId, [{ userId: 'anna', accessMode: 'read-only' }]),
    ).toBe(true);
    expect(await members().memberLevels('p1', 'anna')).toEqual(new Map([[folderId, 'read-only']]));
    // A changed level must end cards approved under the old one.
    expect((await shares().projectFolder('p1', folderId))!.revision).not.toBe(before);
    await members().setLevels('p1', folderId, [{ userId: 'anna', accessMode: 'read-write' }]);
    expect(await members().levels('p1')).toEqual([
      { folderId, userId: 'anna', accessMode: 'read-write' },
    ]);
    await members().setLevels('p1', folderId, [{ userId: 'anna', accessMode: 'none' }]);
    expect(await members().levels('p1')).toEqual([]);
    await expect(
      members().setLevels('p1', folderId, [{ userId: 'ben', accessMode: 'read-only' }]),
    ).rejects.toBeInstanceOf(NetworkShareMemberError);
    await expect(
      members().setLevels('p1', folderId, [{ userId: ADMIN, accessMode: 'read-only' }]),
    ).rejects.toBeInstanceOf(NetworkShareMemberError);
    expect(await members().setLevels('p1', 'elsewhere', [])).toBe(false);
  });

  it('lets a team member hold more than the owners', async () => {
    await person('anna');
    const folderId = await grant('Projects/Briefs', 'read-only');
    await members().setLevels('p1', folderId, [{ userId: 'anna', accessMode: 'read-write' }]);
    expect((await members().memberLevels('p1', 'anna')).get(folderId)).toBe('read-write');
  });

  it('sets levels with the grant, and drops them when the share moves elsewhere', async () => {
    await person('anna');
    const folderId = (await shares().grantFolder({
      projectId: 'p1',
      connectionId,
      path: 'Projects/Briefs',
      name: 'Briefs',
      accessMode: 'none',
      memberAccess: [{ userId: 'anna', accessMode: 'read-write' }],
    }))!;
    expect((await shares().projectFolder('p1', folderId))!.accessMode).toBe('none');
    expect((await members().memberLevels('p1', 'anna')).get(folderId)).toBe('read-write');
    const { invitation } = await new ProjectTeamStore(
      () => ctx.db,
      () => createSecretCipher('cd'.repeat(32)),
    ).createInvitation({
      projectId: 'p1',
      inviterUserId: ADMIN,
      inviteeName: 'Jordan',
      canExecute: true,
      networkShareAccess: [{ folderId, accessMode: 'read-write' }],
    });
    await shares().updateConnection(connectionId, { host: 'other.lan' });
    await shares().grantFolder({
      projectId: 'p1',
      connectionId,
      path: 'Projects/Briefs',
      name: 'Briefs',
    });
    expect(await members().memberLevels('p1', 'anna')).toEqual(new Map());
    // A pending invitation must not give a level on a share its inviter never chose.
    expect(
      await ctx.db
        .selectFrom('project_invitation_network_share_access')
        .where('invitation_id', '=', invitation.id)
        .selectAll()
        .execute(),
    ).toEqual([]);
  });

  it('goes with the membership, the right to edit and the folder', async () => {
    await person('anna');
    await person('ben');
    await person('cleo');
    const folderId = await grant();
    await members().setLevels('p1', folderId, [
      { userId: 'anna', accessMode: 'read-write' },
      { userId: 'ben', accessMode: 'read-only' },
      { userId: 'cleo', accessMode: 'read-only' },
    ]);
    await ctx.db.deleteFrom('project_memberships').where('user_id', '=', 'anna').execute();
    // Losing Edit clears the levels, so giving it back starts from no access.
    await ctx.db
      .updateTable('project_memberships')
      .set({ can_execute: false })
      .where('user_id', '=', 'ben')
      .execute();
    await ctx.db
      .updateTable('project_memberships')
      .set({ can_execute: true })
      .where('user_id', '=', 'ben')
      .execute();
    expect((await members().levels('p1')).map((level) => level.userId)).toEqual(['cleo']);
    // Managing takes the owners' level; becoming a plain member again starts from none.
    await ctx.db
      .updateTable('project_memberships')
      .set({ can_manage: true, can_code: true })
      .where('user_id', '=', 'cleo')
      .execute();
    await ctx.db
      .updateTable('project_memberships')
      .set({ can_manage: false })
      .where('user_id', '=', 'cleo')
      .execute();
    expect(await members().memberLevels('p1', 'cleo')).toEqual(new Map());
    await shares().removeFolder('p1', folderId);
    expect(await members().levels('p1')).toEqual([]);
  });
});

describe('invitations', () => {
  const team = () =>
    new ProjectTeamStore(
      () => ctx.db,
      () => createSecretCipher('cd'.repeat(32)),
    );

  async function join(
    networkShareAccess: { folderId: string; accessMode: 'none' | 'read-only' | 'read-write' }[],
  ) {
    const { invitation, secret } = await team().createInvitation({
      projectId: 'p1',
      inviterUserId: ADMIN,
      inviteeName: 'Jordan',
      canExecute: true,
      networkShareAccess,
    });
    await team().markInvitationCreated(invitation.id, 'inv-1', invitation.expiresAt);
    await team().admitJoin({
      sessionId: 'session-r1',
      invitationId: 'inv-1',
      redemptionId: 'r1',
      projectId: 'p1',
      permissions: ['read', 'execute'],
    });
    const { userId } = await team().redeemInvitation({
      invitationId: 'inv-1',
      secret,
      redemptionId: 'r1',
      displayName: 'Jordan',
    });
    return userId;
  }

  it('gives the invitee the chosen levels on joining', async () => {
    const briefs = await grant('Projects/Briefs');
    const archive = await grant('Archive');
    const removed = await grant('Old');
    const userId = await join([
      { folderId: briefs, accessMode: 'read-write' },
      { folderId: archive, accessMode: 'none' },
      { folderId: removed, accessMode: 'read-only' },
    ]);
    // A folder removed before the join gives nothing.
    await shares().removeFolder('p1', removed);
    expect(await members().memberLevels('p1', userId)).toEqual(new Map([[briefs, 'read-write']]));
  });

  it('refuses levels for someone who may not edit, or for another project’s folder', async () => {
    const briefs = await grant();
    await expect(
      team().createInvitation({
        projectId: 'p1',
        inviterUserId: ADMIN,
        inviteeName: 'Jordan',
        canExecute: false,
        networkShareAccess: [{ folderId: briefs, accessMode: 'read-only' }],
      }),
    ).rejects.toBeInstanceOf(ProjectTeamError);
    await expect(
      team().createInvitation({
        projectId: 'p1',
        inviterUserId: ADMIN,
        inviteeName: 'Jordan',
        canExecute: true,
        networkShareAccess: [{ folderId: 'not-here', accessMode: 'read-only' }],
      }),
    ).rejects.toBeInstanceOf(ProjectTeamError);
  });
});

it('keeps every existing member’s access when upgrading', async () => {
  const raw = createRawDb();
  try {
    const all = await migrationProvider.getMigrations();
    const names = Object.keys(all);
    const target = names.indexOf('0247_network_share_member_access');
    const released = Object.fromEntries(Object.entries(all).slice(0, target));
    expect(
      (
        await new Migrator({
          db: raw.db,
          provider: { getMigrations: async () => released },
        }).migrateToLatest()
      ).error,
    ).toBeUndefined();
    await sql`insert into users (id, role, status) values ('anna', 'member', 'active'), ('ben', 'member', 'active')
      on conflict do nothing`.execute(raw.db);
    await sql`insert into projects (id, owner, repo, container_name, state)
      values ('p1', 'acme', 'app', 'verity-acme--app', 'active')`.execute(raw.db);
    await sql`insert into project_memberships (project_id, user_id, can_read, can_execute, can_code, can_manage)
      values ('p1', 'anna', true, true, false, false), ('p1', 'ben', true, false, false, false)`.execute(
      raw.db,
    );
    await sql`insert into network_share_connections (id, label, host, share, username, password, target_revision)
      values ('c1', 'NAS', 'nas.lan', 'team', 'v', 'x', 'r1')`.execute(raw.db);
    await sql`insert into project_network_share_folders
        (id, project_id, connection_id, connection_target_revision, path, name, access_mode, revision)
      values ('f1', 'p1', 'c1', 'r1', 'Briefs', 'Briefs', 'read-write', 'v1'),
             ('f2', 'p1', 'c1', 'r1', 'Archive', 'Archive', 'read-only', 'v1')`.execute(raw.db);
    expect(
      (
        await new Migrator({ db: raw.db, provider: migrationProvider }).migrateTo(
          '0247_network_share_member_access',
        )
      ).error,
    ).toBeUndefined();
    const { rows } = await sql<{ folder_id: string; user_id: string; access_mode: string }>`
      select folder_id, user_id, access_mode from project_network_share_member_access
      order by folder_id`.execute(raw.db);
    // Anna may edit and keeps both folders as they were; Ben only reads the project.
    expect(rows).toEqual([
      { folder_id: 'f1', user_id: 'anna', access_mode: 'read-write' },
      { folder_id: 'f2', user_id: 'anna', access_mode: 'read-only' },
    ]);
    const down = await new Migrator({ db: raw.db, provider: migrationProvider }).migrateTo(
      '0246_session_pr_open_observations',
    );
    expect(down.error).toBeUndefined();
  } finally {
    await raw.close();
  }
});
