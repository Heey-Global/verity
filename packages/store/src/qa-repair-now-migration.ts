import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * The user's "Repair now" on a case (docs/ci-supervision.md): one try of the
 * revision it names, started at once, also while QA only watches. The grant is
 * used up by the repair it starts and lapses after an hour.
 */
export const qaRepairNowMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table qa_issues add column repair_now_revision text, add column repair_now_at timestamptz`.execute(
      db,
    );
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`alter table qa_issues drop column repair_now_revision, drop column repair_now_at`.execute(
      db,
    );
  },
};
