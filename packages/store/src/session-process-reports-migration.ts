import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * A session's numbers-only process report, written once at its end (decision
 * 9af64707, docs/ci-supervision.md): times, counts and CI failure kinds, never
 * conversation content. It belongs to the project, not the session, so it
 * outlives the session's deletion; reports older than 90 days are pruned.
 */
export const sessionProcessReportsMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table session_process_reports (
      session_id text primary key,
      project_id text not null references projects(id) on delete cascade,
      outcome text not null check (outcome in ('merged', 'closed', 'deleted')),
      pr_number integer,
      session_started_at timestamptz not null,
      pr_opened_at timestamptz,
      ended_at timestamptz not null,
      turns integer not null,
      idle_seconds integer not null,
      ci_observed boolean not null,
      ci_runs integer not null,
      ci_failures integer not null,
      failure_kinds jsonb not null,
      rework_rounds integer not null,
      ci_wait_seconds integer,
      created_at timestamptz not null default now()
    )`.execute(db);
    await sql`create index session_process_reports_project on session_process_reports (project_id, ended_at)`.execute(
      db,
    );
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table session_process_reports`.execute(db);
  },
};
