import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Whether an account's sign-in still works (ADR 0023 §3a). Recorded where the
 * server already learns it — a provider refusing the account's token — so
 * administrators and the account's person can see that it needs signing in
 * again before a turn is refused. A new sign-in resets it to `ok`.
 * `credential_changed_at` is when the login itself last changed, so a refusal
 * of an older login is not applied to a newer one; renaming or assigning the
 * account leaves it alone.
 */
export const providerSignInStateMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table provider_connections
      add column sign_in_state text not null default 'ok'
        check (sign_in_state in ('ok', 'expired')),
      add column sign_in_checked_at timestamptz,
      add column credential_changed_at timestamptz not null default now()`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`alter table provider_connections
      drop column sign_in_state,
      drop column sign_in_checked_at,
      drop column credential_changed_at`.execute(db);
  },
};
