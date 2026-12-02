import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * The raw observations QA's weekly numbers are computed from (docs/ci-supervision.md):
 * workflow runs, merged pull requests and the repository's workflows, collected
 * once a day without a model. Weeks and comparisons are derived when read, so a
 * change to how a number is counted never needs a backfill. Rows older than 90
 * days are pruned by the collector.
 */
export const qaMetricsMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table qa_ci_runs (
      project_id text not null references projects(id) on delete cascade,
      run_id text not null,
      workflow_id text not null,
      event text not null,
      branch text,
      sha text not null,
      pull_requests jsonb not null default '[]',
      attempt integer not null default 1,
      status text not null check (status in ('pending', 'completed')),
      conclusion text,
      first_conclusion text,
      created_at timestamptz not null,
      started_at timestamptz,
      completed_at timestamptz,
      failed_jobs jsonb,
      detailed boolean not null default false,
      primary key (project_id, run_id)
    )`.execute(db);
    await sql`create index qa_ci_runs_project_created on qa_ci_runs (project_id, created_at)`.execute(
      db,
    );
    // Retention prunes every project at once.
    await sql`create index qa_ci_runs_created on qa_ci_runs (created_at)`.execute(db);
    await sql`create table qa_merges (
      project_id text not null references projects(id) on delete cascade,
      number integer not null,
      merged_at timestamptz not null,
      sha text,
      primary key (project_id, number)
    )`.execute(db);
    await sql`create index qa_merges_merged on qa_merges (merged_at)`.execute(db);
    await sql`create table qa_workflows (
      project_id text not null references projects(id) on delete cascade,
      workflow_id text not null,
      name text not null,
      path text not null,
      release_trigger boolean not null default false,
      primary key (project_id, workflow_id)
    )`.execute(db);
    await sql`create table qa_metrics_state (
      project_id text primary key references projects(id) on delete cascade,
      default_branch text,
      attempts_known boolean not null default true,
      runs_since timestamptz,
      merges_since timestamptz,
      collected_at timestamptz,
      attempted_at timestamptz,
      error text
    )`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table qa_metrics_state`.execute(db);
    await sql`drop table qa_workflows`.execute(db);
    await sql`drop table qa_merges`.execute(db);
    await sql`drop table qa_ci_runs`.execute(db);
  },
};
