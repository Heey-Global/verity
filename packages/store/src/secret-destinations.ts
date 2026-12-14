import type { Kysely } from 'kysely';
import type { Database } from './schema.js';
import { lockProject, requireManage, SafeSecretProjectGoneError } from './safe-secrets.js';

/** The most destinations one secret has (ADR 0036). */
export const SECRET_DESTINATION_LIMIT = 16;

/** Which secret a destination belongs to. `projectId` is the project that manages it. */
export type SecretDestinationTarget =
  | { kind: 'builtin'; projectId: string; secretId: string }
  | { kind: 'doppler'; projectId: string; bindingId: string; secretName: string };

/**
 * Runs inside the change's transaction, after it: a failure rolls the change back, so a
 * destination is never added or removed without its audit record.
 */
export type SecretDestinationChangeRecorder = (
  tx: Kysely<Database>,
  change: { action: 'destination_added' | 'destination_removed'; destination: string },
) => Promise<void>;

/** The secret is gone, or does not belong to the project that names it. */
export class SecretDestinationTargetGoneError extends Error {
  constructor() {
    super('secret not found');
    this.name = 'SecretDestinationTargetGoneError';
  }
}

/** The secret already has {@link SECRET_DESTINATION_LIMIT} destinations. */
export class SecretDestinationLimitError extends Error {
  constructor() {
    super(`A secret has at most ${String(SECRET_DESTINATION_LIMIT)} destinations`);
    this.name = 'SecretDestinationLimitError';
  }
}

type Tx = Kysely<Database>;

/**
 * Destinations of project secrets (ADR 0036). Only members with Manage in the secret's
 * project change them, and each change is recorded in the same transaction. Values
 * are checked by the caller against `secretDestinationSchema`; the table refuses
 * anything else as well.
 */
export class SecretDestinationStore {
  private readonly source: () => Kysely<Database>;

  /** A database, or a getter for the facade's current one. */
  constructor(db: Kysely<Database> | (() => Kysely<Database>)) {
    this.source = typeof db === 'function' ? db : () => db;
  }

  private get db(): Kysely<Database> {
    return this.source();
  }

