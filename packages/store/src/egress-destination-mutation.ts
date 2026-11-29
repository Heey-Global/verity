/** A trusted Server installs this barrier before accepting destination changes.
 * The barrier must fence direct corridors before action, then synchronize the
 * committed authoritative snapshot before returning. It must never swallow errors.
 */
export type EgressDestinationMutation = <T>(
  action: () => Promise<T>,
  /** Evaluate inside the serialized destination transaction, before fencing. */
  changesDestinations?: () => Promise<boolean>,
) => Promise<T>;
export const unguardedEgressDestinationMutation: EgressDestinationMutation = (action) => action();

import { AsyncLocalStorage } from 'node:async_hooks';
import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

const destinationTransactions = new AsyncLocalStorage<
  ReadonlyMap<Kysely<Database>, Kysely<Database>>
>();
export function egressDestinationDb(root: Kysely<Database>): Kysely<Database> {
  return destinationTransactions.getStore()?.get(root) ?? root;
}

/** The transaction owns source changes and the fencing ACK together. A crashed
 * Server cannot release its advisory lock before its source writes roll back.
 */
function withEgressDestinationTransaction<T>(
  root: Kysely<Database>,
  action: () => Promise<T>,
): Promise<T> {
  if (destinationTransactions.getStore()?.has(root)) return action();
  return root.transaction().execute(async (transaction) => {
    await sql`set local lock_timeout = '5s'`.execute(transaction);
    await sql`select pg_advisory_xact_lock(1447383636, 1162302025)`.execute(transaction);
    const context = new Map(destinationTransactions.getStore());
    context.set(root, transaction);
    return destinationTransactions.run(context, action);
  });
}

export class EgressDestinationStore {
  private mutation = unguardedEgressDestinationMutation;

  constructor(
    private readonly getRootDb: () => Kysely<Database>,
    private readonly getDb: () => Kysely<Database>,
    private readonly readSettings: () => Promise<
      { opencode_base_url: string | null; transcribe_base_url: string | null } | undefined
    >,
  ) {}

  setMutation(barrier: EgressDestinationMutation): void {
    this.mutation = barrier;
  }

  readonly mutate: EgressDestinationMutation = (...args) => this.mutation(...args);

  transaction<T>(action: () => Promise<T>): Promise<T> {
    return withEgressDestinationTransaction(this.getRootDb(), action);
  }

  /** Plain endpoint metadata only; usable while credentials are sealed. */
  async readEgressDestinationUrls(): Promise<string[]> {
    const db = this.getDb();
    const [settings, mcp, forge, matrix, accounts] = await Promise.all([
      this.readSettings(),
      db
        .selectFrom('http_mcp_connections')
        .select(['url', 'oauth_authorization_endpoint', 'oauth_token_endpoint'])
        .execute(),
      db.selectFrom('forge_connections').select('base_url').execute(),
      db.selectFrom('matrix_connector_config').select('endpoint').execute(),
      db.selectFrom('integration_accounts').select('endpoint').execute(),
    ]);
    return [
      settings?.opencode_base_url,
      settings?.transcribe_base_url,
      ...mcp.flatMap((row) => [
        row.url,
        row.oauth_authorization_endpoint,
        row.oauth_token_endpoint,
      ]),
      ...forge.map((row) => row.base_url),
      ...matrix.map((row) => row.endpoint),
      ...accounts.map((row) => row.endpoint),
    ].filter((url): url is string => typeof url === 'string' && url.trim().length > 0);
  }
}
