import type { ExpressionBuilder, Kysely } from 'kysely';
import type { Database } from './schema.js';

/** Whose data key encrypts a value (ADR 0035). */
export type SafeKeyOwnerRef =
  { kind: 'project'; projectId: string } | { kind: 'person'; personId: string };

/** A data key as the Safe wrapped it under its master key. */
export interface SafeOwnerKeyRecord {
  keyId: string;
  wrapped: string;
}

/** A value as the Safe sealed it under an owner's data key. */
export interface SafeSealedValue {
  keyId: string;
  nonce: string;
  ciphertext: string;
}

export type SafeSecretUsageRule = 'everyone' | 'code' | 'owner';

/** A stored built-in secret: metadata and the current version's ciphertext. */
export interface SafeSecretRow extends SafeSealedValue {
  id: string;
  projectId: string;
  name: string;
  usage: SafeSecretUsageRule;
  owner: SafeKeyOwnerRef;
  createdBy: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  updatedBy: string;
}

/** The project already has a built-in secret of that name. */
export class DuplicateSafeSecretError extends Error {
  constructor(name: string) {
    super(`A secret named ${name} already exists in this project`);
    this.name = 'DuplicateSafeSecretError';
  }
}

/**
 * Another secret, possibly in another project, has the ID the app chose. The app picks
 * a new one; the message names no project, so it reveals nothing about where.
 */
export class SafeSecretIdTakenError extends Error {
  constructor() {
    super('This secret ID is already in use');
    this.name = 'SafeSecretIdTakenError';
  }
}

/**
 * The owner's stored data key is not the one the value was sealed under: another import
 * created the owner's first key at the same time. The value can be imported again with
 * the stored key.
 */
export class SafeOwnerKeyChangedError extends Error {
  constructor() {
    super("The owner's data key changed while the secret was being saved");
    this.name = 'SafeOwnerKeyChangedError';
  }
}

/** The secret changed or was deleted since the caller read it. */
export class SafeSecretChangedError extends Error {
  constructor() {
    super('The secret changed since it was opened. Open it again before saving.');
    this.name = 'SafeSecretChangedError';
  }
}

/** A personal secret cannot be stored for someone outside its project. */
export class SafeSecretOwnerNotMemberError extends Error {
  constructor() {
    super('Only a project member can own an "Only me" secret.');
    this.name = 'SafeSecretOwnerNotMemberError';
  }
}

type Tx = Kysely<Database>;

/**
 * Runs inside the change's transaction, after the change: a failure rolls the change
 * back, so a change is never stored without its audit record.
 */
export type SafeSecretChangeRecorder = (
  tx: Kysely<Database>,
  secret: SafeSecretRow,
) => Promise<void>;

/** The primary key, as opposed to the per-project name, made the insert fail. */
function isIdViolation(error: unknown): boolean {
  const { constraint, message } = error as { constraint?: unknown; message?: unknown };
  return constraint === 'safe_secrets_pkey' || String(message).includes('safe_secrets_pkey');
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    ((error as { code?: unknown }).code === '23505' ||
      /unique|duplicate key/iu.test(String((error as { message?: unknown }).message)))
  );
}

const SECRET_COLUMNS = [
  'id',
  'project_id',
  'name',
  'usage',
  'owner_kind',
  'owner_id',
  'created_by',
  'version',
  'key_id',
  'nonce',
  'ciphertext',
  'created_at',
  'updated_at',
  'updated_by',
] as const;

type SecretRowData = {
  id: string;
  project_id: string;
  name: string;
  usage: SafeSecretUsageRule;
  owner_kind: 'project' | 'person';
  owner_id: string;
  created_by: string;
  version: number;
  key_id: string;
  nonce: string;
  ciphertext: string;
  created_at: Date;
  updated_at: Date;
  updated_by: string;
};

function toRow(row: SecretRowData): SafeSecretRow {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    usage: row.usage,
    owner:
      row.owner_kind === 'project'
        ? { kind: 'project', projectId: row.owner_id }
        : { kind: 'person', personId: row.owner_id },
    createdBy: row.created_by,
    version: row.version,
    keyId: row.key_id,
    nonce: row.nonce,
    ciphertext: row.ciphertext,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  };
}

function ownerId(owner: SafeKeyOwnerRef): string {
  return owner.kind === 'project' ? owner.projectId : owner.personId;
}

