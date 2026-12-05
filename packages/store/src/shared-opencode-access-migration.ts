import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Shared OpenCode access (ADR 0023 §3b): one upstream provider key an
 * administrator provides to selected people, or to every member. It lives apart
 * from `provider_connections` on purpose: those rows each serve at most one
 * person, and every query over them relies on that. `singleton` keeps it to one
 * access per instance.
 *
 * `shared_opencode_turns` records each OpenCode turn the access served, with the
 * person and model, so its use can be told apart per person. Tokens are filled in
 * from the turn's result; a turn that never finished keeps zeros.
 */
export const sharedOpenCodeAccessMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table shared_opencode_access (
      id text primary key,
      singleton boolean not null default true unique check (singleton),
      label text,
      credential text not null,
      base_url text not null,
      models text,
      all_members boolean not null default false,
      managed_by text references users(id) on delete set null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db);
    await sql`create table shared_opencode_grants (
      access_id text not null references shared_opencode_access(id) on delete cascade,
      user_id text not null references users(id) on delete cascade,
      created_at timestamptz not null default now(),
      primary key (access_id, user_id)
    )`.execute(db);
    await sql`create table shared_opencode_turns (
      id text primary key,
      access_id text not null references shared_opencode_access(id) on delete cascade,
      user_id text not null references users(id) on delete cascade,
      session_id text not null,
      model text not null,
      started_at timestamptz not null default now(),
      finished_at timestamptz,
      input_tokens bigint not null default 0,
      output_tokens bigint not null default 0,
      cache_read_tokens bigint not null default 0,
      cache_creation_tokens bigint not null default 0
    )`.execute(db);
    await sql`create index shared_opencode_turns_started on shared_opencode_turns (access_id, started_at)`.execute(
      db,
    );
    // At most one open turn per session: a result is never counted twice.
    await sql`create unique index shared_opencode_turns_open on shared_opencode_turns (session_id)
      where finished_at is null`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table shared_opencode_turns`.execute(db);
    await sql`drop table shared_opencode_grants`.execute(db);
    await sql`drop table shared_opencode_access`.execute(db);
  },
};

export const sharedOpenCodeTurnIdentityMigration = {
  async up(db: Kysely<unknown>): Promise<void> {
    // Legacy open rows have bookkeeping IDs unrelated to their runner attempts.
    // Preserve their historical counts without guessing which result was theirs.
    await sql`update shared_opencode_turns set finished_at = started_at where finished_at is null`.execute(
      db,
    );
    await sql`drop index shared_opencode_turns_open`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`update shared_opencode_turns set finished_at = now() where finished_at is null`.execute(
      db,
    );
    await sql`create unique index shared_opencode_turns_open on shared_opencode_turns (session_id)
      where finished_at is null`.execute(db);
  },
};
