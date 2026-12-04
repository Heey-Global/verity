import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Whether an account's sign-in still works (ADR 0023 §3a). Recorded where the
 * server already learns it — a provider refusing the account's token — so
 * administrators and the account's person can see that it needs signing in
 * again before a turn is refused. A new sign-in resets it to `ok`.
 */
export const providerSignInStateMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table provider_connections
      add column sign_in_state text not null default 'ok'
        check (sign_in_state in ('ok', 'expired')),
      add column sign_in_checked_at timestamptz`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`alter table provider_connections
      drop column sign_in_state,
      drop column sign_in_checked_at`.execute(db);
  },
};
