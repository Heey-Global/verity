import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Corrections of the issue a session works on (docs/session-issue-links.md).
 * Without a row the session follows its branch name, as before. One `chosen`
 * row per session at most; `removed` rows keep a branch from linking an issue
 * someone unlinked by hand.
 */
export const sessionIssueLinksMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table session_issue_links (
      session_id text not null references sessions(session_id) on delete cascade,
      repository_id text not null,
      number integer not null check (number > 0),
      kind text not null check (kind in ('chosen', 'removed')),
      created_at timestamptz not null default now(),
      primary key (session_id, repository_id, number)
    )`.execute(db);
    await sql`create unique index session_issue_links_one_chosen
      on session_issue_links(session_id) where kind = 'chosen'`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table session_issue_links`.execute(db);
  },
};
