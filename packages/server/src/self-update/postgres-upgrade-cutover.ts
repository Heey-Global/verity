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
  handoff(databaseUrl: string, generation: number): Promise<boolean>;
  activate(databaseUrl: string, generation: number): Promise<boolean>;
  rollback(databaseUrl: string, generation: number): Promise<boolean>;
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
  const log = options.log ?? (() => undefined);
  const upgradeOptions = async (
    databaseUrl: string,
    generation: number,
  ): Promise<PostgresMajorUpgradeOptions | undefined> => {
    const record = await postgresUpgradeFor(managedRoot, journal.updateId);
    if (record === undefined) return undefined;
    // An upgrade only ever rides on a cutover to the Server it already runs: that is
    // what lets the rollback keep a released upgrade. Anything else is not acted on.
    if (journal.previousDigest !== journal.targetDigest) {
      log('a PostgreSQL upgrade record is bound to an update that changes the Server; ignored');
      return undefined;
    }
    return {
      ...rest,
      root: managedRoot,
      record,
      serverImage: journal.targetDigest,
      databaseUrl,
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
      const upgrade = await upgradeOptions(databaseUrl, generation);
      if (upgrade === undefined) return false;
      await (revert ?? revertPostgresMajorUpgrade)(upgrade);
      return true;
    },
  };
}
