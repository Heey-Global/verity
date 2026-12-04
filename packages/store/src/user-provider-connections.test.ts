import { sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createSecretCipher } from './crypto.js';
import { migrationProvider } from './migrations.js';
import { EventStore } from './store.js';
import { createRawDb, createTestDb, truncateAll, type TestDb } from './testing.js';
import { UserProviderConnectionStore } from './user-provider-connections.js';

const ADMIN = '00000000-0000-4000-8000-000000000001';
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

// One person's provider account must never answer for another, and the stored
// value must not be readable without the key.
it("keeps each person's provider accounts to themselves, encrypted at rest", async () => {
  const connections = new UserProviderConnectionStore(ctx.db, createSecretCipher('cd'.repeat(32)));
  await connections.set('lena', 'codex', { credential: '{"tokens":"lena"}' });
  await connections.set(ADMIN, 'codex', { credential: '{"tokens":"admin"}' });
  await connections.set('lena', 'opencode', {
    credential: 'sk-lena',
    baseUrl: 'https://llm.example/v1',
    models: '["m1"]',
  });

  expect((await connections.get('lena', 'codex'))?.credential).toBe('{"tokens":"lena"}');
  expect(await connections.get('lena', 'claude')).toBeUndefined();
  expect((await connections.status('lena')).map((s) => s.provider)).toEqual(['codex', 'opencode']);
  expect((await connections.listByProvider('codex')).map((c) => c.userId).sort()).toEqual([
    ADMIN,
    'lena',
  ]);
  const raw = await ctx.db.selectFrom('provider_connections').select('credential').execute();
  expect(raw.map((row) => row.credential).join()).not.toMatch(/lena|admin|sk-/u);

  await connections.delete('lena', 'codex');
  expect(await connections.get('lena', 'codex')).toBeUndefined();
  expect((await connections.get(ADMIN, 'codex'))?.credential).toBe('{"tokens":"admin"}');
});

// A second account must never take over a turn the person did not move to it,
// and someone else's account id must never select anything for them.
it('keeps several accounts per person and provider with one default', async () => {
  const connections = new UserProviderConnectionStore(ctx.db, createSecretCipher('cd'.repeat(32)));
  const first = await connections.add('lena', 'claude', { credential: 'first', label: 'Pro' });
  const second = await connections.add('lena', 'claude', { credential: 'second', label: 'Max' });
  const admins = await connections.add(ADMIN, 'claude', { credential: 'admin' }, 'never');

  expect((await connections.get('lena', 'claude'))?.id).toBe(first);
  // Only one's own account, of the right provider, is ever theirs.
  expect((await connections.getById(second))?.userId).toBe('lena');
  expect((await connections.getById(admins))?.userId).toBe(ADMIN);
  // An administrator's extra account is not their default: their turns keep
  // the instance login until they choose otherwise.
  expect(await connections.get(ADMIN, 'claude')).toBeUndefined();

  expect(await connections.setDefault('lena', 'claude', admins)).toBe(false);
  expect(await connections.setDefault('lena', 'claude', second)).toBe(true);
  expect((await connections.status('lena')).map((c) => [c.label, c.isDefault, c.kind])).toEqual([
    ['Pro', false, 'personal'],
    ['Max', true, 'personal'],
  ]);

  // A new sign-in replaces the default's login instead of adding an account.
  await connections.set('lena', 'claude', { credential: 'second-again' });
  expect((await connections.connectionsOf('lena', 'claude')).map((c) => c.credential)).toEqual([
    'first',
    'second-again',
  ]);
  // A refresh written back late loses against the newer login.
  expect(await connections.updateCredential(second, { credential: 'stale' }, 'second')).toBe(false);
  expect(await connections.updateCredential(second, { credential: 'fresh' }, 'second-again')).toBe(
    true,
  );

  // Removing the default promotes the remaining account; nobody else's counts.
  expect(await connections.remove('lena', admins)).toBe(false);
  expect(await connections.remove('lena', second)).toBe(true);
  expect((await connections.get('lena', 'claude'))?.id).toBe(first);
  await connections.delete('lena', 'claude');
  expect(await connections.status('lena')).toEqual([]);
  expect(await connections.getById(admins)).toMatchObject({ userId: ADMIN, isDefault: false });
  // Removing an account that was not the default never makes another one the
  // default: the administrator stays on the instance login.
  const adminsSecond = await connections.add(ADMIN, 'claude', { credential: 'b' }, 'never');
  expect(await connections.remove(ADMIN, adminsSecond)).toBe(true);
  expect(await connections.get(ADMIN, 'claude')).toBeUndefined();
});

it('remembers the account chosen with a session model', async () => {
  const connections = ctx.store.userProviderConnections;
  const id = await connections.add('lena', 'codex', { credential: 'x' });
  await ctx.store.createSession({ sessionId: 's1', worktree: '/s1', model: 'm' });
  const session = { id: 's1' };
  await connections.setSessionModel(session.id, 'lena', 'codex/gpt-5.5', id);
  expect(await connections.sessionConnection(session.id, 'lena')).toBe(id);
  // Switching only the model keeps the account: dropping it would silently move
  // the person's turns back to their default account.
  await connections.setSessionModel(session.id, 'lena', 'codex/gpt-5.4');
  expect(await connections.sessionConnection(session.id, 'lena')).toBe(id);
  expect(await connections.sessionModel(session.id, 'lena')).toBe('codex/gpt-5.4');
  // Only an explicit null goes back to the default.
  await connections.setSessionModel(session.id, 'lena', 'codex/gpt-5.5', null);
  expect(await connections.sessionConnection(session.id, 'lena')).toBeNull();
  // A removed account leaves the session on the person's default.
  await connections.setSessionModel(session.id, 'lena', 'codex/gpt-5.5', id);
  await connections.remove('lena', id);
  expect(await connections.sessionConnection(session.id, 'lena')).toBeNull();
});