/** Serializes writes in one project with each other and with the project's deletion. */
export async function lockProject(tx: Tx, projectId: string): Promise<boolean> {
  const rows = await tx
    .selectFrom('projects')
    .select('id')
    .where('id', '=', projectId)
    .forNoKeyUpdate()
    .execute();
  return rows.length > 0;
}

/** Locks projects in ID order, so two shares between the same projects cannot deadlock. */
async function lockProjects(tx: Tx, projectIds: readonly string[]): Promise<boolean> {
  for (const projectId of [...new Set(projectIds)].sort())
    if (!(await lockProject(tx, projectId))) return false;
  return true;
}

/** The actor lacks Manage in a project the change needs, checked in its transaction. */
export class SafeSecretManageRequiredError extends Error {
  constructor() {
    super('Managing the project is required for this change.');
    this.name = 'SafeSecretManageRequiredError';
  }
}

/** Why "Use in other projects" refused a share. */
export class SafeSecretShareRefusedError extends Error {
  constructor(readonly reason: 'same_project' | 'owner_only' | 'limit') {
    super(
      reason === 'same_project'
        ? 'A secret is always available in its own project.'
        : reason === 'owner_only'
          ? 'Only the person who chose "Only me" can share this secret.'
          : `A secret can be used in at most ${SAFE_SECRET_SHARE_LIMIT} further projects.`,
    );
    this.name = 'SafeSecretShareRefusedError';
  }
}

/** "Only me" needs the owner's own consent to sharing, so shares end before the switch. */
export class SafeSecretSharedError extends Error {
  constructor() {
    super('End this secret\'s use in other projects before choosing "Only me".');
    this.name = 'SafeSecretSharedError';
  }
}

/** ADR 0035: a secret reaches at most this many further projects. */
export const SAFE_SECRET_SHARE_LIMIT = 64;

/** The project no longer exists. */
export class SafeSecretProjectGoneError extends Error {
  constructor() {
    super('project not found');
    this.name = 'SafeSecretProjectGoneError';
  }
}

/**
 * Built-in secrets (ADR 0035). The store keeps what the Safe returned and never sees a
 * value: ciphertext under an owner's data key, and that key wrapped by the Safe's master
 * key. Names are unique per project; whether a name collides with the project's default
 * Doppler binding is the caller's check, because only Doppler knows that binding's names.
 */
export class SafeSecretStore {
  constructor(private readonly db: Kysely<Database>) {}

  async list(projectId: string): Promise<SafeSecretRow[]> {
    const rows = await this.db
      .selectFrom('safe_secrets')
      .select(SECRET_COLUMNS)
      .where('project_id', '=', projectId)
      .orderBy('name')
      .execute();
    return rows.map(toRow);
  }

  /** The project's own secrets and those shared into it; the row keeps its home project. */
  async listAvailable(projectId: string): Promise<SafeSecretRow[]> {
    const rows = await this.db
      .selectFrom('safe_secrets')
      .select(SECRET_COLUMNS)
      .where((eb) => availableIn(eb, projectId))
      .orderBy('name')
      .execute();
    return rows.map(toRow);
  }

  /** A secret usable in the project: its own, or one shared into it. */
  async getAvailable(projectId: string, id: string): Promise<SafeSecretRow | undefined> {
    const row = await this.db
      .selectFrom('safe_secrets')
      .select(SECRET_COLUMNS)
      .where('id', '=', id)
      .where((eb) => availableIn(eb, projectId))
      .executeTakeFirst();
    return row === undefined ? undefined : toRow(row);
  }

  /** The further projects each of these secrets is shared into, in ID order. */
  async sharesOf(secretIds: readonly string[]): Promise<Map<string, string[]>> {
    const shares = new Map<string, string[]>();
    if (secretIds.length === 0) return shares;
    const rows = await this.db
      .selectFrom('safe_secret_shares')
      .select(['secret_id', 'project_id'])
      .where('secret_id', 'in', [...secretIds])
      .orderBy('project_id')
      .execute();
    for (const row of rows)
      shares.set(row.secret_id, [...(shares.get(row.secret_id) ?? []), row.project_id]);
    return shares;
  }

