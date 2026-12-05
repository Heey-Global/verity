import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { SecretCipher } from './crypto.js';
import type { Database } from './schema.js';

/** The shared OpenCode access as its administrators see it; never the key. */
export interface SharedOpenCodeStatus {
  id: string;
  label: string | null;
  baseUrl: string;
  models: string | null;
  /** Serves every active member, granted or not. */
  allMembers: boolean;
  /** The people granted it one by one; kept while `allMembers` holds. */
  grantees: string[];
  managedBy: string | null;
  updatedAt: Date;
}

/** What the gateway projection and a person's sandbox need; the key decrypted. */
export interface SharedOpenCodeCredential {
  id: string;
  baseUrl: string;
  apiKey: string;
  models: string | null;
}

export interface SharedOpenCodeInput {
  label?: string | null;
  baseUrl: string;
  /** Absent keeps the stored key; required for a new access. */
  credential?: string;
  models: string | null;
}

export interface SharedOpenCodeTokens {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}

/** One person's use of one model through the shared access. */
export interface SharedOpenCodeUsageRow extends SharedOpenCodeTokens {
  userId: string;
  model: string;
  turns: number;
}

/**
 * The shared OpenCode access (ADR 0023 §3b): one upstream key an administrator
 * provides to selected people or to every member. Whom it serves is decided here
 * only as "granted"; a person's own key taking precedence, and the instance
 * owner keeping the instance login, are the server's resolution.
 */
