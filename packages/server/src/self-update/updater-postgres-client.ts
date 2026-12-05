import { UNKNOWN_POSTGRES_STATE, type ControlPlanePostgresState } from './postgres-image.js';
import { POSTGRES_UPGRADE_PHASES } from './postgres-major-upgrade.js';
import { parseControlPlanePostgresState } from './postgres-state.js';
import type { PostgresUpgradeView } from './updater-postgres.js';
import { parseUpdateOperation, type UpdateOperation } from './update-operation.js';
import { call, errorCode, UpdaterRequestError, type UpdaterCallOptions } from './updater-status.js';

/**
 * The Server's client for the Updater's PostgreSQL routes (ADR 0008 D14). Its own module
 * so the status server's file does not have to carry every caller of its socket.
 */

/** Accepting reads the live server and the release catalog, like `POST /v1/update`. */
const UPGRADE_REQUEST_TIMEOUT_MS = 15_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * What the Updater knows about the control-plane PostgreSQL image.
 *
 * Never throws, and that has to include the transport: this is reporting, a
 * Server that cannot learn one advisory fact still has to serve, and a socket
 * that is not there, a request that times out, and a body that is not JSON are
 * all the same answer — the Updater cannot tell us. An Updater too old to know
 * the route answers 404 and lands in the same all-null shape, which is honest
 * and is different from telling us the digests match.
 */
export async function readUpdaterPostgres(
  options: UpdaterCallOptions,
): Promise<ControlPlanePostgresState> {
  const { status, value } = await call(options, {
    method: 'GET',
    path: '/v1/postgres',
  }).catch(() => ({ status: 0, value: undefined }));
  return status === 200 ? parseControlPlanePostgresState(value) : UNKNOWN_POSTGRES_STATE;
}

export function parsePostgresUpgradeView(value: unknown): PostgresUpgradeView | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'failure,fromMajor,phase,toMajor,updateId,updatedAt')
    return null;
  const { updateId, fromMajor, toMajor, phase, failure, updatedAt } = record;
  const major = (field: unknown): field is number =>
    typeof field === 'number' && Number.isInteger(field) && field >= 10 && field <= 999;
  if (
    typeof updateId !== 'string' ||
    !UUID.test(updateId) ||
    !major(fromMajor) ||
    !major(toMajor) ||
    toMajor !== fromMajor + 1 ||
    typeof phase !== 'string' ||
    !POSTGRES_UPGRADE_PHASES.has(phase) ||
    (failure !== null && (typeof failure !== 'string' || failure.length > 2048)) ||
    // No stricter than `parsePostgresUpgradeRecord`, which holds every record to a UUID,
    // adjacent majors and a 2048-character reason: a record the Updater acts on must
    // never turn into a Server that cannot report the database at all.
    typeof updatedAt !== 'string'
  )
    return null;
  return {
    updateId,
    fromMajor,
    toMajor,
    phase: phase as PostgresUpgradeView['phase'],
    failure,
    updatedAt,
  };
}

/**
 * The latest major upgrade, `null` when none was ever requested, and `undefined` when
 * this Updater predates the route. A damaged record is an error, not "none".
 */
export async function readUpdaterPostgresUpgrade(
  options: UpdaterCallOptions,
): Promise<PostgresUpgradeView | null | undefined> {
  const { status, value } = await call(options, { method: 'GET', path: '/v1/postgres/upgrade' });
  if (status === 404) return undefined;
  if (status !== 200) throw new UpdaterRequestError(status, errorCode(value));
  const envelope = value as Record<string, unknown> | null;
  if (
    typeof envelope !== 'object' ||
    envelope === null ||
    Object.keys(envelope).length !== 1 ||
    !Object.hasOwn(envelope, 'upgrade')
  )
    throw new Error('updater upgrade response is invalid');
  if (envelope.upgrade === null) return null;
  const view = parsePostgresUpgradeView(envelope.upgrade);
  if (view === null) throw new Error('updater upgrade response is invalid');
  return view;
}

/** Ask the Updater for the guided major upgrade to `toMajor`. */
export async function requestUpdaterPostgresUpgrade(
  options: UpdaterCallOptions & { readonly idempotencyKey: string; readonly toMajor: number },
): Promise<UpdateOperation> {
  const { status, value } = await call(
    { timeoutMs: UPGRADE_REQUEST_TIMEOUT_MS, ...options },
    {
      method: 'POST',
      path: '/v1/postgres/upgrade',
      body: { idempotencyKey: options.idempotencyKey, toMajor: options.toMajor },
    },
  );
  if (status !== 202) throw new UpdaterRequestError(status, errorCode(value));
  const envelope = value as Record<string, unknown> | null;
  const operation =
    typeof envelope === 'object' && envelope !== null && Object.keys(envelope).length === 1
      ? parseUpdateOperation(envelope.operation)
      : null;
  if (operation === null) throw new Error('updater operation response is invalid');
  return operation;
}
