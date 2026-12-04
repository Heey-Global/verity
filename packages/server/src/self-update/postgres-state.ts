import { UNKNOWN_POSTGRES_STATE, type ControlPlanePostgresState } from './postgres-image.js';

/** The exact field set; an Updater that answers anything else is not understood. */
const POSTGRES_STATE_KEYS = Object.keys(UNKNOWN_POSTGRES_STATE).sort().join(',');
/** What an Updater from before the support catalog answers. */
const LEGACY_POSTGRES_STATE_KEYS = 'blocked,bundled,running,upToDate';

/**
 * The Server's reading of the Updater's `/v1/postgres` answer (ADR 0008 D14).
 *
 * Every field is checked, and the answer is taken whole or not at all: the state is
 * shown to an operator deciding whether to touch a database, and a payload that
 * contradicts itself is worse than none. An Updater from before the support catalog
 * answers the four-field shape; Server and Updater run different versions for the
 * length of every self-update, so that shape is read too, with the newer fields
 * unknown.
 */
export function parseControlPlanePostgresState(value: unknown): ControlPlanePostgresState {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return UNKNOWN_POSTGRES_STATE;
  const keys = Object.keys(value).sort().join(',');
  if (keys !== POSTGRES_STATE_KEYS && keys !== LEGACY_POSTGRES_STATE_KEYS)
    return UNKNOWN_POSTGRES_STATE;
  const record: Record<string, unknown> = {
    ...UNKNOWN_POSTGRES_STATE,
    ...(value as Record<string, unknown>),
  };
  const image = (field: unknown): string | null | undefined =>
    field === null
      ? null
      : typeof field === 'string' && /@sha256:[0-9a-f]{64}$/u.test(field)
        ? field
        : undefined;
  const major = (field: unknown): number | null | undefined =>
    field === null
      ? null
      : typeof field === 'number' && Number.isInteger(field) && field >= 10 && field <= 999
        ? field
        : undefined;
  const version = (field: unknown): string | null | undefined =>
    field === null
      ? null
      : typeof field === 'string' && /^[1-9][0-9]{0,2}\.[0-9]{1,3}$/u.test(field)
        ? field
        : undefined;
  const running = image(record.running);
  const bundled = image(record.bundled);
  const upToDate = record.upToDate;
  const blocked = record.blocked;
  const runningMajor = major(record.runningMajor);
  const newInstallMajor = major(record.newInstallMajor);
  const upgradeTo = major(record.upgradeTo);
  const runningVersion = version(record.runningVersion);
  const bundledVersion = version(record.bundledVersion);
  const support = record.support;
  if (
    running === undefined ||
    bundled === undefined ||
    runningMajor === undefined ||
    newInstallMajor === undefined ||
    upgradeTo === undefined ||
    runningVersion === undefined ||
    bundledVersion === undefined ||
    (support !== null &&
      support !== 'supported' &&
      support !== 'ending' &&
      support !== 'unsupported') ||
    (upToDate !== null && typeof upToDate !== 'boolean') ||
    (blocked !== null && blocked !== 'major-version-change') ||
    (upToDate === true && (running === null || bundled === null || running !== bundled)) ||
    (upToDate === true && blocked !== null) ||
    (upgradeTo !== null && (runningMajor === null || upgradeTo !== runningMajor + 1))
  )
    return UNKNOWN_POSTGRES_STATE;
  return {
    running,
    bundled,
    upToDate,
    blocked,
    runningMajor,
    runningVersion,
    bundledVersion,
    support,
    newInstallMajor,
    upgradeTo,
  };
}
