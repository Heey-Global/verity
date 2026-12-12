import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { SecretCipher } from './crypto.js';
import type { Database } from './schema.js';
import { disabledModelsValue, enabledOpenCodeModels } from './opencode-enabled-models.js';

export type ProviderConnectionKind = 'claude' | 'codex' | 'opencode';

/** A person's own account, or one an administrator provides and assigned to them. */
export type ProviderConnectionOwnership = 'personal' | 'managed';

/**
 * Whether the provider still accepts an account's sign-in: `expired` once it
 * refused the account's token, `ok` again after a new sign-in or a token it
 * accepted.
 */
export type ProviderSignInState = 'ok' | 'expired';

/** One provider account (ADR 0023 §3, §3a). */
export interface ProviderConnection {
  id: string;
  /** The person it serves: the owner of a personal account, the assignee of a
   *  managed one; null for a managed account nobody holds. */
  userId: string | null;
  provider: ProviderConnectionKind;
  kind: ProviderConnectionOwnership;
  label: string | null;
  /** Decrypted; only for the gateway projection, usage probes and refreshes. */
  credential: string;
  baseUrl: string | null;
  models: string | null;
  managedBy: string | null;
  /** The account its person's new sessions start on for this provider. */
  isDefault: boolean;
  updatedAt: Date;
}

/** An account that serves a person. */
export interface UserProviderConnection extends ProviderConnection {
  userId: string;
}

export interface UserProviderConnectionStatus {
  id: string;
  provider: ProviderConnectionKind;
  kind: ProviderConnectionOwnership;
  label: string | null;
  baseUrl: string | null;
  /** The models sessions may use: the catalog without the disabled ones. */
  models: string | null;
  /** Everything the provider listed when it was last checked. */
  catalogModels: string | null;
  /** The models the person switched off. */
  disabledModels: string | null;
  isDefault: boolean;
  signIn: ProviderSignInState;
  updatedAt: Date;
}

/** A managed account as its administrators see it; never the credential. */
export interface ManagedProviderConnectionStatus {
  id: string;
  provider: ProviderConnectionKind;
  label: string | null;
  /** The one person it serves, or null while it is free. */
  assigneeId: string | null;
  managedBy: string | null;
  signIn: ProviderSignInState;
  updatedAt: Date;
}

export interface ProviderConnectionInput {
  credential: string;
  baseUrl?: string | null;
  models?: string | null;
}

/**
 * When a newly added account becomes its person's default: `ifNone` keeps an
 * existing choice, `always` replaces it, `never` leaves it to the person. An
 * administrator's turns fall back to the instance login, so their extra
 * accounts are added with `never`.
 */
export type DefaultChoice = 'ifNone' | 'always' | 'never';

/** How far apart the server's and the database's clocks may be (see `markSignIn`). */
export const SIGN_IN_CLOCK_SKEW_MS = 5_000;

type Row = {
  id: string;
  provider: ProviderConnectionKind;
  kind: ProviderConnectionOwnership;
  owner_id: string | null;
  assignee_id: string | null;
  label: string | null;
  credential: string;
  base_url: string | null;
  models: string | null;
  disabled_models: string | null;
  managed_by: string | null;
  sign_in_state: ProviderSignInState;
  updated_at: Date;
  default_id: string | null;
};

