import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from './schema.js';

/** A minted per-device API token as stored: an opaque public `id` (for listing/
 *  revoking), the SHA-256 `tokenHash` the gate matches against, and an optional
 *  human `label`. The raw token itself is never persisted. `lastSeenAt` is null
 *  until the device makes its first authenticated request after the server
 *  learned to stamp it. */
export interface AuthTokenRecord {
  expiresAt: number | null;
  id: string;
  userId: string;
  tokenHash: string;
  label: string | null;
  createdAt: number;
  lastSeenAt: number | null;
  /** Public Ed25519 key of the app installation or browser profile, once proven. */
  installationKey: string | null;
  /** Set while a new pairing has not made its first authenticated request; it
   *  lapses at this time. Null for confirmed pairings and every older row. */
  pendingUntil: number | null;
}

/** Advisory-lock namespace for per-installation serialisation (`'inst'` as int4). */
const INSTALLATION_LOCK_SPACE = 0x696e7374;

/** What confirming a pending pairing did. */
export type AuthTokenConfirmation =
  | { confirmed: true; replacedIds: string[] }
  | { confirmed: false; reason: 'missing' | 'expired' | 'already-confirmed' };

export class AuthTokenStore {
  private readonly backupRevocationListeners = new Set<() => Promise<void>>();

  /** Wake destination synchronization after commit; the DB outbox remains the durable authority. */
  subscribeBackupRevocations(listener: () => Promise<void>): () => void {
    this.backupRevocationListeners.add(listener);
    return () => {
      this.backupRevocationListeners.delete(listener);
    };
  }

  private async notifyBackupRevocations(): Promise<void> {
    // A destination outage must not undo or misreport an already committed token deletion.
    await Promise.allSettled(
      [...this.backupRevocationListeners].map((listener) => Promise.resolve().then(listener)),
    );
  }

  constructor(private readonly getDb: () => Kysely<Database>) {}

  private get db(): Kysely<Database> {
    return this.getDb();
  }

  // ── Per-device API auth tokens (C1 auth gate) ─────────────────────────────
  // Stores only the SHA-256 hash of each token, no cipher envelope, so the auth
  // gate can validate a device while the store is still SEALED (same rationale
  // as secret_key_meta). The raw token is returned to the device exactly once.

  /** Persist a newly minted token (only its hash). */
  async insertAuthToken(record: {
    expiresAt?: number | null;
    id: string;
    tokenHash: string;
    label?: string | null;
    /** The person the device belongs to; absent → the column default (the administrator). */
    userId?: string;
    installationKey?: string | null;
    pendingUntil?: number | null;
  }): Promise<string> {
    const row = await this.db
      .insertInto('auth_tokens')
      .values({
        id: record.id,
        token_hash: record.tokenHash,
        ...(record.userId === undefined ? {} : { user_id: record.userId }),
        label: record.label ?? null,
        expires_at: record.expiresAt == null ? null : new Date(record.expiresAt).toISOString(),
        installation_key: record.installationKey ?? null,
        pending_until:
          record.pendingUntil == null ? null : new Date(record.pendingUntil).toISOString(),
      })
      .returning('user_id')
      .executeTakeFirstOrThrow();
    return row.user_id;
  }

  /** Every token hash currently valid — loaded once to seed the gate's in-memory
   *  set (avoids a DB round-trip on the per-request hot path). */
  async listAuthTokenHashes(): Promise<string[]> {
    const rows = await this.db.selectFrom('auth_tokens').select('token_hash').execute();
    return rows.map((r) => r.token_hash);
  }

