import {
  postgresUpgradeFor,
  releasePostgresMajorUpgrade,
  revertPostgresMajorUpgrade,
  runPostgresMajorUpgrade,
  type PostgresMajorUpgradeOptions,
  type PostgresUpgradeDocker,
} from './postgres-major-upgrade.js';

/**
 * Where a guided PostgreSQL major upgrade meets the Server cutover.
 *
 * - `handoff`  replaces the digest reconcile in the key handoff, where no Server holds
 *              a connection, and stages, verifies and switches the database.
 * - `activate` keeps the new major as the Server is activated against it; from then on
 *              the Server may write, so going back would lose data.
 * - `rollback` puts the old major back before the retained Server is proven, unless
 *              `activate` already kept the new one. The Server image is the same on
 *              both sides, so the retained Server serves either major.
 *
 * Each answers `false` when the operation is not an upgrade, so the cutover keeps its
 * ordinary behaviour.
 */
export interface PostgresUpgradeHooks {
  /** The database URL is read only when the operation is an upgrade. */
  handoff(databaseUrl: () => Promise<string>, generation: number): Promise<boolean>;
  activate(databaseUrl: () => Promise<string>, generation: number): Promise<boolean>;
  rollback(databaseUrl: () => Promise<string>, generation: number): Promise<boolean>;
}

export interface PostgresUpgradeHooksOptions extends Omit<
  PostgresMajorUpgradeOptions,
  'record' | 'serverImage' | 'databaseUrl' | 'generation' | 'root' | 'docker'
> {
  readonly docker: PostgresUpgradeDocker;
  readonly managedRoot: string;
  readonly journal: {
    readonly updateId: string;
    readonly previousDigest: string;
    readonly targetDigest: string;
  };
  /** Test seams. */
  readonly run?: typeof runPostgresMajorUpgrade;
  readonly release?: typeof releasePostgresMajorUpgrade;
  readonly revert?: typeof revertPostgresMajorUpgrade;
}

export function createPostgresUpgradeHooks(
  options: PostgresUpgradeHooksOptions,
): PostgresUpgradeHooks {
  const { journal, managedRoot, run, release, revert, ...rest } = options;
  const upgradeOptions = async (
    databaseUrl: () => Promise<string>,
    generation: number,
  ): Promise<PostgresMajorUpgradeOptions | undefined> => {
    // An upgrade only ever rides on a cutover to the Server it already runs: that is
    // what lets the rollback keep a released upgrade. (Preparation already refused any
    // operation while an upgrade is unsettled or its record cannot be read.)
    if (journal.previousDigest !== journal.targetDigest) return undefined;
    const record = await postgresUpgradeFor(managedRoot, journal.updateId);
    if (record === undefined) return undefined;
    return {
      ...rest,
      root: managedRoot,
      record,
      serverImage: journal.targetDigest,
      databaseUrl: await databaseUrl(),
      generation,
    };
  };
  return {
    handoff: async (databaseUrl, generation) => {
      const upgrade = await upgradeOptions(databaseUrl, generation);
      if (upgrade === undefined) return false;
      await (run ?? runPostgresMajorUpgrade)(upgrade);
      return true;
    },
    activate: async (databaseUrl, generation) => {
      const upgrade = await upgradeOptions(databaseUrl, generation);
      if (upgrade === undefined) return false;
      await (release ?? releasePostgresMajorUpgrade)(upgrade);
      return true;
    },
    rollback: async (databaseUrl, generation) => {
      let upgrade: PostgresMajorUpgradeOptions | undefined;
      try {
        upgrade = await upgradeOptions(databaseUrl, generation);
      } catch (error) {
        // An unreadable record must not hold the Server down: the image is the same on
        // both sides, so it serves whichever major is running. The volume is left alone.
        options.log?.(
          `the PostgreSQL upgrade record cannot be read; the database is left as it is: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return true;
      }
      if (upgrade === undefined) return false;
      await (revert ?? revertPostgresMajorUpgrade)(upgrade);
      return true;
    },
  };
}