export class UserProviderConnectionStore {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly cipher: SecretCipher,
  ) {}

  private rows() {
    return this.db
      .selectFrom('provider_connections as c')
      .leftJoin('user_provider_defaults as d', (join) =>
        join
          .onRef('d.connection_id', '=', 'c.id')
          .on((eb) =>
            eb.or([
              eb('d.user_id', '=', eb.ref('c.owner_id')),
              eb('d.user_id', '=', eb.ref('c.assignee_id')),
            ]),
          ),
      )
      .select([
        'c.id',
        'c.provider',
        'c.kind',
        'c.owner_id',
        'c.assignee_id',
        'c.label',
        'c.credential',
        'c.base_url',
        'c.models',
        'c.disabled_models',
        'c.managed_by',
        'c.sign_in_state',
        'c.updated_at',
        'd.connection_id as default_id',
      ]);
  }

  private decode(row: Row): ProviderConnection {
    return {
      id: row.id,
      userId: row.owner_id ?? row.assignee_id,
      provider: row.provider,
      kind: row.kind,
      label: row.label,
      credential: this.cipher.decrypt(row.credential),
      baseUrl: row.base_url,
      models: enabledOpenCodeModels(row.models, row.disabled_models),
      managedBy: row.managed_by,
      isDefault: row.default_id !== null,
      updatedAt: row.updated_at,
    };
  }

  /** The person's default account for a provider, or undefined. */
  async get(
    userId: string,
    provider: ProviderConnectionKind,
  ): Promise<UserProviderConnection | undefined> {
    const row = await this.rows()
      .where('d.user_id', '=', userId)
      .where('c.provider', '=', provider)
      .executeTakeFirst();
    return row === undefined ? undefined : (this.decode(row) as UserProviderConnection);
  }

  /** One account by id, whoever it serves. */
  async getById(id: string): Promise<ProviderConnection | undefined> {
    const row = await this.rows().where('c.id', '=', id).executeTakeFirst();
    return row === undefined ? undefined : this.decode(row);
  }

  /** Every account that serves a person, decrypted, by provider and age. */
  async connectionsOf(
    userId: string,
    provider?: ProviderConnectionKind,
  ): Promise<UserProviderConnection[]> {
    let query = this.rows().where((eb) =>
      eb.or([eb('c.owner_id', '=', userId), eb('c.assignee_id', '=', userId)]),
    );
    if (provider !== undefined) query = query.where('c.provider', '=', provider);
    const rows = await query
      .orderBy('c.provider')
      .orderBy('c.created_at')
      .orderBy('c.id')
      .execute();
    return rows.map((row) => this.decode(row) as UserProviderConnection);
  }

  /** Every account of one provider that serves someone, decrypted, for the gateway projection. */
  async listByProvider(provider: ProviderConnectionKind): Promise<UserProviderConnection[]> {
    const rows = await this.rows()
      .where('c.provider', '=', provider)
      .where((eb) => eb.or([eb('c.owner_id', 'is not', null), eb('c.assignee_id', 'is not', null)]))
      .orderBy('c.created_at')
      .orderBy('c.id')
      .execute();
    return rows.map((row) => this.decode(row) as UserProviderConnection);
  }

  /** Which accounts serve the person, without decrypting anything. */
  async status(userId: string): Promise<UserProviderConnectionStatus[]> {
    const rows = await this.rows()
      .where((eb) => eb.or([eb('c.owner_id', '=', userId), eb('c.assignee_id', '=', userId)]))
      .orderBy('c.provider')
      .orderBy('c.created_at')
      .orderBy('c.id')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      kind: row.kind,
      label: row.label,
      baseUrl: row.base_url,
      models: enabledOpenCodeModels(row.models, row.disabled_models),
      catalogModels: row.models,
      disabledModels: row.disabled_models,
      isDefault: row.default_id !== null,
      signIn: row.sign_in_state,
      updatedAt: row.updated_at,
    }));
  }

  /**
   * Switch models of one of the person's own OpenCode accounts off. Only their
   * personal accounts: a managed one's choice belongs to its administrator.
   * Returns whether such an account was found.
   */
  async setDisabledModels(
    userId: string,
    id: string,
    disabled: readonly string[],
  ): Promise<boolean> {
    const result = await this.db
      .updateTable('provider_connections')
      .set({ disabled_models: disabledModelsValue(disabled), updated_at: sql`now()` })
      .where('id', '=', id)
      .where('owner_id', '=', userId)
      .where('kind', '=', 'personal')
      .where('provider', '=', 'opencode')
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  /**
   * Store the person's sign-in as their default account: a new sign-in replaces
   * the default personal account's login, and a first one adds it.
   */
  async set(
    userId: string,
    provider: ProviderConnectionKind,
    input: ProviderConnectionInput,
  ): Promise<void> {
    const current = await this.get(userId, provider);
    if (current?.kind === 'personal') {
      // A sign-in replaces the whole login, endpoint included.
      await this.updateCredential(current.id, {
        credential: input.credential,
        baseUrl: input.baseUrl ?? null,
        models: input.models ?? null,
      });
      return;
    }
    await this.add(userId, provider, input, 'always');
  }

  /** Add another personal account; returns its id. */
  async add(
    userId: string,
    provider: ProviderConnectionKind,
    input: ProviderConnectionInput & { label?: string | null },
    makeDefault: DefaultChoice = 'ifNone',
  ): Promise<string> {
    const id = randomUUID();
    await this.db.transaction().execute(async (tx) => {
      await tx
        .insertInto('provider_connections')
        .values({
          id,
          provider,
          kind: 'personal',
          owner_id: userId,
          label: input.label ?? null,
          credential: this.cipher.encrypt(input.credential),
          base_url: input.baseUrl ?? null,
          models: input.models ?? null,
        })
        .execute();
      if (makeDefault === 'never') return;
      const insert = tx
        .insertInto('user_provider_defaults')
        .values({ user_id: userId, provider, connection_id: id });
      await (
        makeDefault === 'always'
          ? insert.onConflict((conflict) =>
              conflict.columns(['user_id', 'provider']).doUpdateSet({ connection_id: id }),
            )
          : insert.onConflict((conflict) => conflict.columns(['user_id', 'provider']).doNothing())
      ).execute();
    });
    return id;
  }

  /**
   * Replace one account's login. With `expected`, only while the stored login
   * is still that one, so a late refresh never overwrites a newer sign-in.
   * Returns whether it was written.
   */
  async updateCredential(
    id: string,
    input: ProviderConnectionInput & { label?: string | null | undefined },
    expected?: string,
    expectedBaseUrl?: string | null,
    expectedLabel?: string | null,
  ): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      if (expected !== undefined) {
        // Locked, so a sign-in or removal cannot land between the comparison
        // and the write.
        const row = await tx
          .selectFrom('provider_connections')
          .select(['credential', 'base_url', 'label'])
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirst();
        if (
          row === undefined ||
          this.cipher.decrypt(row.credential) !== expected ||
          (expectedBaseUrl !== undefined && row.base_url !== expectedBaseUrl) ||
          (expectedLabel !== undefined && row.label !== expectedLabel)
        )
          return false;
      }
      const result = await tx
        .updateTable('provider_connections')
        .set({
          credential: this.cipher.encrypt(input.credential),
          ...(input.baseUrl === undefined ? {} : { base_url: input.baseUrl }),
          ...(input.models === undefined ? {} : { models: input.models }),
          ...(input.label === undefined ? {} : { label: input.label }),
          // A new login, or a refreshed one, is one the provider just issued.
          sign_in_state: 'ok',
          sign_in_checked_at: sql`now()`,
          credential_changed_at: sql`now()`,
          updated_at: sql`now()`,
        })
        .where('id', '=', id)
        .executeTakeFirst();
      return result.numUpdatedRows > 0n;
    });
  }

  /**
   * Record what the provider said about the account's sign-in. Returns the
   * state it had before when this changed it, so a caller can report the
   * change once; undefined when it was already so or the account is gone.
   * With `observedAt`, an account whose login changed since then — signed in
   * again while the provider was answering the old token — keeps its state.
   * The observer's clock is not the database's, so a login changed within
   * {@link SIGN_IN_CLOCK_SKEW_MS} before the observation counts as newer: such
   * an observation is dropped, and the next one records the state.
   */
  async markSignIn(
    id: string,
    state: ProviderSignInState,
    observedAt?: Date,
  ): Promise<ProviderSignInState | undefined> {
    let update = this.db
      .updateTable('provider_connections')
      .set({ sign_in_state: state, sign_in_checked_at: sql`now()` })
      .where('id', '=', id)
      .where('sign_in_state', '<>', state);
    if (observedAt !== undefined)
      update = update.where(
        'credential_changed_at',
        '<=',
        new Date(observedAt.getTime() - SIGN_IN_CLOCK_SKEW_MS),
      );
    const changed = await update.returning('id').executeTakeFirst();
    return changed === undefined ? undefined : state === 'ok' ? 'expired' : 'ok';
  }

  async rename(id: string, label: string | null): Promise<void> {
    await this.db
      .updateTable('provider_connections')
      .set({ label, updated_at: sql`now()` })
      .where('id', '=', id)
      .execute();
  }

  /**
   * Make one of the person's accounts their default, or with `null` clear the
   * choice. Returns false when the account does not serve them.
   */
  async setDefault(
    userId: string,
    provider: ProviderConnectionKind,
    connectionId: string | null,
  ): Promise<boolean> {
    if (connectionId === null) {
      await this.db
        .deleteFrom('user_provider_defaults')
        .where('user_id', '=', userId)
        .where('provider', '=', provider)
        .execute();
      return true;
    }
    const connection = await this.getById(connectionId);
    if (connection?.userId !== userId || connection.provider !== provider) return false;
    try {
      await this.db
        .insertInto('user_provider_defaults')
        .values({ user_id: userId, provider, connection_id: connectionId })
        .onConflict((conflict) =>
          conflict.columns(['user_id', 'provider']).doUpdateSet({ connection_id: connectionId }),
        )
        .execute();
    } catch (error) {
      // Removed in the meantime: it is not theirs to choose any more.
      if ((error as { code?: unknown }).code === '23503') return false;
      throw error;
    }
    return true;
  }

  /**
   * Remove one of the person's personal accounts. When it was their default and
   * `promote` holds, their oldest remaining account of the provider takes over,
   * so they are not left without one while they still have another.
   * Returns false when it is not their personal account.
   */
  async remove(userId: string, connectionId: string, promote = true): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      const wasDefault =
        (await tx
          .selectFrom('user_provider_defaults')
          .select('connection_id')
          .where('user_id', '=', userId)
          .where('connection_id', '=', connectionId)
          .executeTakeFirst()) !== undefined;
      const removed = await tx
        .deleteFrom('provider_connections')
        .where('id', '=', connectionId)
        .where('owner_id', '=', userId)
        .where('kind', '=', 'personal')
        .returning('provider')
        .executeTakeFirst();
      if (removed === undefined) return false;
      // Only a removed default is replaced; a person without one keeps it so.
      if (promote && wasDefault) await promoteDefault(tx, userId, removed.provider);
      return true;
    });
  }

  /** Every managed account, assigned or free, oldest first (ADR 0023 §3a). */
  async listManaged(): Promise<ManagedProviderConnectionStatus[]> {
    const rows = await this.db
      .selectFrom('provider_connections')
      .select([
        'id',
        'provider',
        'label',
        'assignee_id',
        'managed_by',
        'sign_in_state',
        'updated_at',
      ])
      .where('kind', '=', 'managed')
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      label: row.label,
      assigneeId: row.assignee_id,
      managedBy: row.managed_by,
      signIn: row.sign_in_state,
      updatedAt: row.updated_at,
    }));
  }

  /** Sign in a new managed account, free until it is assigned; returns its id. */
  async addManaged(
    managedBy: string,
    provider: ProviderConnectionKind,
    input: ProviderConnectionInput & { label?: string | null },
  ): Promise<string> {
    const id = randomUUID();
    await this.db
      .insertInto('provider_connections')
      .values({
        id,
        provider,
        kind: 'managed',
        label: input.label ?? null,
        credential: this.cipher.encrypt(input.credential),
        base_url: input.baseUrl ?? null,
        models: input.models ?? null,
        managed_by: managedBy,
      })
      .execute();
    return id;
  }

  /**
   * Give a managed account to exactly one person, or with `null` free it. The
   * previous holder loses it as their default — when `promotePrevious` holds
   * for them their oldest remaining account takes over — and the new one gets
   * it as theirs per `newDefault`. Returns the previous holder, or undefined when no
   * managed account has this id.
   */
  async assign(
    connectionId: string,
    assigneeId: string | null,
    options: { promotePrevious: (userId: string) => boolean; newDefault: DefaultChoice },
  ): Promise<{ previous: string | null } | undefined> {
    return this.db.transaction().execute(async (tx) => {
      const row = await tx
        .selectFrom('provider_connections')
        .select(['provider', 'assignee_id'])
        .where('id', '=', connectionId)
        .where('kind', '=', 'managed')
        .forUpdate()
        .executeTakeFirst();
      if (row === undefined) return undefined;
      const previous = row.assignee_id;
      if (previous === assigneeId) return { previous };
      await tx
        .updateTable('provider_connections')
        .set({ assignee_id: assigneeId, updated_at: sql`now()` })
        .where('id', '=', connectionId)
        .execute();
      // A default row is not tied to its holder by a key; left behind it would
      // point the previous holder at an account that no longer serves them.
      await tx
        .deleteFrom('user_provider_defaults')
        .where('connection_id', '=', connectionId)
        .execute();
      if (previous !== null && options.promotePrevious(previous))
        await promoteDefault(tx, previous, row.provider);
      if (assigneeId !== null && options.newDefault !== 'never') {
        const insert = tx
          .insertInto('user_provider_defaults')
          .values({ user_id: assigneeId, provider: row.provider, connection_id: connectionId });
        await (
          options.newDefault === 'always'
            ? insert.onConflict((conflict) =>
                conflict
                  .columns(['user_id', 'provider'])
                  .doUpdateSet({ connection_id: connectionId }),
              )
            : insert.onConflict((conflict) => conflict.columns(['user_id', 'provider']).doNothing())
        ).execute();
      }
      return { previous };
    });
  }

  /**
   * Remove a managed account. Its holder, if any, gets their oldest remaining
   * account as default when `promoteHolder` holds. Returns the holder, or
   * undefined when no managed account has this id.
   */
  async removeManaged(
    connectionId: string,
    promoteHolder: (userId: string) => boolean,
  ): Promise<{ holder: string | null; provider: ProviderConnectionKind } | undefined> {
    return this.db.transaction().execute(async (tx) => {
      const removed = await tx
        .deleteFrom('provider_connections')
        .where('id', '=', connectionId)
        .where('kind', '=', 'managed')
        .returning(['provider', 'assignee_id'])
        .executeTakeFirst();
      if (removed === undefined) return undefined;
      const holder = removed.assignee_id;
      // Its default row went with it (on delete cascade).
      if (holder !== null && promoteHolder(holder))
        await promoteDefault(tx, holder, removed.provider);
      return { holder, provider: removed.provider };
    });
  }

  /** Remove all of the person's personal accounts of a provider. */
  async delete(userId: string, provider: ProviderConnectionKind): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      await tx
        .deleteFrom('provider_connections')
        .where('owner_id', '=', userId)
        .where('provider', '=', provider)
        .where('kind', '=', 'personal')
        .execute();
      await promoteDefault(tx, userId, provider);
    });
  }

  /** The person's own default model for a project, or null. */
  async projectDefaultModel(userId: string, projectId: string): Promise<string | null> {
    const row = await this.db
      .selectFrom('user_project_preferences')
      .select('default_model')
      .where('user_id', '=', userId)
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return row?.default_model ?? null;
  }

  async setProjectDefaultModel(
    userId: string,
    projectId: string,
    model: string | null,
  ): Promise<void> {
    await this.db
      .insertInto('user_project_preferences')
      .values({ user_id: userId, project_id: projectId, default_model: model })
      .onConflict((conflict) =>
        conflict
          .columns(['user_id', 'project_id'])
          .doUpdateSet({ default_model: model, updated_at: sql`now()` }),
      )
      .execute();
  }

  /** The model the person last started work with in a project, or null. */
  async lastModel(userId: string, projectId: string): Promise<string | null> {
    const row = await this.db
      .selectFrom('user_project_preferences')
      .select('last_model')
      .where('user_id', '=', userId)
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return row?.last_model ?? null;
  }

  async setLastModel(userId: string, projectId: string, model: string): Promise<void> {
    await this.db
      .insertInto('user_project_preferences')
      .values({ user_id: userId, project_id: projectId, last_model: model })
      .onConflict((conflict) =>
        conflict
          .columns(['user_id', 'project_id'])
          .doUpdateSet({ last_model: model, updated_at: sql`now()` }),
      )
      .execute();
  }

  /** The model this person chose in a session, or null. */
  async sessionModel(sessionId: string, userId: string): Promise<string | null> {
    const row = await this.db
      .selectFrom('session_user_models')
      .select('model')
      .where('session_id', '=', sessionId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return row?.model ?? null;
  }

  /** The account this person chose with their model in a session, or null for their default. */
  async sessionConnection(sessionId: string, userId: string): Promise<string | null> {
    const row = await this.db
      .selectFrom('session_user_models')
      .select('connection_id')
      .where('session_id', '=', sessionId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return row?.connection_id ?? null;
  }

  /** Record the person's model for a session, with the account it runs on
   *  (`null`: their default for the model's provider; absent: the account they
   *  already chose, so switching only the model never drops that choice). */
  async setSessionModel(
    sessionId: string,
    userId: string,
    model: string,
    connectionId?: string | null,
  ): Promise<void> {
    const account = connectionId === undefined ? {} : { connection_id: connectionId };
    await this.db
      .insertInto('session_user_models')
      .values({
        session_id: sessionId,
        user_id: userId,
        model,
        connection_id: connectionId ?? null,
      })
      .onConflict((conflict) =>
        conflict
          .columns(['session_id', 'user_id'])
          .doUpdateSet({ model, ...account, updated_at: sql`now()` }),
      )
      .execute();
  }
}

/** Give the person a default again after theirs went away: their oldest
 *  remaining account of the provider, if they have one. */
async function promoteDefault(
  tx: Transaction<Database>,
  userId: string,
  provider: ProviderConnectionKind,
): Promise<void> {
  const next = await tx
    .selectFrom('provider_connections')
    .select('id')
    .where('provider', '=', provider)
    .where((eb) => eb.or([eb('owner_id', '=', userId), eb('assignee_id', '=', userId)]))
    .orderBy('created_at')
    .orderBy('id')
    .executeTakeFirst();
  if (next === undefined) return;
  await tx
    .insertInto('user_provider_defaults')
    .values({ user_id: userId, provider, connection_id: next.id })
    .onConflict((conflict) => conflict.columns(['user_id', 'provider']).doNothing())
    .execute();
}
