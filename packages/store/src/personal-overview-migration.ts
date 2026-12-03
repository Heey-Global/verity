import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * A person's own stars and order on the overview (ADR 0023 §1), kept beside
 * their folded projects. A star left unset falls back to the session's shared
 * one, and a person without an order of their own sees the central order an
 * administrator keeps, so nothing moves or loses its star on upgrade.
 */
export const personalOverviewMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table user_view_state add column favorite boolean`.execute(db);
    // `group_key` is 'projects' for the project list, or the JSON of the
    // project id (`null` for sessions outside a project) for its sessions, as
    // `session_overview_order` keys them.
    await sql`create table user_overview_order (
      user_id text not null references users(id) on delete cascade,
      group_key text not null,
      project_id text references projects(id) on delete cascade,
      ids jsonb not null default '[]'::jsonb check (jsonb_typeof(ids) = 'array'),
      primary key (user_id, group_key)
    )`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table user_overview_order`.execute(db);
    await sql`alter table user_view_state drop column favorite`.execute(db);
  },
};
