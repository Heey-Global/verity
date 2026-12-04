import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * The one repair session QA works a case in (docs/ci-supervision.md): every try
 * and every later failure of the same case goes back to it. Two days after the
 * case is resolved the session is archived; a new failure of the case brings it
 * back. The session itself is never deleted with the case.
 */
export const qaCaseSessionsMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table qa_case_sessions (
      issue_id text primary key references qa_issues(id) on delete cascade,
      project_id text not null references projects(id) on delete cascade,
      session_id text not null unique,
      created_at timestamptz not null default now(),
      archived_at timestamptz
    )`.execute(db);
    await sql`create index qa_case_sessions_project on qa_case_sessions (project_id)`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table qa_case_sessions`.execute(db);
  },
};