it('preserves existing defaults on upgrade and refuses a lossy rollback', async () => {
  const raw = createRawDb();
  try {
    const migrator = new Migrator({ db: raw.db, provider: migrationProvider });
    const before = await migrator.migrateTo('0256_secret_usage_audit');
    if (before.error) throw new Error('Migration failed', { cause: before.error });
    const cipher = createSecretCipher('cd'.repeat(32));
    await sql`insert into users (id, role, status) values ('lena', 'member', 'active'),
      ('max', 'member', 'active') on conflict (id) do nothing`.execute(raw.db);
    for (const [user, provider, credential] of <const>[
      ['lena', 'claude', 'lena-claude'],
      ['lena', 'codex', 'lena-codex'],
      ['max', 'claude', 'max-claude'],
    ])
      await sql`insert into user_provider_connections (user_id, provider, credential)
        values (${user}, ${provider}, ${cipher.encrypt(credential)})`.execute(raw.db);
    const after = await migrator.migrateToLatest();
    if (after.error) throw new Error('Migration failed', { cause: after.error });
    const store = new EventStore(raw.db, cipher).userProviderConnections;
    expect((await store.get('lena', 'claude'))?.credential).toBe('lena-claude');
    expect((await store.get('lena', 'codex'))?.credential).toBe('lena-codex');
    expect(await store.get('max', 'claude')).toMatchObject({
      credential: 'max-claude',
      kind: 'personal',
      isDefault: true,
    });
    const secondary = await store.add('max', 'claude', { credential: 'secondary' });
    // Named, not one step down: later migrations stack on top of this one.
    const blocked = await migrator.migrateTo('0256_secret_usage_audit');
    expect(blocked.error).toMatchObject({ message: expect.stringContaining('would be lost') });
    expect(await store.getById(secondary)).toMatchObject({ credential: 'secondary' });

    await store.remove('max', secondary);
    const rollback = await migrator.migrateTo('0256_secret_usage_audit');
    if (rollback.error) throw new Error('Rollback failed', { cause: rollback.error });
    const rows = await sql<{ credential: string }>`select credential from user_provider_connections
      where user_id = 'max' and provider = 'claude'`.execute(raw.db);
    expect(rows.rows.map((row) => cipher.decrypt(row.credential))).toEqual(['max-claude']);
  } finally {
    await raw.close();
  }
});

it('keeps a default model per person and project', async () => {
  const connections = ctx.store.userProviderConnections;
  await connections.setProjectDefaultModel('lena', 'p1', 'gpt-5.5');
  expect(await connections.projectDefaultModel('lena', 'p1')).toBe('gpt-5.5');
  expect(await connections.projectDefaultModel(ADMIN, 'p1')).toBeNull();
  // The last model is kept beside the default without replacing it.
  await connections.setLastModel('lena', 'p1', 'claude-opus');
  expect(await connections.lastModel('lena', 'p1')).toBe('claude-opus');
  expect(await connections.projectDefaultModel('lena', 'p1')).toBe('gpt-5.5');
  expect(await connections.lastModel(ADMIN, 'p1')).toBeNull();
});

// The project's default model so far was set by the administrator; it becomes
// theirs, and nobody else inherits it.
it("makes the existing project default model the administrator's own on upgrade", async () => {
  const raw = createRawDb();
  try {
    const migrator = new Migrator({ db: raw.db, provider: migrationProvider });
    const before = await migrator.migrateTo('0215_project_sandbox_state');
    if (before.error) throw new Error('Migration failed', { cause: before.error });
    await sql`insert into users (id, role, status) values (${ADMIN}, 'administrator', 'active')
      on conflict (id) do nothing`.execute(raw.db);
    await new EventStore(raw.db).upsertProject({
      id: 'p1',
      owner: 'acme',
      repo: 'app',
      containerName: 'verity-acme--app',
      state: 'active',
    });
    await sql`insert into project_settings (project_id, default_model) values ('p1', 'claude-opus')
      on conflict (project_id) do update set default_model = excluded.default_model`.execute(
      raw.db,
    );
    const after = await migrator.migrateToLatest();
    if (after.error) throw new Error('Migration failed', { cause: after.error });
    const rows = await sql<{ user_id: string; default_model: string }>`
      select user_id, default_model from user_project_preferences`.execute(raw.db);
    expect(rows.rows).toEqual([{ user_id: ADMIN, default_model: 'claude-opus' }]);
    // Left on the project, it would keep choosing a model for everyone else.
    const project = await sql<{ default_model: string | null }>`
      select default_model from project_settings where project_id = 'p1'`.execute(raw.db);
    expect(project.rows).toEqual([{ default_model: null }]);
  } finally {
    await raw.close();
  }
});
