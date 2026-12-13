import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { SealedError, type SecretCipher } from './crypto.js';
import type { Database } from './schema.js';
import { disabledModelsValue, enabledOpenCodeModels } from './opencode-enabled-models.js';

/** The shared OpenCode access as its administrators see it; never the key. */
export interface SharedOpenCodeStatus {
  id: string;
  label: string | null;
  baseUrl: string;
  /** The models members may use: the catalog without the disabled ones. */
  models: string | null;
  /** Everything the provider listed when it was last checked. */
  catalogModels: string | null;
  /** The models the administrator switched off. */
  disabledModels: string | null;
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

export class SharedOpenCodeConflict extends Error {}
export class SharedOpenCodeDecryptionError extends Error {}

export type SharedOpenCodeCredentialUpdate =
  | { credential: string; expectedCredential?: never }
  /** Keep the key only if the credential used for validation is still current. */
  | { credential?: never; expectedCredential: SharedOpenCodeCredential };

export type SharedOpenCodeInput = {
  label?: string | null;
  baseUrl: string;
  models: string | null;
} & SharedOpenCodeCredentialUpdate;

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
      .select([
        'id',
        'label',
        'base_url',
        'models',
        'disabled_models',
        'all_members',
        'managed_by',
        'updated_at',
      ])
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
      models: enabledOpenCodeModels(row.models, row.disabled_models),
      catalogModels: row.models,
      disabledModels: row.disabled_models,
      allMembers: row.all_members,
      grantees: grants.map((grant) => grant.user_id),
      managedBy: row.managed_by,
      updatedAt: row.updated_at,
    };
  }

  async credential(): Promise<SharedOpenCodeCredential | undefined> {
    const row = await this.db
      .selectFrom('shared_opencode_access')
      .select(['id', 'credential', 'base_url', 'models', 'disabled_models'])
      .executeTakeFirst();
    return row === undefined ? undefined : this.decryptCredential(row);
  }

  private decryptCredential(row: {
    id: string;
    base_url: string;
    credential: string;
    models: string | null;
    disabled_models: string | null;
  }): SharedOpenCodeCredential {
    let apiKey: string;
    try {
      apiKey = this.cipher.decrypt(row.credential);
    } catch (error) {
      if (error instanceof SealedError) throw error;
      throw new SharedOpenCodeDecryptionError('Could not decrypt the shared OpenCode key', {
        cause: error,
      });
    }
    return {
      id: row.id,
      baseUrl: row.base_url,
      apiKey,
      models: enabledOpenCodeModels(row.models, row.disabled_models),
    };
  }

  async providerFor(userId: string) {
    const row = await this.grantedAccess()
      .where('u.id', '=', userId)
      .select([
        'a.id',
        'a.base_url as baseUrl',
        'a.models',
        'a.disabled_models',
        'a.label',
        'a.updated_at as updatedAt',
      ])
      .executeTakeFirst();
    if (row === undefined) return undefined;
    const { disabled_models: disabled, ...provider } = row;
    return { ...provider, models: enabledOpenCodeModels(provider.models, disabled) };
  }

  async credentialFor(userId: string): Promise<SharedOpenCodeCredential | undefined> {
    const row = await this.grantedAccess()
      .where('u.id', '=', userId)
      .select(['a.id', 'a.credential', 'a.base_url', 'a.models', 'a.disabled_models'])
      .executeTakeFirst();
    return row === undefined ? undefined : this.decryptCredential(row);
  }

  async credentialWithGrants() {
    const rows = await this.grantedAccess()
      .select([
        'a.id',
        'a.credential',
        'a.base_url',
        'a.models',
        'a.disabled_models',
        'u.id as userId',
      ])
      .orderBy('u.id')
      .execute();
    const [access] = rows;
    return access === undefined
      ? undefined
      : { credential: this.decryptCredential(access), userIds: rows.map((row) => row.userId) };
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
        .select(['id', 'base_url', 'credential'])
        .forUpdate()
        .executeTakeFirst();
      const expected = input.expectedCredential;
      if (
        expected !== undefined &&
        (current?.id !== expected.id ||
          current.base_url !== expected.baseUrl ||
          this.cipher.decrypt(current.credential) !== expected.apiKey)
      ) {
        throw new SharedOpenCodeConflict('The shared OpenCode credential changed. Retry the edit.');
      }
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

  /** Switch models of the access off for everyone it serves. Returns whether it still exists. */
  async setDisabledModels(accessId: string, disabled: readonly string[]): Promise<boolean> {
    const result = await this.db
      .updateTable('shared_opencode_access')
      .set({ disabled_models: disabledModelsValue(disabled), updated_at: sql`now()` })
      .where('id', '=', accessId)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /** Remove the access, its grants and its recorded use. Returns its id when there was one. */
  async remove(): Promise<string | undefined> {
    const removed = await this.db
      .deleteFrom('shared_opencode_access')
      .returning('id')
      .executeTakeFirst();
    return removed?.id;
  }

  /** Apply a permission edit only while the intended access still exists. */
  private editPermissions(accessId: string, write: (tx: Kysely<Database>) => Promise<boolean>) {
    return this.db.transaction().execute(async (tx) => {
      const access = await tx
        .selectFrom('shared_opencode_access')
        .select('id')
        .where('id', '=', accessId)
        .forUpdate()
        .executeTakeFirst();
      if (access === undefined) {
        throw new SharedOpenCodeConflict('The shared OpenCode access changed. Reload and retry.');
      }
      return write(tx);
    });
  }

  async setAllMembers(accessId: string, allMembers: boolean): Promise<boolean> {
    return this.editPermissions(accessId, async (tx) => {
      const result = await tx
        .updateTable('shared_opencode_access')
        .set({ all_members: allMembers, updated_at: sql`now()` })
        .where('id', '=', accessId)
        .where('all_members', '<>', allMembers)
        .executeTakeFirst();
      return result.numUpdatedRows > 0n;
    });
  }

  async setGrant(accessId: string, userId: string, granted: boolean): Promise<boolean> {
    return this.editPermissions(accessId, async (tx) => {
      if (!granted) {
        const result = await tx
          .deleteFrom('shared_opencode_grants')
          .where('access_id', '=', accessId)
          .where('user_id', '=', userId)
          .executeTakeFirst();
        return result.numDeletedRows > 0n;
      }
      const inserted = await tx
        .insertInto('shared_opencode_grants')
        .values({ access_id: accessId, user_id: userId })
        .onConflict((conflict) => conflict.columns(['access_id', 'user_id']).doNothing())
        .returning('user_id')
        .executeTakeFirst();
      return inserted !== undefined;
    });
  }

  /**
   * The people the access is granted to: every active person while it serves all
   * members, else the granted ones who are still active. Empty without an access.
   */
  async grantedUserIds(): Promise<string[]> {
    const rows = await this.grantedAccess().select('u.id').orderBy('u.id').execute();
    return rows.map((row) => row.id);
  }

  /** Whether the access is granted to this active person. */
  async isGranted(userId: string): Promise<boolean> {
    const row = await this.grantedAccess()
      .where('u.id', '=', userId)
      .select('a.id')
      .executeTakeFirst();
    return row !== undefined;
  }

  private grantedAccess() {
    return this.db
      .selectFrom('shared_opencode_access as a')
      .innerJoin('users as u', (join) => join.on('u.status', '=', 'active'))
      .where((eb) =>
        eb.or([
          eb('a.all_members', '=', true),
          eb.exists(
            eb
              .selectFrom('shared_opencode_grants as g')
              .select('g.user_id')
              .whereRef('g.access_id', '=', 'a.id')
              .whereRef('g.user_id', '=', 'u.id'),
          ),
        ]),
      );
  }

  /** Record that the access serves a turn of this person; its tokens follow with the result. */
  async recordTurn(turn: {
    turnId: string;
    accessId: string;
    userId: string;
    sessionId: string;
    model: string;
  }): Promise<void> {
    await this.db
      .insertInto('shared_opencode_turns')
      .values({
        id: turn.turnId,
        access_id: turn.accessId,
        user_id: turn.userId,
        session_id: turn.sessionId,
        model: turn.model,
      })
      .onConflict((conflict) => conflict.column('id').doNothing())
      .execute();
  }

  async discardUnlaunchedTurn(turnId: string): Promise<void> {
    await this.db
      .deleteFrom('shared_opencode_turns')
      .where('id', '=', turnId)
      .where('finished_at', 'is', null)
      .execute();
  }

  /** Complete only the recorded attempt, even if a newer turn has started. */
  async finishTurn(
    turnId: string,
    sessionId: string,
    tokens: SharedOpenCodeTokens,
  ): Promise<boolean> {
    const result = await this.db
      .updateTable('shared_opencode_turns')
      .set({
        finished_at: sql`now()`,
        input_tokens: tokens.inputTokens,
        output_tokens: tokens.outputTokens,
        cache_read_tokens: tokens.cacheReadTokens,
        cache_creation_tokens: tokens.cacheCreationTokens,
      })
      .where('id', '=', turnId)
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