export class SharedOpenCodeStore {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly cipher: SecretCipher,
  ) {}

  async status(): Promise<SharedOpenCodeStatus | undefined> {
    const row = await this.db
      .selectFrom('shared_opencode_access')
      .select(['id', 'label', 'base_url', 'models', 'all_members', 'managed_by', 'updated_at'])
      .executeTakeFirst();
    if (row === undefined) return undefined;
    const grants = await this.db
      .selectFrom('shared_opencode_grants')
      .select('user_id')
      .where('access_id', '=', row.id)
      .orderBy('created_at')
      .orderBy('user_id')
      .execute();
    return {
      id: row.id,
      label: row.label,
      baseUrl: row.base_url,
      models: row.models,
      allMembers: row.all_members,
      grantees: grants.map((grant) => grant.user_id),
      managedBy: row.managed_by,
      updatedAt: row.updated_at,
    };
  }

  async credential(): Promise<SharedOpenCodeCredential | undefined> {
    const row = await this.db
      .selectFrom('shared_opencode_access')
      .select(['id', 'credential', 'base_url', 'models'])
      .executeTakeFirst();
    if (row === undefined) return undefined;
    return {
      id: row.id,
      baseUrl: row.base_url,
      apiKey: this.cipher.decrypt(row.credential),
      models: row.models,
    };
  }

  /**
   * Create the access, or change the existing one. Returns its id, and whether
   * it was created. A new access without a key is refused.
   */
  async save(
    managedBy: string,
    input: SharedOpenCodeInput,
  ): Promise<{ id: string; created: boolean }> {
    try {
      return await this.saveOnce(managedBy, input);
    } catch (error) {
      // Two first saves raced; the singleton index let one in. Change that one.
      if ((error as { code?: unknown }).code !== '23505') throw error;
      return this.saveOnce(managedBy, input);
    }
  }

  private async saveOnce(
    managedBy: string,
    input: SharedOpenCodeInput,
  ): Promise<{ id: string; created: boolean }> {
    return this.db.transaction().execute(async (tx) => {
      const current = await tx
        .selectFrom('shared_opencode_access')
        .select('id')
        .forUpdate()
        .executeTakeFirst();
      if (current === undefined) {
        if (input.credential === undefined)
          throw new Error('a new shared OpenCode access needs a key');
        const id = randomUUID();
        await tx
          .insertInto('shared_opencode_access')
          .values({
            id,
            label: input.label ?? null,
            credential: this.cipher.encrypt(input.credential),
            base_url: input.baseUrl,
            models: input.models,
            managed_by: managedBy,
          })
          .execute();
        return { id, created: true };
      }
      await tx
        .updateTable('shared_opencode_access')
        .set({
          ...(input.label === undefined ? {} : { label: input.label }),
          ...(input.credential === undefined
            ? {}
            : { credential: this.cipher.encrypt(input.credential) }),
          base_url: input.baseUrl,
          models: input.models,
          managed_by: managedBy,
          updated_at: sql`now()`,
        })
        .where('id', '=', current.id)
        .execute();
      return { id: current.id, created: false };
    });
  }

  /** Remove the access, its grants and its recorded use. Returns its id when there was one. */
  async remove(): Promise<string | undefined> {
    const removed = await this.db
      .deleteFrom('shared_opencode_access')
      .returning('id')
      .executeTakeFirst();
    return removed?.id;
  }

  /** Returns whether it changed; false as well when there is no access. */
  async setAllMembers(allMembers: boolean): Promise<boolean> {
    const result = await this.db
      .updateTable('shared_opencode_access')
      .set({ all_members: allMembers, updated_at: sql`now()` })
      .where('all_members', '<>', allMembers)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /** Grant or revoke one person. Returns whether it changed; false as well without an access. */
  async setGrant(userId: string, granted: boolean): Promise<boolean> {
    const access = await this.db
      .selectFrom('shared_opencode_access')
      .select('id')
      .executeTakeFirst();
    if (access === undefined) return false;
    if (!granted) {
      const result = await this.db
        .deleteFrom('shared_opencode_grants')
        .where('access_id', '=', access.id)
        .where('user_id', '=', userId)
        .executeTakeFirst();
      return result.numDeletedRows > 0n;
    }
    const inserted = await this.db
      .insertInto('shared_opencode_grants')
      .values({ access_id: access.id, user_id: userId })
      .onConflict((conflict) => conflict.columns(['access_id', 'user_id']).doNothing())
      .returning('user_id')
      .executeTakeFirst();
    return inserted !== undefined;
  }

  /**
   * The people the access is granted to: every active person while it serves all
   * members, else the granted ones who are still active. Empty without an access.
   */
  async grantedUserIds(): Promise<string[]> {
    const access = await this.db
      .selectFrom('shared_opencode_access')
      .select(['id', 'all_members'])
      .executeTakeFirst();
    if (access === undefined) return [];
    let query = this.db.selectFrom('users').select('users.id').where('users.status', '=', 'active');
    if (!access.all_members)
      query = query.where((eb) =>
        eb.exists(
          eb
            .selectFrom('shared_opencode_grants as g')
            .select('g.user_id')
            .whereRef('g.user_id', '=', 'users.id')
            .where('g.access_id', '=', access.id),
        ),
      );
    const rows = await query.orderBy('users.id').execute();
    return rows.map((row) => row.id);
  }

  /** Whether the access is granted to this active person. */
  async isGranted(userId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('shared_opencode_access as a')
      .innerJoin('users as u', (join) => join.on('u.id', '=', userId))
      .select('a.id')
      .where('u.status', '=', 'active')
      .where((eb) =>
        eb.or([
          eb('a.all_members', '=', true),
          eb.exists(
            eb
              .selectFrom('shared_opencode_grants as g')
              .select('g.user_id')
              .whereRef('g.access_id', '=', 'a.id')
              .where('g.user_id', '=', userId),
          ),
        ]),
      )
      .executeTakeFirst();
    return row !== undefined;
  }

  /** Record that the access serves a turn of this person; its tokens follow with the result. */
  async recordTurn(turn: {
    accessId: string;
    userId: string;
    sessionId: string;
    model: string;
  }): Promise<void> {
    // A turn of this session still open never got its result (a restart, a
    // cancelled turn); it is closed with what it has so tokens are never added
    // to it. A unique index keeps one open turn per session; a start that races
    // another is refused rather than leaving two open.
    await this.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('shared_opencode_turns')
        .set({ finished_at: sql`now()` })
        .where('session_id', '=', turn.sessionId)
        .where('finished_at', 'is', null)
        .execute();
      await tx
        .insertInto('shared_opencode_turns')
        .values({
          id: randomUUID(),
          access_id: turn.accessId,
          user_id: turn.userId,
          session_id: turn.sessionId,
          model: turn.model,
        })
        .execute();
    });
  }

  /**
   * Close the session's open shared turn without tokens: a turn the shared
   * access does not serve is starting, and its result must not be counted here.
   */
  async closeOpenTurns(sessionId: string): Promise<void> {
    await this.db
      .updateTable('shared_opencode_turns')
      .set({ finished_at: sql`now()` })
      .where('session_id', '=', sessionId)
      .where('finished_at', 'is', null)
      .execute();
  }

  /** Add a finished turn's tokens to the session's open shared turn, if it has one. */
  async finishTurn(sessionId: string, tokens: SharedOpenCodeTokens): Promise<boolean> {
    const result = await this.db
      .updateTable('shared_opencode_turns')
      .set({
        finished_at: sql`now()`,
        input_tokens: tokens.inputTokens,
        output_tokens: tokens.outputTokens,
        cache_read_tokens: tokens.cacheReadTokens,
        cache_creation_tokens: tokens.cacheCreationTokens,
      })
      .where('session_id', '=', sessionId)
      .where('finished_at', 'is', null)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /** Tokens per person and model of turns the access served since `since`. */
  async usage(since: Date): Promise<SharedOpenCodeUsageRow[]> {
    const rows = await this.db
      .selectFrom('shared_opencode_turns as t')
      .innerJoin('shared_opencode_access as a', 'a.id', 't.access_id')
      .select((eb) => [
        't.user_id',
        't.model',
        eb.fn.sum<string | number | bigint>('t.input_tokens').as('input_tokens'),
        eb.fn.sum<string | number | bigint>('t.output_tokens').as('output_tokens'),
        eb.fn.sum<string | number | bigint>('t.cache_read_tokens').as('cache_read_tokens'),
        eb.fn.sum<string | number | bigint>('t.cache_creation_tokens').as('cache_creation_tokens'),
        eb.fn.countAll<string | number | bigint>().as('turns'),
      ])
      .where('t.started_at', '>=', since)
      .groupBy(['t.user_id', 't.model'])
      .orderBy('t.user_id')
      .orderBy('t.model')
      .execute();
    return rows.map((row) => ({
      userId: row.user_id,
      model: row.model,
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      cacheReadTokens: Number(row.cache_read_tokens),
      cacheCreationTokens: Number(row.cache_creation_tokens),
      turns: Number(row.turns),
    }));
  }
}
