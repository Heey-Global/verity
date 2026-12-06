import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

export type SafeKeyEscrowReason = 'initial' | 'unchanged' | 'replacement';

/** The current escrow of the Safe master key (ADR 0035). */
export interface SafeKeyEscrowRecord {
  masterKeyId: string;
  keyGeneration: number;
  recipientFingerprint: string;
  /** The `age` file, base64. */
  envelope: string;
  escrowedAt: Date;
}

/** One change of the escrow, as the Safe described it. */
export interface SafeKeyEscrowEvent {
  reason: SafeKeyEscrowReason;
  masterKeyId: string;
  keyGeneration: number;
  recipientFingerprint: string;
  recordedAt: Date;
}

/** The escrow facts the Server compares, without the envelope. */
type EscrowIdentity = Pick<
  SafeKeyEscrowRecord,
  'masterKeyId' | 'keyGeneration' | 'recipientFingerprint'
>;

function sameEscrow(a: EscrowIdentity, b: EscrowIdentity): boolean {
  return (
    a.masterKeyId === b.masterKeyId &&
    a.keyGeneration === b.keyGeneration &&
    a.recipientFingerprint === b.recipientFingerprint
  );
}

export class SafeKeyEscrowStore {
  constructor(private readonly db: Kysely<Database>) {}

  async current(): Promise<SafeKeyEscrowRecord | undefined> {
    const row = await this.db
      .selectFrom('safe_key_escrow')
      .selectAll()
      .where('id', '=', 1)
      .executeTakeFirst();
    return row === undefined
      ? undefined
      : {
          masterKeyId: row.master_key_id,
          keyGeneration: row.key_generation,
          recipientFingerprint: row.recipient_fingerprint,
          envelope: row.envelope,
          escrowedAt: row.escrowed_at,
        };
  }

  /**
   * Keeps a new escrow when it differs from the stored one in master key, key generation
   * or recipient, and records that change. An escrow equal to the stored one changes
   * nothing, so the envelope and its time stay those of the first such escrow. Returns
   * whether anything changed.
   */
  async record(
    input: EscrowIdentity & { reason: SafeKeyEscrowReason; envelope: string },
  ): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      // A missing row cannot be locked; serialize first escrows of concurrent writers.
      await sql`select pg_advisory_xact_lock(hashtext('safe_key_escrow'))`.execute(tx);
      const stored = await tx
        .selectFrom('safe_key_escrow')
        .select(['master_key_id', 'key_generation', 'recipient_fingerprint'])
        .where('id', '=', 1)
        .forUpdate()
        .executeTakeFirst();
      if (
        stored !== undefined &&
        sameEscrow(input, {
          masterKeyId: stored.master_key_id,
          keyGeneration: stored.key_generation,
          recipientFingerprint: stored.recipient_fingerprint,
        })
      )
        return false;
      const now = new Date().toISOString();
      const values = {
        master_key_id: input.masterKeyId,
        key_generation: input.keyGeneration,
        recipient_fingerprint: input.recipientFingerprint,
        envelope: input.envelope,
        escrowed_at: now,
      };
      await tx
        .insertInto('safe_key_escrow')
        .values({ id: 1, ...values })
        .onConflict((conflict) => conflict.column('id').doUpdateSet(values))
        .execute();
      await tx
        .insertInto('safe_key_escrow_events')
        .values({
          reason: input.reason,
          master_key_id: input.masterKeyId,
          key_generation: input.keyGeneration,
          recipient_fingerprint: input.recipientFingerprint,
          recorded_at: now,
        })
        .execute();
      return true;
    });
  }

  /**
   * Removes the current escrow unless it is for this recipient. The events stay. Used
   * when a new escrow failed, so a snapshot never carries one for a replaced key.
   */
  async discardUnless(recipientFingerprint: string): Promise<boolean> {
    const removed = await this.db
      .deleteFrom('safe_key_escrow')
      .where('id', '=', 1)
      .where('recipient_fingerprint', '<>', recipientFingerprint)
      .executeTakeFirst();
    return removed.numDeletedRows > 0n;
  }

  /** The newest changes first. */
  async events(limit = 20): Promise<SafeKeyEscrowEvent[]> {
    const rows = await this.db
      .selectFrom('safe_key_escrow_events')
      .selectAll()
      .orderBy('id', 'desc')
      .limit(Math.max(1, Math.min(limit, 100)))
      .execute();
    return rows.map((row) => ({
      reason: row.reason,
      masterKeyId: row.master_key_id,
      keyGeneration: row.key_generation,
      recipientFingerprint: row.recipient_fingerprint,
      recordedAt: row.recorded_at,
    }));
  }
}
