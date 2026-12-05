import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { readManagedDeployment } from './managed-deployment.js';
import { UNKNOWN_POSTGRES_STATE, type ControlPlanePostgresState } from './postgres-image.js';
import {
  readPostgresUpgrade,
  UNSETTLED_PHASES,
  writePostgresUpgrade,
  type PostgresUpgradeRecord,
} from './postgres-major-upgrade.js';
import { clearUpdateAttempt } from './update-attempt.js';
import {
  archiveUpdateJournal,
  beginUpdate,
  readHighestGeneration,
  readUpdateJournal,
  withUpdateJournalLease,
  type UpdateJournal,
} from './update-journal.js';
import {
  isTerminalOperationState,
  projectUpdateOperation,
  type UpdateOperation,
} from './update-operation.js';

/**
 * The Updater's PostgreSQL routes: the status read and the request for a guided major
 * upgrade (ADR 0008 D14).
 *
 * An upgrade is accepted as an update operation to the Server digest already installed,
 * which the cutover recognises by the upgrade record written beside the journal. It
 * shares the journal's single slot and lease with Server updates, repair and restore,
 * so none of them can run while it does.
 */
export interface UpdaterPostgresOptions {
  readonly managedRoot: string;
  readonly journalRoot?: string;
  readonly postgres?: () => Promise<ControlPlanePostgresState>;
  /** The image the installed release offers for `from → to`, or why it offers none. */
  readonly postgresUpgradeImage?: (
    serverImage: string,
    from: number,
    to: number,
  ) => Promise<{ readonly image: string } | { readonly refused: string }>;
  readonly onOperationAccepted?: (journal: UpdateJournal) => unknown;
  /** Milliseconds since the epoch, as the status server's own clock. */
  readonly now?: () => number;
}

const IDEMPOTENCY_KEY = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;

class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`updater rejected the request: ${code}`);
  }
}

export function parsePostgresUpgradeRequest(
  body: string | null,
): { readonly idempotencyKey: string; readonly toMajor: number } | null {
  let value: unknown;
  try {
    value = body === null ? null : JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'idempotencyKey,toMajor') return null;
  const { idempotencyKey, toMajor } = record;
  if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(idempotencyKey)) return null;
  if (typeof toMajor !== 'number' || !Number.isInteger(toMajor) || toMajor < 10 || toMajor > 999)
    return null;
  return { idempotencyKey, toMajor };
}

export async function acceptPostgresUpgrade(
  options: UpdaterPostgresOptions,
  body: { readonly idempotencyKey: string; readonly toMajor: number },
): Promise<{ operation: UpdateOperation; accepted: UpdateJournal | null }> {
  const root = options.managedRoot;
  // The cutover and preparation read the record and the journal from the managed root;
  // a journal kept elsewhere would turn the upgrade into a plain redeploy.
  if (
    options.onOperationAccepted === undefined ||
    options.postgresUpgradeImage === undefined ||
    (options.journalRoot !== undefined && options.journalRoot !== options.managedRoot)
  )
    throw new RequestError(503, 'unavailable');
  const state = await readManagedDeployment(options.managedRoot);
  if (!state.managed) throw new RequestError(503, 'unmanaged');

  const existing = await readUpdateJournal(root);
  if (
    existing !== null &&
    existing.idempotencyKey === body.idempotencyKey &&
    existing.deploymentId === state.marker.deploymentId
  ) {
    const record = await readPostgresUpgrade(root);
    if (record?.updateId === existing.updateId && record.toMajor === body.toMajor) {
      const operation = projectUpdateOperation(existing);
      return { operation, accepted: isTerminalOperationState(operation.state) ? null : existing };
    }
  }

  // The offer is the installed release's, judged against the major that is RUNNING.
  const postgres = await (options.postgres?.() ?? Promise.resolve(UNKNOWN_POSTGRES_STATE));
  const from = postgres.runningMajor;
  if (from === null || postgres.upgradeTo !== body.toMajor)
    throw new RequestError(409, 'not-offered');
  // The copy runs in the target's Alpine image as its `postgres` user, which owns only a
  // cluster an Alpine image created; a Debian-created one would fail inside the window.
  if (postgres.running === null || !/^[^@]*postgres:[^@]*alpine/.test(postgres.running))
    throw new RequestError(409, 'not-offered');
  const offered = await options.postgresUpgradeImage(state.spec.image, from, body.toMajor);
  if (!('image' in offered)) throw new RequestError(409, 'not-offered');

  const begin = async (): Promise<UpdateJournal> => {
    const sealed = await readManagedDeployment(options.managedRoot);
    if (!sealed.managed) throw new RequestError(503, 'unmanaged');
    // The offer was read from this release's catalog; a Server update since then is
    // another release, whose catalog has not been asked.
    if (sealed.spec.image !== state.spec.image) throw new RequestError(409, 'not-offered');
    const current = await readUpdateJournal(root);
    // A concurrent request with the same key, accepted while this one waited for the lease.
    if (current !== null && current.idempotencyKey === body.idempotencyKey) {
      const bound = await readPostgresUpgrade(root);
      if (bound?.updateId === current.updateId && bound.toMajor === body.toMajor) return current;
      // The key names a different request; a key maps to one request only.
      throw new RequestError(409, 'operation-in-progress');
    }
    // Asked again under the lease: an upgrade that finished while this request waited
    // has changed the running major the offer was judged against.
    const again = await (options.postgres?.() ?? Promise.resolve(UNKNOWN_POSTGRES_STATE));
    if (again.runningMajor !== from || again.upgradeTo !== body.toMajor)
      throw new RequestError(409, 'not-offered');
    if (current !== null && !isTerminalOperationState(projectUpdateOperation(current).state))
      throw new RequestError(409, 'operation-in-progress');
    const previous = await readPostgresUpgrade(root);
    if (previous !== undefined && UNSETTLED_PHASES.has(previous.phase))
      throw new RequestError(409, 'operation-in-progress');
    if (current !== null) await archiveUpdateJournal(root);
    await clearUpdateAttempt(root).catch(() => undefined);
    // The record comes first: a crash before the journal leaves a record no operation
    // owns, which nothing acts on; the reverse would run a plain redeploy instead.
    const updateId = randomUUID();
    await writePostgresUpgrade(root, {
      format: 1,
      updateId,
      fromMajor: from,
      toMajor: body.toMajor,
      fromImage: null,
      toImage: offered.image,
      phase: 'requested',
      updatedAt: new Date((options.now ?? Date.now)()).toISOString(),
      failure: null,
    });
    return beginUpdate({
      root,
      deploymentId: state.marker.deploymentId,
      idempotencyKey: body.idempotencyKey,
      currentGeneration: await readHighestGeneration(root),
      // The same Server on both sides: only the database moves.
      previousDigest: sealed.spec.image,
      targetDigest: sealed.spec.image,
      randomId: () => updateId,
    });
  };

  let journal: UpdateJournal;
  try {
    journal = await withUpdateJournalLease(root, begin);
  } catch (error) {
    if (error instanceof RequestError) throw error;
    if ((error as Error).message.includes('owns the update journal'))
      throw new RequestError(409, 'operation-in-progress');
    throw error;
  }
  return { operation: projectUpdateOperation(journal), accepted: journal };
}

