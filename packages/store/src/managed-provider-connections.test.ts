import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createSecretCipher } from './crypto.js';
import { ProjectTeamError, ProjectTeamStore } from './project-team.js';
import { createTestDb, truncateAll, type TestDb } from './testing.js';
import { UserProviderConnectionStore } from './user-provider-connections.js';

// Managed AI accounts (ADR 0023 §3a): one holder at a time, and a holder's
// default never points at an account that no longer serves them.

const ADMIN = '00000000-0000-4000-8000-000000000001';
const cipher = () => createSecretCipher('cd'.repeat(32));
let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.db
    .insertInto('users')
    .values([
      { id: ADMIN, role: 'administrator', status: 'active' },
      { id: 'lena', role: 'member', status: 'active' },
      { id: 'mia', role: 'member', status: 'active' },
    ])
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
  await ctx.store.upsertProject({
    id: 'p1',
    owner: 'acme',
    repo: 'app',
    containerName: 'verity-acme--app',
    state: 'active',
  });
});

const accounts = () => new UserProviderConnectionStore(ctx.db, cipher());
const options = { promotePrevious: () => true, newDefault: 'ifNone' as const };

it('gives a managed account to one person at a time and moves their default with it', async () => {
  const own = await accounts().add('lena', 'claude', { credential: 'own' });
  const managed = await accounts().addManaged(ADMIN, 'claude', { credential: 'm', label: 'Max' });
  // Free: nobody's account, and the administrator's turns never use it.
  expect((await accounts().getById(managed))?.userId).toBeNull();
  expect(await accounts().get(ADMIN, 'claude')).toBeUndefined();

  expect(await accounts().assign(managed, 'mia', options)).toEqual({ previous: null });
  expect((await accounts().get('mia', 'claude'))?.id).toBe(managed);
  expect((await accounts().connectionsOf('lena')).map((c) => c.id)).toEqual([own]);

  // Lena chooses it after it moves to her; Mia loses it and has nothing left.
  expect(await accounts().assign(managed, 'lena', options)).toEqual({ previous: 'mia' });
  await accounts().setDefault('lena', 'claude', managed);
  expect(await accounts().get('mia', 'claude')).toBeUndefined();
  expect((await accounts().connectionsOf('mia')).map((c) => c.id)).toEqual([]);

  // Freed while it was Lena's default: her own account takes over, never a
  // dangling default that refuses her turns.
  expect(await accounts().assign(managed, null, options)).toEqual({ previous: 'lena' });
  expect((await accounts().get('lena', 'claude'))?.id).toBe(own);
  expect(await accounts().listManaged()).toMatchObject([
    { id: managed, provider: 'claude', label: 'Max', assigneeId: null, managedBy: ADMIN },
  ]);
  expect(await accounts().assign(own, 'mia', options)).toBeUndefined();
});

it('removes a managed account and gives its holder their next account as default', async () => {
  const managed = await accounts().addManaged(ADMIN, 'codex', { credential: 'm' });
  await accounts().assign(managed, 'lena', options);
  const own = await accounts().add('lena', 'codex', { credential: 'own' });
  expect((await accounts().get('lena', 'codex'))?.id).toBe(managed);

  expect(await accounts().removeManaged(own, () => true)).toBeUndefined();
  expect(await accounts().removeManaged(managed, () => true)).toEqual({
    holder: 'lena',
    provider: 'codex',
  });
  expect((await accounts().get('lena', 'codex'))?.id).toBe(own);
  expect(await accounts().listManaged()).toEqual([]);
});

const team = () =>
  new ProjectTeamStore(
    () => ctx.db,
    () => cipher(),
  );

async function join(
  managedConnectionId: string,
  beforeConfirm: () => Promise<unknown> = async () => undefined,
): Promise<string> {
  const { invitation, secret } = await team().createInvitation({
    projectId: 'p1',
    inviterUserId: ADMIN,
    inviteeName: 'Noah',
    canExecute: true,
    managedConnectionId,
  });
  await team().markInvitationCreated(invitation.id, 'inv-1', invitation.expiresAt);
  await team().admitJoin({
    sessionId: 'session-r1',
    invitationId: 'inv-1',
    redemptionId: 'r1',
    projectId: 'p1',
    permissions: ['read', 'execute'],
  });
  const redeemed = await team().redeemInvitation({
    invitationId: 'inv-1',
    secret,
    redemptionId: 'r1',
    displayName: 'Noah',
  });
  await team().completeJoin(redeemed.token);
  // Pending until Uplink confirms: a join that never completes holds nothing.
  expect((await accounts().getById(managedConnectionId))?.userId).not.toBe(redeemed.userId);
  await beforeConfirm();
  expect(await team().confirmJoin('r1')).toBe(true);
  return redeemed.userId;
}

it('gives the invitee the managed account their invitation carried once they join', async () => {
  const managed = await accounts().addManaged(ADMIN, 'claude', { credential: 'm' });
  const noah = await join(managed);
  expect((await accounts().get(noah, 'claude'))?.id).toBe(managed);
});

it('never takes a managed account from whoever got it before the invitee joined', async () => {
  const managed = await accounts().addManaged(ADMIN, 'claude', { credential: 'm' });
  const noah = await join(managed, () => accounts().assign(managed, 'mia', options));
  expect((await accounts().getById(managed))?.userId).toBe('mia');
  expect(await accounts().get(noah, 'claude')).toBeUndefined();
});

it('gives nothing when the inviter is no longer an administrator by the time the invitee joins', async () => {
  const managed = await accounts().addManaged(ADMIN, 'claude', { credential: 'm' });
  const noah = await join(managed, () =>
    ctx.db.updateTable('users').set({ role: 'member' }).where('id', '=', ADMIN).execute(),
  );
  expect((await accounts().getById(managed))?.userId).toBeNull();
  expect(await accounts().get(noah, 'claude')).toBeUndefined();
});

it('lets only an administrator offer a free managed account with an edit right', async () => {
  const managed = await accounts().addManaged(ADMIN, 'claude', { credential: 'm' });
  const own = await accounts().add('lena', 'claude', { credential: 'own' });
  await ctx.db
    .insertInto('project_memberships')
    .values({
      project_id: 'p1',
      user_id: 'lena',
      can_read: true,
      can_execute: true,
      can_code: false,
      can_manage: true,
    })
    .execute();
  const offer = (inviterUserId: string, managedConnectionId: string, canExecute = true) =>
    team().createInvitation({
      projectId: 'p1',
      inviterUserId,
      inviteeName: 'Noah',
      canExecute,
      managedConnectionId,
    });
  await expect(offer('lena', managed)).rejects.toBeInstanceOf(ProjectTeamError);
  await expect(offer(ADMIN, own)).rejects.toBeInstanceOf(ProjectTeamError);
  await expect(offer(ADMIN, managed, false)).rejects.toBeInstanceOf(ProjectTeamError);
  await expect(offer(ADMIN, managed)).resolves.toBeDefined();
});