  /** Destinations of built-in secrets, by secret ID, each sorted. */
  async ofBuiltin(secretIds: readonly string[]): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    if (secretIds.length === 0) return result;
    const rows = await this.db
      .selectFrom('secret_destinations')
      .select(['secret_id', 'destination'])
      .where('secret_id', 'in', [...secretIds])
      .orderBy('destination')
      .execute();
    for (const row of rows)
      if (row.secret_id !== null)
        result.set(row.secret_id, [...(result.get(row.secret_id) ?? []), row.destination]);
    return result;
  }

  /** Destinations of Doppler secrets in these bindings, by `bindingId/NAME`, sorted. */
  async ofDoppler(bindingIds: readonly string[]): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    if (bindingIds.length === 0) return result;
    const rows = await this.db
      .selectFrom('secret_destinations')
      .select(['binding_id', 'secret_name', 'destination'])
      .where('binding_id', 'in', [...bindingIds])
      .orderBy('destination')
      .execute();
    for (const row of rows) {
      if (row.binding_id === null || row.secret_name === null) continue;
      const key = dopplerDestinationKey(row.binding_id, row.secret_name);
      result.set(key, [...(result.get(key) ?? []), row.destination]);
    }
    return result;
  }

  /** Adds a destination; returns `false`, recording nothing, when it was already there. */
  async add(input: {
    target: SecretDestinationTarget;
    destination: string;
    addedBy: string;
    record: SecretDestinationChangeRecorder;
  }): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => this.addIn(tx, input));
  }

  /**
   * Adds one destination to several secrets at once, or to none: a refusal for any of
   * them, such as missing Manage in a shared secret's own project, rolls back the rest.
   */
  async addAll(input: {
    entries: readonly {
      target: SecretDestinationTarget;
      record: SecretDestinationChangeRecorder;
    }[];
    destination: string;
    addedBy: string;
    /** Checks Manage, the secrets and the limit, and changes and records nothing. */
    check?: true;
  }): Promise<void> {
    // Projects are locked in one order, so two concurrent calls cannot deadlock.
    const entries = [...input.entries].sort((a, b) =>
      a.target.projectId.localeCompare(b.target.projectId),
    );
    await this.db.transaction().execute(async (tx) => {
      for (const { target, record } of entries)
        await this.addIn(tx, {
          target,
          record,
          destination: input.destination,
          addedBy: input.addedBy,
          ...(input.check ? { check: true as const } : {}),
        });
    });
  }

  private async addIn(
    tx: Tx,
    input: {
      target: SecretDestinationTarget;
      destination: string;
      addedBy: string;
      record: SecretDestinationChangeRecorder;
      check?: true;
    },
  ): Promise<boolean> {
    await this.prepare(tx, input.target, input.addedBy);
    const existing = await scoped(tx, input.target).select('destination').forUpdate().execute();
    if (existing.some((row) => row.destination === input.destination)) return false;
    if (existing.length >= SECRET_DESTINATION_LIMIT) throw new SecretDestinationLimitError();
    if (input.check) return true;
    const { target } = input;
    await tx
      .insertInto('secret_destinations')
      .values({
        project_id: target.projectId,
        secret_id: target.kind === 'builtin' ? target.secretId : null,
        binding_id: target.kind === 'doppler' ? target.bindingId : null,
        secret_name: target.kind === 'doppler' ? target.secretName : null,
        destination: input.destination,
        created_by: input.addedBy,
      })
      .execute();
    await input.record(tx, { action: 'destination_added', destination: input.destination });
    return true;
  }

  /** Removes a destination; returns `false`, recording nothing, when it was not there. */
  async remove(input: {
    target: SecretDestinationTarget;
    destination: string;
    removedBy: string;
    record: SecretDestinationChangeRecorder;
  }): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      await this.prepare(tx, input.target, input.removedBy);
      const removed = await tx
        .deleteFrom('secret_destinations')
        .where('id', 'in', scoped(tx, input.target).select('id'))
        .where('destination', '=', input.destination)
        .returning('id')
        .execute();
      if (removed.length === 0) return false;
      await input.record(tx, { action: 'destination_removed', destination: input.destination });
      return true;
    });
  }

  /** Locks the project, checks Manage and that the secret belongs to the project. */
  private async prepare(tx: Tx, target: SecretDestinationTarget, actor: string): Promise<void> {
    if (!(await lockProject(tx, target.projectId))) throw new SafeSecretProjectGoneError();
    await requireManage(tx, target.projectId, actor);
    const owned =
      target.kind === 'builtin'
        ? await tx
            .selectFrom('safe_secrets')
            .select('id')
            .where('id', '=', target.secretId)
            .where('project_id', '=', target.projectId)
            .forShare()
            .executeTakeFirst()
        : await tx
            .selectFrom('project_doppler_bindings')
            .select('id')
            .where('id', '=', target.bindingId)
            .where('project_id', '=', target.projectId)
            .forShare()
            .executeTakeFirst();
    if (owned === undefined) throw new SecretDestinationTargetGoneError();
  }
}

/** The key {@link SecretDestinationStore.ofDoppler} files a Doppler secret under. */
export function dopplerDestinationKey(bindingId: string, secretName: string): string {
  return `${bindingId}/${secretName}`;
}

function scoped(tx: Tx, target: SecretDestinationTarget) {
  const base = tx.selectFrom('secret_destinations').where('project_id', '=', target.projectId);
  return target.kind === 'builtin'
    ? base.where('secret_id', '=', target.secretId)
    : base.where('binding_id', '=', target.bindingId).where('secret_name', '=', target.secretName);
}