/** What a device may learn about the latest major upgrade: no image references. */
export interface PostgresUpgradeView {
  readonly updateId: string;
  readonly fromMajor: number;
  readonly toMajor: number;
  readonly phase: PostgresUpgradeRecord['phase'];
  readonly failure: string | null;
  readonly updatedAt: string;
}

function viewOf(record: PostgresUpgradeRecord): PostgresUpgradeView {
  const { updateId, fromMajor, toMajor, phase, updatedAt } = record;
  // The reason quotes Docker and PostgreSQL errors, which may name the pinned images.
  const failure = record.failure?.replace(/@sha256:[a-f0-9]{64}/g, '') ?? null;
  return { updateId, fromMajor, toMajor, phase, failure, updatedAt };
}

/** `GET /v1/postgres`, `GET /v1/postgres/upgrade` and `POST /v1/postgres/upgrade`. */
export async function servePostgresRequest(
  method: string | undefined,
  path: string,
  /** Read only for the POST route, so the advisory status read cannot fail on it. */
  body: () => Promise<string | null>,
  res: ServerResponse,
  options: UpdaterPostgresOptions,
): Promise<void> {
  if (path === '/v1/postgres') {
    // A separate route, like `/v1/agent-seed`: `/v1/deployment` is parsed with exact
    // key counts, and widening it would make an outgoing generation reject it. This one
    // is advisory, and its reader takes both field sets (postgres-state.ts).
    const unknown = UNKNOWN_POSTGRES_STATE;
    const state = await (options.postgres?.() ?? Promise.resolve(unknown)).catch(() => unknown);
    res.writeHead(200).end(JSON.stringify(state));
    return;
  }
  if (method === 'GET' && path === '/v1/postgres/upgrade') {
    // The record outlives its operation, so a device that reconnects after the window
    // can still tell a kept upgrade from one that was put back, and why.
    try {
      const record = await readPostgresUpgrade(options.managedRoot);
      res.writeHead(200).end(JSON.stringify({ upgrade: record ? viewOf(record) : null }));
    } catch {
      // A damaged record is not "no upgrade"; the operations guide covers settling it.
      res.writeHead(503).end(JSON.stringify({ error: 'unavailable' }));
    }
    return;
  }
  if (method !== 'POST' || path !== '/v1/postgres/upgrade') {
    res.writeHead(404).end(JSON.stringify({ error: 'not found' }));
    return;
  }
  const request = parsePostgresUpgradeRequest(await body());
  if (request === null) {
    res.writeHead(400).end(JSON.stringify({ error: 'invalid-request' }));
    return;
  }
  try {
    const { operation, accepted } = await acceptPostgresUpgrade(options, request);
    res.writeHead(202).end(JSON.stringify({ operation }));
    // As for `POST /v1/update`: durable first, answered, then started on a contained chain.
    if (accepted !== null)
      void Promise.resolve()
        .then(() => options.onOperationAccepted?.(accepted))
        .catch(() => undefined);
  } catch (error) {
    const known = error instanceof RequestError;
    // A damaged upgrade record or a lease failure surfaces here; say which.
    if (!known)
      console.error(
        `[updater] PostgreSQL upgrade request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    res
      .writeHead(known ? error.status : 503)
      .end(JSON.stringify({ error: known ? error.code : 'unavailable' }));
  }
}
