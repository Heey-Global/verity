import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Escrow of the Safe master key (ADR 0035). The current escrow is one row: the master
 * key encrypted for the backup recovery key, stored here so that every snapshot holds
 * the escrow that matches it. The events keep what happened without any ciphertext, so
 * an envelope for a replaced, possibly exposed recovery key does not linger in later
 * snapshots.
 */
export const safeKeyEscrowMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table safe_key_escrow (
      id smallint primary key check (id = 1),
      master_key_id text not null check (master_key_id ~ '^msk_[0-9a-f]{16}$'),
      key_generation integer not null check (key_generation > 0),
      recipient_fingerprint text not null check (recipient_fingerprint ~ '^[0-9a-f]{64}$'),
      envelope text not null check (envelope <> ''),
      escrowed_at timestamptz not null default now()
    )`.execute(db);
    await sql`create table safe_key_escrow_events (
      id bigserial primary key,
      reason text not null check (reason in ('initial', 'unchanged', 'replacement')),
      master_key_id text not null,
      key_generation integer not null check (key_generation > 0),
      recipient_fingerprint text not null check (recipient_fingerprint ~ '^[0-9a-f]{64}$'),
      recorded_at timestamptz not null default now()
    )`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table safe_key_escrow_events`.execute(db);
    await sql`drop table safe_key_escrow`.execute(db);
  },
};