  /**
   * Makes a secret available in a further project. Needs Manage in both projects, and
   * the owner for an "Only me" secret. The name must be free among the target's own and
   * shared secrets; the default Doppler binding is the caller's check. Returns the
   * secret's targets afterwards; sharing again changes nothing and records nothing.
   */
  async share(input: {
    projectId: string;
    id: string;
    targetProjectId: string;
    sharedBy: string;
    record: SafeSecretChangeRecorder;
    /** Retires approvals a concurrent earlier unshare could have missed. */
    revoke: (tx: Tx, secret: SafeSecretRow) => Promise<void>;
  }): Promise<string[]> {
    if (input.projectId === input.targetProjectId)
      throw new SafeSecretShareRefusedError('same_project');
    return this.db.transaction().execute(async (tx) => {
      if (!(await lockProjects(tx, [input.projectId, input.targetProjectId])))
        throw new SafeSecretProjectGoneError();
      await requireManage(tx, input.projectId, input.sharedBy);
      await requireManage(tx, input.targetProjectId, input.sharedBy);
      const row = await tx
        .selectFrom('safe_secrets')
        .select(SECRET_COLUMNS)
        .where('project_id', '=', input.projectId)
        .where('id', '=', input.id)
        .executeTakeFirst();
      if (row === undefined) throw new SafeSecretChangedError();
      const secret = toRow(row);
      if (secret.owner.kind === 'person' && secret.owner.personId !== input.sharedBy)
        throw new SafeSecretShareRefusedError('owner_only');
      const current = (
        await tx
          .selectFrom('safe_secret_shares')
          .select('project_id')
          .where('secret_id', '=', input.id)
          .execute()
      ).map(({ project_id }) => project_id);
      if (current.includes(input.targetProjectId)) return current.sort();
      if (current.length >= SAFE_SECRET_SHARE_LIMIT) throw new SafeSecretShareRefusedError('limit');
      if (await nameTakenIn(tx, input.targetProjectId, secret.name))
        throw new DuplicateSafeSecretError(secret.name);
      await tx
        .insertInto('safe_secret_shares')
        .values({
          secret_id: input.id,
          project_id: input.targetProjectId,
          shared_by: input.sharedBy,
        })
        .execute();
      await input.record(tx, secret);
      // Nothing approved for this secret in the target can be valid before it is shared,
      // so a new share starts without approvals that outlived an earlier one.
      await input.revoke(tx, secret);
      return [...current, input.targetProjectId].sort();
    });
  }

