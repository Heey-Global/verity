import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * A project whose GitHub repository was deleted and recreated under the same name
 * still has the deleted repository's history in its clone. This row holds it back
 * from being pushed into the new repository: until the checkout is settled,
 * Verity never bootstraps an empty new repository from the old history unless an
 * operator chose `push`. Kept apart from `projects` so the marker survives a
 * restart without widening that table.
 */
export const projectCheckoutReplacementMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table project_checkout_replacements (
      project_id text primary key references projects(id) on delete cascade,
      previous_github_repository_id text not null
        check (previous_github_repository_id ~ '^[1-9][0-9]{0,14}$'),
      awaiting_decision boolean not null default false,
      decision text check (decision in ('push', 'start_empty')),
      created_at timestamptz not null default now()
    )`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table project_checkout_replacements`.execute(db);
  },
};
