import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * An invitation may carry one managed AI account (ADR 0023 §3a), which is
 * assigned to the invitee when they join — only if nobody holds it by then.
 * Removing the account leaves the invitation without one.
 */
export const invitationManagedAccountMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table project_invitations
      add column managed_connection_id text references provider_connections(id) on delete set null`.execute(
      db,
    );
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`alter table project_invitations drop column managed_connection_id`.execute(db);
  },
};