  /**
   * Ends a share from either side: `managedIn` is the secret's project or the target,
   * and the actor needs Manage there. `revoke` ends what was approved for the secret in
   * the target in the same transaction. False when there was no such share.
   */
  async unshare(input: {
    id: string;
    targetProjectId: string;
    managedIn: string;
    managedBy: string;
    record: SafeSecretChangeRecorder;
    revoke: (tx: Tx, secret: SafeSecretRow) => Promise<void>;
  }): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      const home = await tx
        .selectFrom('safe_secrets')
        .select('project_id')
        .where('id', '=', input.id)
        .executeTakeFirst();
      if (home === undefined) return false;
      if (input.managedIn !== home.project_id && input.managedIn !== input.targetProjectId)
        return false;
      if (!(await lockProjects(tx, [home.project_id, input.targetProjectId]))) return false;
      await requireManage(tx, input.managedIn, input.managedBy);
      const removed = await tx
        .deleteFrom('safe_secret_shares')
        .where('secret_id', '=', input.id)
        .where('project_id', '=', input.targetProjectId)
        .returning('secret_id')
        .executeTakeFirst();
      if (removed === undefined) return false;
      const row = await tx
        .selectFrom('safe_secrets')
        .select(SECRET_COLUMNS)
        .where('id', '=', input.id)
        .executeTakeFirstOrThrow();
      const secret = toRow(row);
      await input.record(tx, secret);
      await input.revoke(tx, secret);
      return true;
    });
  }

  async get(projectId: string, id: string): Promise<SafeSecretRow | undefined> {
    const row = await this.db
      .selectFrom('safe_secrets')
      .select(SECRET_COLUMNS)
      .where('project_id', '=', projectId)
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? undefined : toRow(row);
  }

  async getByName(projectId: string, name: string): Promise<SafeSecretRow | undefined> {
    const row = await this.db
      .selectFrom('safe_secrets')
      .select(SECRET_COLUMNS)
      .where('project_id', '=', projectId)
      .where('name', '=', name)
      .executeTakeFirst();
    return row === undefined ? undefined : toRow(row);
  }

  /** Use one snapshot for active personal aliases and deleted aliases still in mappings. */
  async hiddenPrivateNames(projectId: string, personId: string | null): Promise<string[]> {
    let active = this.db
      .selectFrom('safe_secrets')
      .select('name')
      .where((eb) => availableIn(eb, projectId))
      .where('owner_kind', '=', 'person');
    if (personId !== null) active = active.where('owner_id', '!=', personId);
    const rows = await active
      .unionAll((eb) =>
        eb
          .selectFrom('safe_secret_id_reservations as reservation')
          .select('private_name as name')
          .where('project_id', '=', projectId)
          .where('private_name', 'is not', null)
          .where((eb) =>
            eb.not(
              eb.exists(
                eb
                  .selectFrom('safe_secrets')
                  .select('id')
                  .whereRef('safe_secrets.project_id', '=', 'reservation.project_id')
                  .whereRef('safe_secrets.name', '=', 'reservation.private_name'),
              ),
            ),
          )
          .$narrowType<{ name: string }>(),
      )
      .execute();
    return rows.map(({ name }) => name);
  }

  /** The owner's data key, or undefined before its first secret. */
  async ownerKey(owner: SafeKeyOwnerRef): Promise<SafeOwnerKeyRecord | undefined> {
    return ownerKeyIn(this.db, owner);
  }

  /** The data key with this ID; a stored value names the key it was sealed under. */
  async ownerKeyById(keyId: string): Promise<SafeOwnerKeyRecord | undefined> {
    const row = await this.db
      .selectFrom('safe_owner_keys')
      .select(['key_id', 'wrapped'])
      .where('key_id', '=', keyId)
      .executeTakeFirst();
    return row === undefined ? undefined : { keyId: row.key_id, wrapped: row.wrapped };
  }

  /**
   * Stores a new secret at version 1. `ownerKey` is the key the value was sealed under:
   * the owner's stored key, or a new one the Safe created for the owner's first secret,
   * which is stored with it. A different stored key means another first import won.
   */
  async create(input: {
    id: string;
    projectId: string;
    name: string;
    usage: SafeSecretUsageRule;
    owner: SafeKeyOwnerRef;
    createdBy: string;
    checkManage?: boolean;
    ownerKey: SafeOwnerKeyRecord;
    sealed: SafeSealedValue;
    record?: SafeSecretChangeRecorder;
  }): Promise<SafeSecretRow> {
    if (input.sealed.keyId !== input.ownerKey.keyId) throw new SafeOwnerKeyChangedError();
    return this.db.transaction().execute(async (tx) => {
      if (!(await lockProject(tx, input.projectId))) throw new SafeSecretProjectGoneError();
      if (input.checkManage) await requireManage(tx, input.projectId, input.createdBy);
      await requireOwnerMembership(tx, input.projectId, input.owner);
      // A deleted identity must never match its old approvals or in-flight writes.
      const reserved = await tx
        .insertInto('safe_secret_id_reservations')
        .values({
          id: input.id,
          project_id: input.projectId,
          private_name: input.owner.kind === 'person' ? input.name : null,
        })
        .onConflict((conflict) => conflict.column('id').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!reserved) throw new SafeSecretIdTakenError();
      // The unique index covers the project's own names; shared ones are checked here.
      if (await nameTakenIn(tx, input.projectId, input.name))
        throw new DuplicateSafeSecretError(input.name);
      await keepOwnerKey(tx, input.owner, input.ownerKey);
      const now = new Date().toISOString();
      let created: SafeSecretRow;
      try {
        const row = await tx
          .insertInto('safe_secrets')
          .values({
            id: input.id,
            project_id: input.projectId,
            name: input.name,
            usage: input.usage,
            owner_kind: input.owner.kind,
            owner_id: ownerId(input.owner),
            created_by: input.createdBy,
            version: 1,
            key_id: input.sealed.keyId,
            nonce: input.sealed.nonce,
            ciphertext: input.sealed.ciphertext,
            created_at: now,
            updated_at: now,
            updated_by: input.createdBy,
          })
          .returning(SECRET_COLUMNS)
          .executeTakeFirstOrThrow();
        created = toRow(row);
      } catch (error) {
        if (isUniqueViolation(error))
          throw isIdViolation(error)
            ? new SafeSecretIdTakenError()
            : new DuplicateSafeSecretError(input.name);
        throw error;
      }
      await input.record?.(tx, created);
      return created;
    });
  }

  /**
   * Replaces the value with the next version. Succeeds only while the secret is still at
   * `expectedVersion` and its owner's key is the one the value was sealed under, so a
   * concurrent change is refused rather than overwritten.
   */
  async replace(input: {
    projectId: string;
    id: string;
    expectedVersion: number;
    updatedBy: string;
    checkManage?: boolean;
    sealed: SafeSealedValue;
    record?: SafeSecretChangeRecorder;
  }): Promise<SafeSecretRow> {
    return this.update(input);
  }

  /**
   * Keeps an import of a protected secret's next value until it is stored (ADR 0038), only
   * while the secret is still at `expectedVersion` and no other import waits. False
   * otherwise: a waiting import may be the only copy of a value the Safe committed.
   */
  async setPendingImport(
    projectId: string,
    id: string,
    expectedVersion: number,
    pending: unknown,
  ): Promise<boolean> {
    const result = await this.db
      .updateTable('safe_secrets')
      .set({ pending_import: JSON.stringify(pending) })
      .where('project_id', '=', projectId)
      .where('id', '=', id)
      .where('version', '=', expectedVersion)
      .where('pending_import', 'is', null)
      .executeTakeFirst();
    return (result.numUpdatedRows ?? 0n) > 0n;
  }

  /** The import still waiting to be stored, unparsed; undefined without one. */
  async pendingImport(projectId: string, id: string): Promise<unknown> {
    const row = await this.db
      .selectFrom('safe_secrets')
      .select('pending_import')
      .where('project_id', '=', projectId)
      .where('id', '=', id)
      .executeTakeFirst();
    return row?.pending_import ?? undefined;
  }

  /** Secrets with an import still waiting to be stored, for a sweep at start. */
  async withPendingImports(): Promise<{ projectId: string; id: string }[]> {
    const rows = await this.db
      .selectFrom('safe_secrets')
      .select(['project_id', 'id'])
      .where('pending_import', 'is not', null)
      .execute();
    return rows.map((row) => ({ projectId: row.project_id, id: row.id }));
  }

  /** Drops an import the Safe will never commit, only while the secret is at `version`. */
  async clearPendingImport(projectId: string, id: string, version: number): Promise<void> {
    await this.db
      .updateTable('safe_secrets')
      .set({ pending_import: null })
      .where('project_id', '=', projectId)
      .where('id', '=', id)
      .where('version', '=', version)
      .execute();
  }

  /** Commits the rule and resealed value together using the version the caller saw. */
  async changeUsage(input: {
    projectId: string;
    id: string;
    expectedVersion: number;
    updatedBy: string;
    usage: SafeSecretUsageRule;
    owner: SafeKeyOwnerRef;
    ownerKey: SafeOwnerKeyRecord;
    sealed: SafeSealedValue;
    record: SafeSecretChangeRecorder;
  }): Promise<SafeSecretRow> {
    if (input.sealed.keyId !== input.ownerKey.keyId) throw new SafeOwnerKeyChangedError();
    return this.update(input, input);
  }

  private async update(
    input: {
      projectId: string;
      id: string;
      expectedVersion: number;
      updatedBy: string;
      checkManage?: boolean;
      sealed: SafeSealedValue;
      record?: SafeSecretChangeRecorder;
    },
    rule?: { usage: SafeSecretUsageRule; owner: SafeKeyOwnerRef; ownerKey: SafeOwnerKeyRecord },
  ): Promise<SafeSecretRow> {
    return this.db.transaction().execute(async (tx) => {
      if (!(await lockProject(tx, input.projectId))) throw new SafeSecretProjectGoneError();
      if (rule || input.checkManage) await requireManage(tx, input.projectId, input.updatedBy);
      const current = await tx
        .selectFrom('safe_secrets')
        .select(SECRET_COLUMNS)
        .where('project_id', '=', input.projectId)
        .where('id', '=', input.id)
        .forUpdate()
        .executeTakeFirst();
      if (current === undefined || current.version !== input.expectedVersion)
        throw new SafeSecretChangedError();
      const owner = rule?.owner ?? toRow(current).owner;
      if (
        rule?.owner.kind === 'person' &&
        (current.owner_kind !== 'person' || current.owner_id !== rule.owner.personId)
      ) {
        const shared = await tx
          .selectFrom('safe_secret_shares')
          .select('project_id')
          .where('secret_id', '=', input.id)
          .executeTakeFirst();
        if (shared !== undefined) throw new SafeSecretSharedError();
      }
      if (rule !== undefined) {
        await requireOwnerMembership(tx, input.projectId, rule.owner);
        await keepOwnerKey(tx, rule.owner, rule.ownerKey);
        await tx
          .updateTable('safe_secret_id_reservations')
          .set({ private_name: rule.owner.kind === 'person' ? current.name : null })
          .where('id', '=', input.id)
          .execute();
      }
      const key = rule?.ownerKey ?? (await ownerKeyIn(tx, owner));
      if (key === undefined || key.keyId !== input.sealed.keyId)
        throw new SafeOwnerKeyChangedError();
      const row = await tx
        .updateTable('safe_secrets')
        .set({
          usage: rule?.usage ?? current.usage,
          owner_kind: owner.kind,
          owner_id: ownerId(owner),
          version: input.expectedVersion + 1,
          key_id: input.sealed.keyId,
          nonce: input.sealed.nonce,
          ciphertext: input.sealed.ciphertext,
          updated_at: new Date().toISOString(),
          updated_by: input.updatedBy,
          // A new version is stored; an import still waiting is done or superseded.
          pending_import: null,
        })
        .where('id', '=', input.id)
        .returning(SECRET_COLUMNS)
        .executeTakeFirstOrThrow();
      const replaced = toRow(row);
      await input.record?.(tx, replaced);
      return replaced;
    });
  }

  /**
   * Deletes the secret, or refuses with {@link SafeSecretChangedError} when it is gone or
   * no longer at `expectedVersion`, so a value replaced meanwhile is not deleted unseen.
   */
  async delete(input: {
    projectId: string;
    id: string;
    expectedVersion: number;
    managedBy?: string;
    record?: SafeSecretChangeRecorder;
  }): Promise<SafeSecretRow> {
    return this.db.transaction().execute(async (tx) => {
      if (!(await lockProject(tx, input.projectId))) throw new SafeSecretProjectGoneError();
      if (input.managedBy !== undefined) await requireManage(tx, input.projectId, input.managedBy);
      const row = await tx
        .deleteFrom('safe_secrets')
        .where('project_id', '=', input.projectId)
        .where('id', '=', input.id)
        .where('version', '=', input.expectedVersion)
        .returning(SECRET_COLUMNS)
        .executeTakeFirst();
      if (row === undefined) throw new SafeSecretChangedError();
      const deleted = toRow(row);
      await input.record?.(tx, deleted);
      return deleted;
    });
  }

  /** The projects of the person's "Only me" secrets that are shared into this project. */
  async sharedOwnedByPersonFrom(tx: Tx, projectId: string, personId: string): Promise<string[]> {
    const rows = await tx
      .selectFrom('safe_secret_shares')
      .innerJoin('safe_secrets', 'safe_secrets.id', 'safe_secret_shares.secret_id')
      .select('safe_secrets.project_id')
      .distinct()
      .where('safe_secret_shares.project_id', '=', projectId)
      .where('safe_secrets.owner_kind', '=', 'person')
      .where('safe_secrets.owner_id', '=', personId)
      .execute();
    return rows.map(({ project_id }) => project_id);
  }

  /**
   * Called by member removal like {@link deleteOwnedByPerson}: the person's "Only me"
   * secrets from other projects stop being available in the project they leave. Only
   * that project is locked; the caller takes the audit chain locks of every project it
   * records in first, in ID order (see {@link sharedOwnedByPersonFrom}).
   */
  async unshareOwnedByPerson(
    tx: Tx,
    projectId: string,
    personId: string,
    record: SafeSecretChangeRecorder,
  ): Promise<void> {
    const rows = await tx
      .deleteFrom('safe_secret_shares')
      .where('project_id', '=', projectId)
      .where('secret_id', 'in', (eb) =>
        eb
          .selectFrom('safe_secrets')
          .select('id')
          .where('owner_kind', '=', 'person')
          .where('owner_id', '=', personId),
      )
      .returning('secret_id')
      .execute();
    if (rows.length === 0) return;
    const secrets = await tx
      .selectFrom('safe_secrets')
      .select(SECRET_COLUMNS)
      .where(
        'id',
        'in',
        rows.map(({ secret_id }) => secret_id),
      )
      .execute();
    for (const row of secrets) await record(tx, toRow(row));
  }

  /** Called by member removal inside its transaction, with the project locked. */
  async deleteOwnedByPerson(
    tx: Tx,
    projectId: string,
    personId: string,
    record: SafeSecretChangeRecorder,
  ): Promise<void> {
    const rows = await tx
      .deleteFrom('safe_secrets')
      .where('project_id', '=', projectId)
      .where('owner_kind', '=', 'person')
      .where('owner_id', '=', personId)
      .returning(SECRET_COLUMNS)
      .execute();
    for (const row of rows) await record(tx, toRow(row));
  }
}

