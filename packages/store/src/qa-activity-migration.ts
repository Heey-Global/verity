import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * What QA did in a project, in order (docs/ci-supervision.md): a failure it saw,
 * a repair it started, a check that turned green, a stop that waits for the user
 * and the user's answer. Only the QA page reads it; entries older than 30 days
 * are pruned.
 */
export const qaActivityMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table qa_activity (
      id bigserial primary key,
      project_id text not null references projects(id) on delete cascade,
      at timestamptz not null default now(),
      kind text not null check (kind in ('failed', 'repair_started', 'fixed', 'needs_you', 'decided')),
      resource text not null,
      issue_id text,
      session_id text,
      detail text
    )`.execute(db);
    await sql`create index qa_activity_project_at on qa_activity (project_id, at desc)`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table qa_activity`.execute(db);
  },
};
