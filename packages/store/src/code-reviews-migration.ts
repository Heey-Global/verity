import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Receipts of the code reviews the Server runs before a push
 * (docs/code-review-receipts.md): one row per review of a branch's state
 * `base_sha..head_sha`. A row records what ran and what it found; it never
 * holds a secret value, only the rule and place of a secret-scan finding.
 */
export const codeReviewsMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table code_reviews (
      id text primary key,
      project_id text not null references projects(id) on delete cascade,
      repository_id text not null,
      -- A receipt outlives its session: who passed what stays on record.
      session_id text references sessions(session_id) on delete set null,
      branch text not null,
      base_sha text not null,
      head_sha text not null,
      round integer not null check (round between 1 and 99),
      previous_id text references code_reviews(id) on delete set null,
      state text not null check (state in (
        'running', 'passed', 'changes_requested', 'disputed', 'round_limit',
        'secrets_found', 'failed', 'overridden'
      )),
      secret_findings jsonb not null default '[]',
      findings jsonb not null default '[]',
      triage jsonb not null default '[]',
      backend text not null,
      model text,
      diff_bytes integer not null default 0 check (diff_bytes >= 0),
      error text,
      overridden_by text,
      override_reason text,
      started_at timestamptz not null default now(),
      finished_at timestamptz,
      -- A receipt that clears its head never carries a secret-scan match.
      check (state not in ('passed', 'overridden') or secret_findings = '[]'::jsonb)
    )`.execute(db);
    await sql`create index code_reviews_branch
      on code_reviews(project_id, repository_id, branch, started_at desc)`.execute(db);
    await sql`create index code_reviews_head on code_reviews(repository_id, head_sha)`.execute(db);
    // One review at a time per session: a second start waits for the first.
    await sql`create unique index code_reviews_one_running
      on code_reviews(session_id) where state = 'running'`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table code_reviews`.execute(db);
  },
};
