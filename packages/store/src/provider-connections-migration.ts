import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Several AI accounts per person and provider, and accounts an administrator
 * provides (ADR 0023 §3a). Each account is one row with its own id, so a turn,
 * a usage probe and a refreshed login all name the account they belong to.
 *
 * A personal account belongs to `owner_id` and goes with its owner. A managed
 * account is signed in by an administrator and assigned to at most one person
 * through `assignee_id`: one column, so it can never serve two people at once,
 * and it survives its assignee's removal unassigned rather than being deleted
 * with them.
 *
 * Every existing account is copied as its person's personal account and becomes
 * their default for the provider, so nothing changes for anyone on upgrade.
 */
export const providerConnectionsMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table provider_connections (
      id text primary key,
      provider text not null check (provider in ('claude', 'codex', 'opencode')),
      kind text not null check (kind in ('personal', 'managed')),
      owner_id text references users(id) on delete cascade,
      assignee_id text references users(id) on delete set null,
      label text,
      credential text not null,
      base_url text,
      models text,
      managed_by text references users(id) on delete set null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      check (
        (kind = 'personal' and owner_id is not null and assignee_id is null)
        or (kind = 'managed' and owner_id is null)
      )
    )`.execute(db);
    await sql`create index provider_connections_owner on provider_connections (owner_id, provider)`.execute(
      db,
    );
    await sql`create index provider_connections_assignee on provider_connections (assignee_id, provider)`.execute(
      db,
    );
    // The account new sessions of this person start on. Removing the account
    // removes the choice; the store then promotes another of theirs.
    await sql`create table user_provider_defaults (
      user_id text not null references users(id) on delete cascade,
      provider text not null check (provider in ('claude', 'codex', 'opencode')),
      connection_id text not null references provider_connections(id) on delete cascade,
      primary key (user_id, provider)
    )`.execute(db);
    // The account a person chose for one session. A removed account falls back
    // to their default rather than to anyone else's.
    await sql`alter table session_user_models
      add column connection_id text references provider_connections(id) on delete set null`.execute(
      db,
    );
    await sql`insert into provider_connections
        (id, provider, kind, owner_id, credential, base_url, models, created_at, updated_at)
      select gen_random_uuid()::text, provider, 'personal', user_id, credential, base_url,
        models, updated_at, updated_at
      from user_provider_connections`.execute(db);
    await sql`insert into user_provider_defaults (user_id, provider, connection_id)
      select owner_id, provider, id from provider_connections`.execute(db);
    await sql`drop table user_provider_connections`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    const unrepresentable = await sql`select 1 from provider_connections c
      where c.kind <> 'personal' or not exists (
        select 1 from user_provider_defaults d
        where d.connection_id = c.id and d.user_id = c.owner_id and d.provider = c.provider
      )
      limit 1`.execute(db);
    if (unrepresentable.rows.length > 0) {
      throw new Error(
        'Cannot revert provider connections while accounts without a personal default would be lost',
      );
    }

    await sql`create table user_provider_connections (
      user_id text not null references users(id) on delete cascade,
      provider text not null check (provider in ('claude', 'codex', 'opencode')),
      credential text not null,
      base_url text,
      models text,
      updated_at timestamptz not null default now(),
      primary key (user_id, provider)
    )`.execute(db);
    // Only each person's default personal account fits the old shape.
    await sql`insert into user_provider_connections
        (user_id, provider, credential, base_url, models, updated_at)
      select c.owner_id, c.provider, c.credential, c.base_url, c.models, c.updated_at
      from provider_connections c
      join user_provider_defaults d on d.connection_id = c.id and d.user_id = c.owner_id
        and d.provider = c.provider`.execute(db);
    await sql`alter table session_user_models drop column connection_id`.execute(db);
    await sql`drop table user_provider_defaults`.execute(db);
    await sql`drop table provider_connections`.execute(db);
  },
};
