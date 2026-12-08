import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Destinations of project secrets (ADR 0036): the HTTPS hosts a secret may reach. A
 * built-in secret's destinations go with the secret, a Doppler secret's with its
 * binding. They are kept apart from `safe_secrets` because a secret's version is bound
 * into its ciphertext, and a destination change must not create a version.
 */
export const secretDestinationsMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table secret_destinations (
      id uuid primary key default gen_random_uuid(),
      project_id text not null references projects(id) on delete cascade,
      secret_id text references safe_secrets(id) on delete cascade,
      binding_id text references project_doppler_bindings(id) on delete cascade,
      secret_name text check (secret_name ~ '^[A-Z][A-Z0-9_]*$' and length(secret_name) <= 128),
      destination text not null check (
        length(destination) <= 253
        and destination ~ '^(\\*\\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
      ),
      created_by text not null,
      created_at timestamptz not null default now(),
      check ((secret_id is null) = (binding_id is not null)),
      check ((binding_id is null) = (secret_name is null))
    )`.execute(db);
    await sql`create unique index secret_destinations_builtin
      on secret_destinations(secret_id, destination) where secret_id is not null`.execute(db);
    await sql`create unique index secret_destinations_doppler
      on secret_destinations(binding_id, secret_name, destination)
      where binding_id is not null`.execute(db);
    await sql`create index secret_destinations_project
      on secret_destinations(project_id)`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table secret_destinations`.execute(db);
  },
};