  /** Tokens as records (id + label + createdAt + lastSeenAt), newest first — the
   *  device-management view. Never exposes the token or its hash's usefulness. */
  async listAuthTokens(): Promise<AuthTokenRecord[]> {
    const rows = await this.db
      .selectFrom('auth_tokens')
      .select([
        'id',
        'user_id',
        'token_hash',
        'label',
        'created_at',
        'last_seen_at',
        'expires_at',
        'installation_key',
        'pending_until',
      ])
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      tokenHash: r.token_hash,
      expiresAt: r.expires_at === null ? null : new Date(r.expires_at).getTime(),
      label: r.label,
      createdAt: new Date(r.created_at).getTime(),
      lastSeenAt: r.last_seen_at === null ? null : new Date(r.last_seen_at).getTime(),
      installationKey: r.installation_key,
      pendingUntil: r.pending_until === null ? null : new Date(r.pending_until).getTime(),
    }));
  }

  /**
   * Record the first authenticated request of a pending pairing and, in the same
   * transaction, delete the confirmed entries of the same person that hold the
   * same installation key: the device proved it is that installation when it
   * paired, so its older entries are the ones it replaces. An entry revoked in
   * the meantime is simply gone, and a lapsed pairing is never confirmed.
   */
  async confirmAuthToken(id: string, now = Date.now()): Promise<AuthTokenConfirmation> {
    const result = await this.db.transaction().execute(async (trx) => {
      const policy = await this.backupPolicy(trx);
      await sql`lock table auth_tokens in row exclusive mode`.execute(trx);
      const row = await trx
        .selectFrom('auth_tokens')
        .select(['user_id', 'installation_key', 'pending_until'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!row) return { confirmed: false, reason: 'missing' } as const;
      if (row.pending_until === null)
        return { confirmed: false, reason: 'already-confirmed' } as const;
      if (new Date(row.pending_until).getTime() <= now)
        return { confirmed: false, reason: 'expired' } as const;
      const replaced =
        row.installation_key === null
          ? []
          : await this.replaceSameInstallation(trx, policy, id, row.user_id, row.installation_key);
      await trx
        .updateTable('auth_tokens')
        .set({ pending_until: null, last_seen_at: new Date(now).toISOString() })
        .where('id', '=', id)
        .execute();
      return { confirmed: true, replacedIds: replaced } as const;
    });
    if (result.confirmed && result.replacedIds.length > 0) await this.notifyBackupRevocations();
    return result;
  }

  /**
   * Bind an installation key to a device that has none yet; a bound key is never
   * replaced. Binding proves the key just like pairing does, so a confirmed
   * device also replaces the older entries of its installation here: otherwise a
   * device whose pairing proof was dropped would keep a twin once it binds. A
   * pending device leaves that to its confirmation.
   */
  async setAuthTokenInstallationKey(
    id: string,
    installationKey: string,
  ): Promise<{ bound: boolean; replacedIds: string[] }> {
    const result = await this.db.transaction().execute(async (trx) => {
      const policy = await this.backupPolicy(trx);
      await sql`lock table auth_tokens in row exclusive mode`.execute(trx);
      const row = await trx
        .updateTable('auth_tokens')
        .set({ installation_key: installationKey })
        .where('id', '=', id)
        .where('installation_key', 'is', null)
        .returning(['user_id', 'pending_until'])
        .executeTakeFirst();
      if (!row) return { bound: false, replacedIds: [] };
      const replacedIds =
        row.pending_until === null
          ? await this.replaceSameInstallation(trx, policy, id, row.user_id, installationKey)
          : [];
      return { bound: true, replacedIds };
    });
    if (result.replacedIds.length > 0) await this.notifyBackupRevocations();
    return result;
  }

  /**
   * Delete the confirmed entries of `userId` holding `installationKey`, except
   * `keepId`. Serialised per person and key: two pairings of one installation
   * confirming at once would otherwise each see the other still pending and
   * keep both. The two-key lock form keeps these apart from other advisory locks.
   */
  private async replaceSameInstallation(
    trx: Transaction<Database>,
    policy: { journal_enabled: boolean } | undefined,
    keepId: string,
    userId: string,
    installationKey: string,
  ): Promise<string[]> {
    await sql`select pg_advisory_xact_lock(${INSTALLATION_LOCK_SPACE}, hashtext(${`${userId}\n${installationKey}`}))`.execute(
      trx,
    );
    const replaced = await trx
      .selectFrom('auth_tokens')
      .select('id')
      .where('installation_key', '=', installationKey)
      .where('user_id', '=', userId)
      .where('pending_until', 'is', null)
      .where('id', '!=', keepId)
      .forUpdate()
      .execute();
    for (const old of replaced) await this.deleteInTransaction(trx, old.id, policy);
    return replaced.map((old) => old.id);
  }

  /** Delete pairings that lapsed before their first request. Returns their ids. */
  async deleteLapsedPendingAuthTokens(now = Date.now()): Promise<string[]> {
    const ids = await this.db.transaction().execute(async (trx) => {
      const policy = await this.backupPolicy(trx);
      await sql`lock table auth_tokens in row exclusive mode`.execute(trx);
      const lapsed = await trx
        .selectFrom('auth_tokens')
        .select('id')
        .where('pending_until', '<=', new Date(now))
        .forUpdate()
        .execute();
      for (const row of lapsed) await this.deleteInTransaction(trx, row.id, policy);
      return lapsed.map((row) => row.id);
    });
    if (ids.length > 0) await this.notifyBackupRevocations();
    return ids;
  }

  private async backupPolicy(
    trx: Transaction<Database>,
  ): Promise<{ journal_enabled: boolean } | undefined> {
    return await trx
      .selectFrom('backup_policy')
      .select('journal_enabled')
      .where('id', '=', 1)
      .forShare()
      .executeTakeFirst();
  }

  /** Delete one row, journalling the revocation for backups like {@link deleteAuthToken}. */
  private async deleteInTransaction(
    trx: Transaction<Database>,
    id: string,
    policy: { journal_enabled: boolean } | undefined,
  ): Promise<boolean> {
    if (policy?.journal_enabled)
      await trx
        .insertInto('backup_revocation_outbox')
        .values({ id: randomUUID(), device_id: id })
        .execute();
    const res = await trx.deleteFrom('auth_tokens').where('id', '=', id).executeTakeFirst();
    return (res?.numDeletedRows ?? 0n) > 0n;
  }

  /** Rename a paired device. Returns false when the id matches no row — a device
   *  revoked from another phone while this one had the rename field open. */
  async renameAuthToken(id: string, label: string): Promise<boolean> {
    const res = await this.db
      .updateTable('auth_tokens')
      .set({ label })
      .where('id', '=', id)
      .executeTakeFirst();
    return (res?.numUpdatedRows ?? 0n) > 0n;
  }

  /** Stamp a device's last authenticated request. Called off the request's
   *  critical path and throttled by the registry, never per request. */
  async touchAuthToken(id: string, expiresAt?: number): Promise<void> {
    await this.db
      .updateTable('auth_tokens')
      .set({
        last_seen_at: new Date().toISOString(),
        ...(expiresAt === undefined ? {} : { expires_at: new Date(expiresAt).toISOString() }),
      })
      .where('id', '=', id)
      .execute();
  }

  /** Revoke a single device token by its public id. Returns true if a row went. */
  async deleteAuthToken(id: string): Promise<boolean> {
    const deleted = await this.db.transaction().execute(async (trx) => {
      const policy = await this.backupPolicy(trx);
      await sql`lock table auth_tokens in row exclusive mode`.execute(trx);
      const record = await trx
        .selectFrom('auth_tokens')
        .select('id')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!record) return false;
      return await this.deleteInTransaction(trx, id, policy);
    });
    if (deleted) await this.notifyBackupRevocations();
    return deleted;
  }

  /** Revoke every device token (e.g. on GitHub disconnect / master-password
   *  change) — forces all devices to re-authenticate. */
  async deleteAllAuthTokens(): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const policy = await trx
        .selectFrom('backup_policy')
        .select('journal_enabled')
        .where('id', '=', 1)
        .forShare()
        .executeTakeFirst();
      await sql`lock table auth_tokens in share row exclusive mode`.execute(trx);
      if (policy?.journal_enabled) {
        const devices = await trx.selectFrom('auth_tokens').select('id').forUpdate().execute();
        for (const device of devices)
          await trx
            .insertInto('backup_revocation_outbox')
            .values({ id: randomUUID(), device_id: device.id })
            .execute();
      }
      await trx.deleteFrom('auth_tokens').execute();
    });
    await this.notifyBackupRevocations();
  }

  /** Runtime backup policy is disabled explicitly by restore before any token cleanup. */
  async setBackupJournaling(enabled: boolean): Promise<void> {
    await this.db
      .updateTable('backup_policy')
      .set({ journal_enabled: enabled })
      .where('id', '=', 1)
      .execute();
  }

  async listBackupRevocations(): Promise<{ id: string; deviceId: string; revokedAt: string }[]> {
    const rows = await this.db
      .selectFrom('backup_revocation_outbox')
      .selectAll()
      .orderBy('created_at')
      .limit(1000)
      .execute();
    return rows.map((row) => ({
      id: row.id,
      deviceId: row.device_id,
      revokedAt: row.created_at.toISOString(),
    }));
  }

  async acknowledgeBackupRevocation(id: string): Promise<void> {
    await this.db.deleteFrom('backup_revocation_outbox').where('id', '=', id).execute();
  }
}
