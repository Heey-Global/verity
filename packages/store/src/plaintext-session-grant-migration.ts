import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * A standing secret grant records which secrets its approval let a command read
 * as plaintext. Until now a plaintext approval could only be allowed once, so no
 * row carried that fact; a session grant for plaintext must cover exactly the
 * same plaintext set, and a grant made without the warning must never cover a
 * call that reads values. Existing rows get the empty set, which is what they
 * were approved for. The column has a default so an older server inserting rows
 * during a rolling upgrade still writes a valid, plaintext-free grant.
 */
export const plaintextSessionGrantMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table secret_provider_permissions
      add column plaintext text not null default ''`.execute(db);
    await sql`drop index secret_provider_permissions_brokered_v2_active_unique`.execute(db);
    await sql`
      CREATE UNIQUE INDEX secret_provider_permissions_brokered_v2_active_unique
      ON secret_provider_permissions (
        project_id,
        binding_id,
        secret_name,
        tool_id,
        scope,
        COALESCE(session_id, ''),
        COALESCE(user_id, ''),
        plaintext
      )
      WHERE state = 'active' AND issuer = 'brokered-prompt-v2'
    `.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    // A plaintext grant would cover plain calls once the column is gone.
    await sql`update secret_provider_permissions set state = 'revoked'
      where plaintext <> '' and state = 'active'`.execute(db);
    await sql`drop index secret_provider_permissions_brokered_v2_active_unique`.execute(db);
    await sql`
      CREATE UNIQUE INDEX secret_provider_permissions_brokered_v2_active_unique
      ON secret_provider_permissions (
        project_id,
        binding_id,
        secret_name,
        tool_id,
        scope,
        COALESCE(session_id, ''),
        COALESCE(user_id, '')
      )
      WHERE state = 'active' AND issuer = 'brokered-prompt-v2'
    `.execute(db);
    await sql`alter table secret_provider_permissions drop column plaintext`.execute(db);
  },
};
