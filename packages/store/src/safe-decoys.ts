import type { Kysely } from 'kysely';

import type { Database } from './schema.js';

type Tx = Kysely<Database>;

/** The project's trap was turned off, or it has one, while another was being set up. */
export class SafeDecoyNotDueError extends Error {
  constructor() {
    super('The project has a trap secret already, or it was turned off.');
    this.name = 'SafeDecoyNotDueError';
  }
}

export interface SafeDecoyRow {
  projectId: string;
  /** The project's current trap secret; null while it has none. */
  secretId: string | null;
  /** Set once someone turned the trap off; Verity then sets up none. */
  turnedOff: { by: string; at: string } | null;
}

/**
 * The trap secret Verity sets up in each project (ADR 0038). The secret itself is an
 * ordinary built-in secret; this only says which one it is, and remembers when someone
 * turned the trap off so it is not set up again.
 */
export class SafeDecoyStore {
  constructor(private readonly db: Kysely<Database>) {}

  async get(projectId: string): Promise<SafeDecoyRow | undefined> {
    const row = await this.db
      .selectFrom('safe_decoys')
      .selectAll()
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    if (row === undefined) return undefined;
    return {
      projectId: row.project_id,
      secretId: row.secret_id,
      turnedOff:
        row.turned_off_by === null || row.turned_off_at === null
          ? null
          : { by: row.turned_off_by, at: new Date(row.turned_off_at).toISOString() },
    };
  }

  /**
   * Projects that keep secrets of their own but have no trap and did not turn it off:
   * those Verity sets one up in.
   */
  async projectsWithoutDecoy(): Promise<string[]> {
    const rows = await this.db
      .selectFrom('safe_secrets')
      .leftJoin('safe_decoys', 'safe_decoys.project_id', 'safe_secrets.project_id')
      .select('safe_secrets.project_id')
      .distinct()
      .where((eb) =>
        eb.or([
          eb('safe_decoys.project_id', 'is', null),
          eb.and([
            eb('safe_decoys.secret_id', 'is', null),
            eb('safe_decoys.turned_off_at', 'is', null),
          ]),
        ]),
      )
      .execute();
    return rows.map(({ project_id }) => project_id);
  }

  /**
   * Records a new trap; inside the transaction that stores its secret. Throws when the
   * trap was turned off or another one was set up meanwhile, which rolls the secret back:
   * kept, it would be a canary nobody sees as a trap.
   */
  async recordCreated(tx: Tx, projectId: string, secretId: string): Promise<void> {
    const recorded = await tx
      .insertInto('safe_decoys')
      .values({ project_id: projectId, secret_id: secretId })
      .onConflict((conflict) =>
        conflict
          .column('project_id')
          .doUpdateSet({ secret_id: secretId })
          .where('safe_decoys.turned_off_at', 'is', null)
          .where('safe_decoys.secret_id', 'is', null),
      )
      .returning('project_id')
      .executeTakeFirst();
    if (recorded === undefined) throw new SafeDecoyNotDueError();
  }

  /** Turns the trap off: Verity sets up none until it is turned on again. */
  async turnOff(tx: Tx, projectId: string, personId: string): Promise<void> {
    const at = new Date().toISOString();
    await tx
      .insertInto('safe_decoys')
      .values({
        project_id: projectId,
        secret_id: null,
        turned_off_by: personId,
        turned_off_at: at,
      })
      .onConflict((conflict) =>
        conflict
          .column('project_id')
          .doUpdateSet({ secret_id: null, turned_off_by: personId, turned_off_at: at }),
      )
      .execute();
  }

  /** Lets Verity set up a trap again; true when it was off. */
  async turnOn(projectId: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom('safe_decoys')
      .where('project_id', '=', projectId)
      .where('turned_off_at', 'is not', null)
      .executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
