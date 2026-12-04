import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { SecretCipher } from './crypto.js';
import type { Database } from './schema.js';

export type ProviderConnectionKind = 'claude' | 'codex' | 'opencode';

/** A person's own account, or one an administrator provides and assigned to them. */
export type ProviderConnectionOwnership = 'personal' | 'managed';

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
  models: string | null;
  isDefault: boolean;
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
  managed_by: string | null;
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
        'c.managed_by',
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
      models: row.models,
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

  /**
   * The account a person's turn runs on: `connectionId` when it is theirs and of
   * this provider, otherwise their default. A named account that is not theirs
   * (any more) is never replaced by someone else's.
   */
  async select(
    userId: string,
    provider: ProviderConnectionKind,
    connectionId: string | null | undefined,
  ): Promise<UserProviderConnection | undefined> {
    if (connectionId === null || connectionId === undefined) return this.get(userId, provider);
    const connection = await this.getById(connectionId);
    return connection?.userId === userId && connection.provider === provider
      ? (connection as UserProviderConnection)
      : this.get(userId, provider);
  }

  /** Every account that serves a person, decrypted, default first. */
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
      models: row.models,
      isDefault: row.default_id !== null,
      updatedAt: row.updated_at,
    }));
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
    input: ProviderConnectionInput,
    expected?: string,
  ): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      if (expected !== undefined) {
        // Locked, so a sign-in or removal cannot land between the comparison
        // and the write.
        const row = await tx
          .selectFrom('provider_connections')
          .select('credential')
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirst();
        if (row === undefined || this.cipher.decrypt(row.credential) !== expected) return false;
      }
      const result = await tx
        .updateTable('provider_connections')
        .set({
          credential: this.cipher.encrypt(input.credential),
          ...(input.baseUrl === undefined ? {} : { base_url: input.baseUrl }),
          ...(input.models === undefined ? {} : { models: input.models }),
          updated_at: sql`now()`,
        })
        .where('id', '=', id)
        .executeTakeFirst();
      return result.numUpdatedRows > 0n;
    });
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
    await this.db
      .insertInto('user_provider_defaults')
      .values({ user_id: userId, provider, connection_id: connectionId })
      .onConflict((conflict) =>
        conflict.columns(['user_id', 'provider']).doUpdateSet({ connection_id: connectionId }),
      )
      .execute();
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
   *  (`null`: their default for the model's provider). */
  async setSessionModel(
    sessionId: string,
    userId: string,
    model: string,
    connectionId: string | null = null,
  ): Promise<void> {
    await this.db
      .insertInto('session_user_models')
      .values({ session_id: sessionId, user_id: userId, model, connection_id: connectionId })
      .onConflict((conflict) =>
        conflict
          .columns(['session_id', 'user_id'])
          .doUpdateSet({ model, connection_id: connectionId, updated_at: sql`now()` }),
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
