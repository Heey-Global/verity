import { sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createSecretCipher } from './crypto.js';
import { migrationProvider } from './migrations.js';
import { EventStore } from './store.js';
import { createRawDb, createTestDb, truncateAll, type TestDb } from './testing.js';
import { SIGN_IN_CLOCK_SKEW_MS, UserProviderConnectionStore } from './user-provider-connections.js';

const ADMIN = '00000000-0000-4000-8000-000000000001';
let ctx: TestDb;
let connections: UserProviderConnectionStore;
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
    ])
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
  connections = new UserProviderConnectionStore(ctx.db, createSecretCipher('cd'.repeat(32)));
});

const stateOf = async (id: string) =>
  (await connections.status('lena')).find((account) => account.id === id)?.signIn;

// The change is reported once: a second refusal of the same token must not
// raise the administrator's audit event again.
it('records an expired sign-in once and clears it on a new sign-in', async () => {
  const id = await connections.add('lena', 'claude', { credential: 'old' });
  expect(await stateOf(id)).toBe('ok');

  expect(await connections.markSignIn(id, 'expired')).toBe('ok');
  expect(await connections.markSignIn(id, 'expired')).toBeUndefined();
  expect(await stateOf(id)).toBe('expired');

  await connections.updateCredential(id, { credential: 'new' });
  expect(await stateOf(id)).toBe('ok');
  expect(await connections.markSignIn(id, 'ok')).toBeUndefined();
});

it('reports the state of managed accounts to their administrators', async () => {
  const id = await connections.addManaged(ADMIN, 'codex', { credential: '{}' });
  await connections.assign(id, 'lena', { promotePrevious: () => true, newDefault: 'ifNone' });
  expect(await connections.markSignIn(id, 'expired')).toBe('ok');
  expect((await connections.listManaged())[0]).toMatchObject({ id, signIn: 'expired' });
  expect(await stateOf(id)).toBe('expired');
  expect(await connections.markSignIn(id, 'ok')).toBe('expired');
  expect((await connections.listManaged())[0]?.signIn).toBe('ok');
});

// A provider answering the old token after the person signed in again must not
// mark the new sign-in expired.
it('keeps a sign-in that is newer than the refusal', async () => {
  const id = await connections.add('lena', 'claude', { credential: 'old' });
  const observedAt = new Date(Date.now() - 60_000);
  await connections.updateCredential(id, { credential: 'new' });
  expect(await connections.markSignIn(id, 'expired', observedAt)).toBeUndefined();
  expect(await stateOf(id)).toBe('ok');
  expect(await connections.markSignIn(id, 'expired', new Date(Date.now() + 60_000))).toBe('ok');
});

// The server's clock is not the database's: a sign-in written moments before
// the observation, as the database tells time, may still be the newer one.
it('treats a sign-in within the clock tolerance as newer than the refusal', async () => {
  const id = await connections.add('lena', 'claude', { credential: 'new' });
  const justAfter = new Date(Date.now() + SIGN_IN_CLOCK_SKEW_MS / 2);
  expect(await connections.markSignIn(id, 'expired', justAfter)).toBeUndefined();
  expect(await stateOf(id)).toBe('ok');
});

// Only a new login makes an observation stale; renaming or reassigning the
// account must not swallow a refusal of the login it still has.
it('records a refusal observed before the account was renamed', async () => {
  const id = await connections.add('lena', 'claude', { credential: 'old' });
  await ctx.db
    .updateTable('provider_connections')
    .set({ credential_changed_at: new Date(Date.now() - 3_600_000).toISOString() })
    .where('id', '=', id)
    .execute();
  const observedAt = new Date(Date.now() - 60_000);
  await connections.rename(id, 'Pro');
  expect(await connections.markSignIn(id, 'expired', observedAt)).toBe('ok');
});

it('upgrades existing accounts as signed in and rolls back cleanly', async () => {
  const raw = createRawDb();
  try {
    const migrator = new Migrator({ db: raw.db, provider: migrationProvider });
    const before = await migrator.migrateTo('0258_invitation_managed_account');
    if (before.error) throw new Error('Migration failed', { cause: before.error });
    const cipher = createSecretCipher('cd'.repeat(32));
    await sql`insert into users (id, role, status) values ('max', 'member', 'active')
      on conflict (id) do nothing`.execute(raw.db);
    await sql`insert into provider_connections (id, provider, kind, owner_id, credential)
      values ('sign-in-upgrade', 'claude', 'personal', 'max', ${cipher.encrypt('c')})
      on conflict (id) do nothing`.execute(raw.db);
    const after = await migrator.migrateToLatest();
    if (after.error) throw new Error('Migration failed', { cause: after.error });
    const store = new EventStore(raw.db, cipher).userProviderConnections;
    const upgraded = (await store.status('max')).find((a) => a.id === 'sign-in-upgrade');
    expect(upgraded?.signIn).toBe('ok');
    await expect(
      sql`update provider_connections set sign_in_state = 'unknown'
        where id = 'sign-in-upgrade'`.execute(raw.db),
    ).rejects.toThrow();

    const rollback = await migrator.migrateTo('0258_invitation_managed_account');
    if (rollback.error) throw new Error('Rollback failed', { cause: rollback.error });
    const columns = await sql<{ column_name: string }>`select column_name
      from information_schema.columns where table_name = 'provider_connections'
        and column_name like 'sign_in%'`.execute(raw.db);
    expect(columns.rows).toEqual([]);
    const forward = await migrator.migrateToLatest();
    if (forward.error) throw new Error('Migration failed', { cause: forward.error });
    await sql`delete from provider_connections where id = 'sign-in-upgrade'`.execute(raw.db);
  } finally {
    await raw.close();
  }
});