/** Rows of `safe_secrets` usable in a project: its own and those shared into it. */
function availableIn(eb: ExpressionBuilder<Database, 'safe_secrets'>, projectId: string) {
  return eb.or([
    eb('safe_secrets.project_id', '=', projectId),
    eb(
      'safe_secrets.id',
      'in',
      eb.selectFrom('safe_secret_shares').select('secret_id').where('project_id', '=', projectId),
    ),
  ]);
}

/** Whether a built-in name, own or shared, is used in the project. Call with it locked. */
async function nameTakenIn(tx: Tx, projectId: string, name: string): Promise<boolean> {
  const taken = await tx
    .selectFrom('safe_secrets')
    .select('id')
    .where('name', '=', name)
    .where((eb) => availableIn(eb, projectId))
    .executeTakeFirst();
  return taken !== undefined;
}

/** The project lock serializes this check with member removal and its secret deletions. */
export async function requireManage(tx: Tx, projectId: string, userId: string): Promise<void> {
  const user = await tx
    .selectFrom('users')
    .select(['role', 'status'])
    .where('id', '=', userId)
    .forShare()
    .executeTakeFirst();
  if (user?.status !== 'active') throw new SafeSecretManageRequiredError();
  if (user.role === 'administrator') return;
  const member = await tx
    .selectFrom('project_memberships')
    .select('can_manage')
    .where('project_id', '=', projectId)
    .where('user_id', '=', userId)
    .forShare()
    .executeTakeFirst();
  if (!member?.can_manage) throw new SafeSecretManageRequiredError();
}

async function requireOwnerMembership(tx: Tx, projectId: string, owner: SafeKeyOwnerRef) {
  if (owner.kind !== 'person') return;
  const member = await tx
    .selectFrom('project_memberships')
    .select('user_id')
    .where('project_id', '=', projectId)
    .where('user_id', '=', owner.personId)
    .executeTakeFirst();
  if (member === undefined) throw new SafeSecretOwnerNotMemberError();
}

async function ownerKeyIn(db: Tx, owner: SafeKeyOwnerRef): Promise<SafeOwnerKeyRecord | undefined> {
  const row = await db
    .selectFrom('safe_owner_keys')
    .select(['key_id', 'wrapped'])
    .where(owner.kind === 'project' ? 'project_id' : 'person_id', '=', ownerId(owner))
    .executeTakeFirst();
  return row === undefined ? undefined : { keyId: row.key_id, wrapped: row.wrapped };
}

/** Stores the owner's first key, or checks that the given key is the stored one. */
async function keepOwnerKey(tx: Tx, owner: SafeKeyOwnerRef, key: SafeOwnerKeyRecord) {
  const stored = await ownerKeyIn(tx, owner);
  if (stored !== undefined) {
    if (stored.keyId !== key.keyId || stored.wrapped !== key.wrapped)
      throw new SafeOwnerKeyChangedError();
    return;
  }
  const inserted = await tx
    .insertInto('safe_owner_keys')
    .values({
      key_id: key.keyId,
      project_id: owner.kind === 'project' ? owner.projectId : null,
      person_id: owner.kind === 'person' ? owner.personId : null,
      wrapped: key.wrapped,
    })
    // A concurrent first key for the same owner, committed after this read.
    .onConflict((conflict) => conflict.doNothing())
    .returning('key_id')
    .executeTakeFirst();
  if (inserted === undefined) throw new SafeOwnerKeyChangedError();
}
