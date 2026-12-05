import { randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { ContainerSpec, DockerClient } from '../docker.js';
import { MANAGED_DEPLOYMENT_LABEL, MANAGED_ROLE_LABEL } from './managed-server-owner.js';
import {
  createPostgresProbe,
  findControlPlanePostgres,
  majorOfServerVersionNum,
  parseControlPlaneDatabaseUrl,
  type ControlPlaneDatabaseAddress,
  type PostgresProbe,
} from './postgres-image.js';
import { maintainedImage, readPostgresTargets, upgradeFrom } from './postgres-support.js';

/**
 * A guided PostgreSQL major upgrade of the control-plane database (ADR 0008 D14).
 *
 * It runs inside the quiesce window of an ordinary Server cutover to the SAME Server
 * digest, where no process holds a database connection, so it inherits that window's
 * maintenance mode, journal, resume and rollback instead of building its own. Only the
 * database moves; the Server image on both sides of the cutover is the same one, which
 * is what makes keeping the new major after the Server has written to it always safe.
 *
 * The new cluster is built beside the old one in the SAME data volume. PostgreSQL 18 and
 * later keep `PGDATA` at `/var/lib/postgresql/<major>/docker`, so:
 *
 * 1. `stage`   — a staging server of the target major initialises
 *                `.verity-upgrade-<to>/docker`, receives `pg_dumpall --globals-only`
 *                and `pg_dump --create` of the old cluster, and must then match the old
 *                cluster's fingerprint (tables with row counts and content, columns,
 *                constraints, indexes, sequences, roles, settings, extensions, functions).
 * 2. `switch`  — the staging directory becomes `<to>/` and the database container is
 *                recreated on the target image with that image's `PGDATA`.
 * 3. `release` — once the Server is activated against the new major, the old directory
 *                moves to `.verity-previous-<from>-<id>`, where it stays until an
 *                operator disposes of it.
 *
 * The old cluster is never written. Until `release`, `revert` puts the old image back
 * onto its untouched directory and moves the new one aside, which loses nothing because
 * no Server has written to the new cluster yet. After `release` the upgrade is kept: the
 * Server serving on it is the same release that served on the old major.
 *
 * Dot-directories are invisible to the major detection of `deploy/bin/verity-postgres-image`
 * (`/var/lib/postgresql/*\/docker`), so after `release` a host whose container was removed
 * reads as one major. Between `switch` and `release` both are visible, and such a host is
 * refused rather than guessed at until the operation resumes.
 */

export const POSTGRES_UPGRADE_FILE = 'postgres-upgrade.json';
const UPGRADE_ROLE = 'postgres-upgrade';
const DATA_ROOT = '/var/lib/postgresql';
const MAX_RECORD_BYTES = 16 * 1024;

type PostgresUpgradePhase =
  | 'requested'
  | 'staging'
  | 'staged'
  | 'switching'
  | 'switched'
  | 'releasing'
  | 'released'
  | 'reverting'
  | 'reverted';

export const POSTGRES_UPGRADE_PHASES: ReadonlySet<string> = new Set<PostgresUpgradePhase>([
  'requested',
  'staging',
  'staged',
  'switching',
  'switched',
  'releasing',
  'released',
  'reverting',
  'reverted',
]);

export interface PostgresUpgradeRecord {
  readonly format: 1;
  /** The update operation (journal `updateId`) this upgrade belongs to. */
  readonly updateId: string;
  readonly fromMajor: number;
  readonly toMajor: number;
  /** The image the old cluster ran on, recorded before anything was changed. */
  readonly fromImage: string | null;
  /** The maintained image of `toMajor`, from the installed release's catalog. */
  readonly toImage: string;
  readonly phase: PostgresUpgradePhase;
  readonly updatedAt: string;
  /** Why a staged or switched upgrade was put back. */
  readonly failure: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IMAGE = /^postgres:[A-Za-z0-9_][A-Za-z0-9._-]{0,127}@sha256:[a-f0-9]{64}$/;
/**
 * Whatever reference Docker reports for the running container: a pin, a tag, a mirror's
 * name or an image ID. It is only ever handed back to Docker to put that image back.
 */
const RUNNING_IMAGE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,511}$/;
const isMajor = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 10 && value <= 999;

function parsePostgresUpgradeRecord(value: unknown): PostgresUpgradeRecord | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(',');
  if (keys !== 'failure,format,fromImage,fromMajor,phase,toImage,toMajor,updateId,updatedAt')
    return undefined;
  if (
    record.format !== 1 ||
    typeof record.updateId !== 'string' ||
    !UUID.test(record.updateId) ||
    !isMajor(record.fromMajor) ||
    !isMajor(record.toMajor) ||
    record.toMajor !== record.fromMajor + 1 ||
    !(
      record.fromImage === null ||
      (typeof record.fromImage === 'string' && RUNNING_IMAGE.test(record.fromImage))
    ) ||
    typeof record.toImage !== 'string' ||
    !IMAGE.test(record.toImage) ||
    typeof record.phase !== 'string' ||
    !POSTGRES_UPGRADE_PHASES.has(record.phase) ||
    typeof record.updatedAt !== 'string' ||
    !(
      record.failure === null ||
      (typeof record.failure === 'string' && record.failure.length <= 2048)
    )
  )
    return undefined;
  return record as unknown as PostgresUpgradeRecord;
}

/** The upgrade record, or `undefined` when there is none. A damaged file throws. */
export async function readPostgresUpgrade(
  root: string,
): Promise<PostgresUpgradeRecord | undefined> {
  let text: string;
  try {
    text = await readFile(join(root, POSTGRES_UPGRADE_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = text.length > MAX_RECORD_BYTES ? undefined : JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const record = parsePostgresUpgradeRecord(parsed);
  // An unreadable record must stop the operation that owns it, never read as "no
  // upgrade": the cutover would then activate a Server on whatever the volume holds.
  if (record === undefined) throw new Error(`${POSTGRES_UPGRADE_FILE} is damaged`);
  return record;
}

/** Atomic and durable: a crash leaves either the previous record or the new one. */
export async function writePostgresUpgrade(
  root: string,
  record: PostgresUpgradeRecord,
): Promise<void> {
  if (parsePostgresUpgradeRecord(record) === undefined)
    throw new Error('refusing to write an invalid PostgreSQL upgrade record');
  const temporary = join(root, `.${POSTGRES_UPGRADE_FILE}-${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(`${JSON.stringify(record, null, 2)}\n`, 'utf8');
    await file.sync();
  } finally {
    await file.close();
  }
  try {
    await rename(temporary, join(root, POSTGRES_UPGRADE_FILE));
    const directory = await open(root, 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

/** The record for this operation, or `undefined` when the update is an ordinary one. */
export async function postgresUpgradeFor(
  root: string,
  updateId: string,
): Promise<PostgresUpgradeRecord | undefined> {
  // Called only for operations that keep the Server digest, which an upgrade does. A
  // damaged record stops them, because which operation it named cannot be known; the
  // rollback alone tolerates it, and the operations guide says how to settle it.
  const record = await readPostgresUpgrade(root);
  return record?.updateId === updateId ? record : undefined;
}

/** Phases in which an upgrade has left the volume in a state nothing else may touch. */
export const UNSETTLED_PHASES: ReadonlySet<PostgresUpgradePhase> = new Set<PostgresUpgradePhase>([
  'staging',
  'staged',
  'switching',
  'switched',
  'releasing',
  'reverting',
]);

/**
 * Refuse, before any maintenance window, an operation other than the one an unsettled
 * upgrade belongs to. Such a volume may hold two majors, which a plain Server update
 * would start PostgreSQL against; a damaged record is treated the same way.
 */
export async function assertPostgresUpgradeSettled(root: string, updateId: string): Promise<void> {
  const record = await readPostgresUpgrade(root);
  if (record !== undefined && record.updateId !== updateId && UNSETTLED_PHASES.has(record.phase))
    throw new Error(
      `a PostgreSQL ${String(record.fromMajor)} → ${String(record.toMajor)} upgrade is unsettled ` +
        `(${record.phase}); settle the data volume before another operation`,
    );
}

/**
 * Pull the target of a requested upgrade during preparation, while the old Server still
 * serves. Unlike the digest prefetch this is not best effort: a failure here fails the
 * operation before its maintenance window, which costs no downtime.
 */
export async function pullRequestedPostgresUpgrade(
  root: string,
  updateId: string,
  pull: (image: string) => Promise<unknown>,
): Promise<string | undefined> {
  // Bound to the operation: a record no live operation owns must never make an
  // ordinary Server update depend on pulling its image.
  const record = await postgresUpgradeFor(root, updateId);
  if (record?.phase !== 'requested') return undefined;
  await pull(record.toImage);
  return record.toImage;
}

export type PostgresUpgradeDocker = Pick<
  DockerClient,
  | 'containerLogs'
  | 'createContainer'
  | 'imageExists'
  | 'inspectContainer'
  | 'inspectImageEnv'
  | 'inspectImageLabels'
  | 'listContainers'
  | 'removeContainer'
  | 'replaceContainerImage'
  | 'startContainer'
  | 'stopContainer'
  | 'waitContainer'
>;

/**
 * Decide whether the installed release offers `toMajor` to a host running `fromMajor`.
 * Returns the image to move to, or why not. The request checks it; the record then
 * carries the image to the cutover, which proves its `PG_MAJOR` before staging.
 */
export async function offeredPostgresUpgrade(
  docker: Pick<DockerClient, 'inspectImageLabels'>,
  serverImage: string,
  fromMajor: number,
  toMajor: number,
): Promise<{ readonly image: string } | { readonly refused: string }> {
  // The copy is built beside the old cluster in the `<major>/docker` layout PostgreSQL
  // 18 introduced; an older volume keeps its data elsewhere and is not upgraded here.
  if (fromMajor < 18)
    return { refused: `PostgreSQL ${String(fromMajor)} predates the layout the upgrade needs` };
  const offered = await offeredImage(docker, serverImage, fromMajor, toMajor);
  // The copy pipes pg_dump into psql under `set -o pipefail`, which the Alpine images'
  // shell has and Debian's dash does not; refused here rather than in the window.
  if ('image' in offered && !/^postgres:[^@]*alpine[^@]*@/.test(offered.image))
    return { refused: `${offered.image} is not an Alpine image the upgrade can run in` };
  return offered;
}

async function offeredImage(
  docker: Pick<DockerClient, 'inspectImageLabels'>,
  serverImage: string,
  fromMajor: number,
  toMajor: number,
): Promise<{ readonly image: string } | { readonly refused: string }> {
  const targets = await readPostgresTargets(docker, serverImage);
  if (upgradeFrom(targets, fromMajor) !== toMajor)
    return {
      refused: `this release offers no upgrade from PostgreSQL ${String(fromMajor)} to ${String(toMajor)}`,
    };
  const image = maintainedImage(targets, toMajor);
  if (image === undefined)
    return { refused: `this release maintains no PostgreSQL ${String(toMajor)} image` };
  return { image };
}

export interface PostgresMajorUpgradeOptions {
  readonly docker: PostgresUpgradeDocker;
  /** The update journal's directory; the upgrade record lives beside the journal. */
  readonly root: string;
  readonly record: PostgresUpgradeRecord;
  readonly serverImage: string;
  readonly deploymentId: string;
  readonly network: string;
  readonly platform: 'linux/amd64' | 'linux/arm64';
  /** `<uid>:<gid>` the client workers run as; the sealed Server principal. */
  readonly user: string;
  readonly databaseUrl: string;
  readonly generation: number;
  /** Export and import together; a large database takes as long as it takes. */
  readonly transferTimeoutMs?: number;
  readonly proofTimeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (message: string) => void;
  readonly now?: () => Date;
}

const DEFAULT_TRANSFER_TIMEOUT_MS = 6 * 60 * 60 * 1000;
const DATA_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Check the old cluster, discard any earlier staging attempt and make sure the volume
 * can hold a second copy. `du` measures the old cluster; the import is smaller (no
 * bloat, no WAL backlog), so a quarter on top plus 256 MiB is generous, not tight.
 */
const PREPARE = `set -eu
cd "${DATA_ROOT}"
[ -s "$FROM/docker/PG_VERSION" ] && [ "$(cat "$FROM/docker/PG_VERSION")" = "$FROM" ] \\
  || { echo "no PostgreSQL $FROM cluster at $FROM/docker"; exit 3; }
[ ! -e "$TO" ] || { echo "the data volume already holds a PostgreSQL $TO directory"; exit 3; }
rm -rf ".verity-upgrade-$TO"
# Assigned straight from du, not through a pipe: a du that fails stops the script.
used=$(du -skx "$FROM")
used=\${used%%[!0-9]*}
free=$(df -Pk . | awk 'NR == 2 {print $4}')
for number in "$used" "$free"; do
  case "$number" in ''|*[!0-9]*) echo "cannot measure the data volume"; exit 4 ;; esac
done
need=$((used + used / 4 + 262144))
[ "$free" -ge "$need" ] || { echo "needs $need KiB free in the data volume, $free KiB available"; exit 4; }
echo prepared`;

/**
 * Copy the old cluster into the staging server with the TARGET major's client tools,
 * which is the supported direction. The bootstrap role already exists in the staging
 * cluster, so only its CREATE is dropped; its attributes and password still follow.
 * `--create` carries database-level settings and grants with the database.
 */
const TRANSFER = `set -eu
set -o pipefail
# pg_dump --create would recreate the database the staging cluster already has.
[ "$OLDDB" != postgres ] || { echo "the Server's database is named postgres; it cannot be copied"; exit 6; }
i=0
until pg_isready -q -h "$NEW" -U "$PGUSER" -d postgres; do
  i=$((i + 1)); [ "$i" -lt 180 ] || { echo "the PostgreSQL $TO staging server did not start"; exit 5; }
  sleep 1
done
others=$(psql -X -w -h "$OLD" -d "$OLDDB" -tAc \
  "select count(*) from pg_database where not datistemplate and datname not in ('postgres', current_database())")
[ "$others" = 0 ] || { echo "the PostgreSQL $FROM cluster holds databases other than $OLDDB"; exit 6; }
# pg_dumpall takes a connection string with -d; -l names the database to connect to.
# The bootstrap role exists in the staging cluster already. Its CREATE line is removed
# exactly as pg_dumpall quotes it (%I is the same quoting), never by pattern.
bootstrap=$(psql -X -w -h "$OLD" -d "$OLDDB" -tAc "select format('CREATE ROLE %I;', current_user)")
[ -n "$bootstrap" ] || { echo "the bootstrap role could not be named"; exit 6; }
pg_dumpall -h "$OLD" -l "$OLDDB" --globals-only --no-tablespaces \\
  | grep -vxF "$bootstrap" \\
  | psql -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse -h "$NEW" -d postgres
pg_dump -h "$OLD" -d "$OLDDB" --create --no-tablespaces \\
  | psql -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse -h "$NEW" -d postgres
echo transferred`;

const SWITCH = `set -eu
cd "${DATA_ROOT}"
if [ -d ".verity-upgrade-$TO" ]; then
  [ ! -e "$TO" ] || { echo "the data volume already holds a PostgreSQL $TO directory"; exit 3; }
  # Host-level access and ALTER SYSTEM settings are files, not dump content: carry them
  # over, so the new cluster grants exactly what the old one did.
  for file in pg_hba.conf pg_ident.conf postgresql.auto.conf; do
    if [ -f "$FROM/docker/$file" ]; then cp -p "$FROM/docker/$file" ".verity-upgrade-$TO/docker/$file"; fi
  done
  mv ".verity-upgrade-$TO" "$TO"
fi
[ -s "$TO/docker/PG_VERSION" ] && [ "$(cat "$TO/docker/PG_VERSION")" = "$TO" ] \\
  || { echo "no staged PostgreSQL $TO cluster"; exit 3; }
[ -s "$FROM/docker/PG_VERSION" ] || { echo "the PostgreSQL $FROM cluster is missing"; exit 3; }
echo switched`;

const HAS_FROM = `set -eu
[ -s "${DATA_ROOT}/$FROM/docker/PG_VERSION" ] \\
  || { echo "the PostgreSQL $FROM cluster is missing; it cannot be put back"; exit 3; }
echo present`;

const HAS_TO = `set -eu
cd "${DATA_ROOT}"
[ ! -e ".verity-upgrade-$TO" ] || { echo "the PostgreSQL $TO cluster was never switched in"; exit 3; }
[ -s "$TO/docker/PG_VERSION" ] && [ "$(cat "$TO/docker/PG_VERSION")" = "$TO" ] \\
  || { echo "no switched-in PostgreSQL $TO cluster"; exit 3; }
echo present`;

const RELEASE = `set -eu
cd "${DATA_ROOT}"
[ -s "$TO/docker/PG_VERSION" ] || { echo "no PostgreSQL $TO cluster to keep"; exit 3; }
# Absent only when a put-back found it gone and the new major was kept instead.
if [ -d "$FROM" ]; then mv "$FROM" ".verity-previous-$FROM-$ID"; fi
echo released`;

const REVERT = `set -eu
cd "${DATA_ROOT}"
[ -s "$FROM/docker/PG_VERSION" ] || { echo "the PostgreSQL $FROM cluster is missing"; exit 3; }
# Only a switch put a cluster at $TO; before it, a directory there is not ours to move.
if [ "$SWITCHED" = 1 ] && [ -d "$TO" ]; then
  rm -rf ".verity-failed-$TO-$ID"; mv "$TO" ".verity-failed-$TO-$ID"
fi
rm -rf ".verity-upgrade-$TO"
echo reverted`;

/** The data-volume scripts, for tests that run them against a directory. */
export const POSTGRES_UPGRADE_SCRIPTS = {
  prepare: PREPARE,
  switchOver: SWITCH,
  release: RELEASE,
  revert: REVERT,
  transfer: TRANSFER,
  root: DATA_ROOT,
} as const;

/**
 * One fingerprint line for a cluster; equal lines mean the same logical content.
 *
 * Each table contributes its row count and a content sum: the first 60 bits of every
 * row's md5, added up. A sum is independent of row order, which a dump and restore does
 * not keep, and PostgreSQL folds it row by row, so no table is ever held in memory.
 * Counts and structure alone would pass a copy in which a single value changed.
 */
const FINGERPRINT_QUERY = `with items(x) as (
  select 'table:' || n.nspname || '.' || c.relname || '=' ||
    (xpath('/row/c/text()', query_to_xml(format(
      'select count(*) || '':'' || coalesce(sum((''x'' || left(md5(row(t.*)::text), 15))::bit(60)::bigint), 0) as c from only %I.%I t',
      n.nspname, c.relname), false, true, '')))[1]::text
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_(toast|temp)'
  union all
  select 'column:' || n.nspname || '.' || c.relname || '.' || a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull
  from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p', 'v', 'm') and a.attnum > 0 and not a.attisdropped
    and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_(toast|temp)'
  union all
  select 'constraint:' || n.nspname || '.' || co.conname || ':' || co.contype::text
  from pg_constraint co join pg_namespace n on n.oid = co.connamespace
  where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_(toast|temp)'
  union all
  select 'index:' || schemaname || '.' || indexname from pg_indexes where schemaname not in ('pg_catalog', 'information_schema')
  union all
  select 'sequence:' || schemaname || '.' || sequencename || '=' || coalesce(last_value::text, '') from pg_sequences
  union all
  select 'role:' || rolname || ':' || rolsuper || rolinherit || rolcreaterole || rolcreatedb || rolcanlogin || rolreplication || rolbypassrls
  from pg_roles where rolname !~ '^pg_'
  union all
  select 'setting:' || coalesce(r.rolname, '*') || ':' || coalesce(d.datname, '*') || ':' || array_to_string(s.setconfig, ',')
  from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole left join pg_database d on d.oid = s.setdatabase
  union all
  select 'extension:' || extname from pg_extension
  union all
  select 'function:' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in ('pg_catalog', 'information_schema')
)
select 'fingerprint:' || count(*) filter (where x like 'table:%') || ':' || md5(string_agg(x, E'\\n' order by x)) from items`;

/** Role verifiers and the login password never reach a log, an error or the record. */
const redact = (text: string): string =>
  text
    .replace(/SCRAM-SHA-256\$[^\s'"]*/g, 'SCRAM-SHA-256$<redacted>')
    .replace(/\bmd5[0-9a-f]{32}\b/g, 'md5<redacted>')
    .replace(/PASSWORD\s+'[^']*'/gi, "PASSWORD '<redacted>'");

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

async function ignoreMissing(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    if ((error as { kind?: unknown }).kind !== 'container_not_found') throw error;
  }
}

interface Context {
  readonly options: PostgresMajorUpgradeOptions;
  readonly address: ControlPlaneDatabaseAddress;
  readonly probe: PostgresProbe;
  readonly labels: Record<string, string>;
  readonly stagingName: string;
  readonly log: (message: string) => void;
}

function contextOf(options: PostgresMajorUpgradeOptions): Context {
  const address = parseControlPlaneDatabaseUrl(options.databaseUrl);
  if (address === undefined) throw new Error('the control-plane database URL cannot be read');
  return {
    options,
    address,
    probe: createPostgresProbe(
      {
        docker: options.docker,
        targetServerImage: options.serverImage,
        deploymentId: options.deploymentId,
        network: options.network,
        platform: options.platform,
        user: options.user,
        databaseUrl: options.databaseUrl,
        generation: options.generation,
        updateId: options.record.updateId,
        ...(options.proofTimeoutMs === undefined ? {} : { proofTimeoutMs: options.proofTimeoutMs }),
        ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
      },
      address,
    ),
    labels: {
      [MANAGED_DEPLOYMENT_LABEL]: options.deploymentId,
      [MANAGED_ROLE_LABEL]: UPGRADE_ROLE,
      'verity.update-id': options.record.updateId,
      'verity.generation': String(options.generation),
    },
    stagingName: `verity-managed-postgres-upgrade-g${String(options.generation)}`,
    log: options.log ?? (() => undefined),
  };
}

/**
 * Remove this operation's staging server, whatever generation named it: a rollback runs
 * under the OLD generation and must still find one an interrupted handoff left running.
 */
async function reclaimStaging(context: Context): Promise<void> {
  const docker = context.options.docker;
  for (const item of await docker.listContainers!()) {
    const labels = item.labels ?? {};
    if (
      labels[MANAGED_DEPLOYMENT_LABEL] !== context.options.deploymentId ||
      labels[MANAGED_ROLE_LABEL] !== UPGRADE_ROLE ||
      labels['verity.update-id'] !== context.options.record.updateId ||
      !item.names?.some((name) => /^verity-managed-postgres-upgrade-g[0-9]+$/.test(name))
    )
      continue;
    await ignoreMissing(() => docker.stopContainer(item.id));
    await ignoreMissing(() => docker.removeContainer(item.id));
  }
  await reclaim(context, context.stagingName);
}

/** Remove a container of ours by name; a foreign one on the name is a conflict. */
async function reclaim(context: Context, name: string): Promise<void> {
  const docker = context.options.docker;
  for (const item of await docker.listContainers!()) {
    if (!item.names?.includes(name)) continue;
    const existing = await docker.inspectContainer(item.id);
    if (
      existing.labels?.[MANAGED_DEPLOYMENT_LABEL] !== context.options.deploymentId ||
      existing.labels[MANAGED_ROLE_LABEL] !== UPGRADE_ROLE
    )
      throw new Error(`reserved PostgreSQL upgrade name is occupied: ${name}`);
    await ignoreMissing(() => docker.removeContainer(existing.id));
  }
}

/** Run one worker to completion; its output is returned, or thrown with the exit code. */
async function runWorker(
  context: Context,
  spec: Omit<ContainerSpec, 'name' | 'labels' | 'platform' | 'restartPolicy'> & { role: string },
  timeoutMs: number,
): Promise<string> {
  const docker = context.options.docker;
  const { role, ...rest } = spec;
  const name = `verity-managed-postgres-${role}-g${String(context.options.generation)}`;
  await reclaim(context, name);
  const created = await docker.createContainer({
    ...rest,
    name,
    labels: context.labels,
    platform: context.options.platform,
    restartPolicy: 'no',
    securityOpt: ['no-new-privileges=true'],
  });
  try {
    await docker.startContainer(created.id);
    const exitCode = await docker.waitContainer!(created.id, { timeoutMs });
    const output = await docker.containerLogs!(created.id, 40).catch(() => '');
    if (exitCode !== 0)
      throw new Error(
        `PostgreSQL upgrade step ${role} exited ${String(exitCode)}: ${redact(output).trim().slice(-600)}`,
      );
    return output;
  } finally {
    // Stopped first: after a timeout the worker may still be copying.
    await ignoreMissing(() => docker.stopContainer(created.id));
    await ignoreMissing(() => docker.removeContainer(created.id));
  }
}

/** A script against the data volume, as the image's own `postgres` user, offline. */
function onVolume(
  context: Context,
  role: string,
  image: string,
  volume: string,
  script: string,
  extra: string[] = [],
): Promise<string> {
  const { record } = context.options;
  return runWorker(
    context,
    {
      role,
      image,
      entrypoint: ['sh', '-c'],
      command: [script],
      env: [
        `FROM=${String(record.fromMajor)}`,
        `TO=${String(record.toMajor)}`,
        `ID=${record.updateId.slice(0, 8)}`,
        ...extra,
      ],
      user: 'postgres',
      groupAdd: [],
      binds: [],
      volumeMounts: [{ volume, target: DATA_ROOT }],
      network: 'none',
      readOnlyRootfs: true,
      capDrop: ['ALL'],
      capAdd: [],
    },
    DATA_TIMEOUT_MS,
  );
}

/** A client against a server on the deployment network, with the database's own login. */
function client(
  context: Context,
  role: string,
  image: string,
  command: string[],
  env: string[],
  timeoutMs: number,
): Promise<string> {
  const { address } = context;
  return runWorker(
    context,
    {
      role,
      image,
      entrypoint: command.slice(0, 1),
      command: command.slice(1),
      env: [
        'PGCONNECT_TIMEOUT=10',
        `PGUSER=${address.user}`,
        `PGPORT=${address.port}`,
        ...(address.password === undefined ? [] : [`PGPASSWORD=${address.password}`]),
        ...env,
      ],
      user: context.options.user,
      groupAdd: [],
      binds: [],
      volumeMounts: [],
      network: context.options.network,
      readOnlyRootfs: true,
      capDrop: ['ALL'],
      capAdd: [],
    },
    timeoutMs,
  );
}

/**
 * The row text the content sum hashes depends on session settings; pinned, so both
 * majors render every value identically instead of following the server's defaults.
 */
const FINGERPRINT_OPTIONS =
  'PGOPTIONS=-c TimeZone=UTC -c DateStyle=ISO,YMD -c IntervalStyle=postgres -c extra_float_digits=3 -c bytea_output=hex -c lc_monetary=C';

/** The comparison the staging check runs, for tests against a real PostgreSQL. */
export const POSTGRES_UPGRADE_FINGERPRINT = {
  query: FINGERPRINT_QUERY,
  options: FINGERPRINT_OPTIONS.slice('PGOPTIONS='.length),
} as const;

async function fingerprint(
  context: Context,
  role: string,
  image: string,
  host: string,
): Promise<string> {
  const output = await client(
    context,
    role,
    image,
    ['psql', '-X', '-w', '-h', host, '-d', context.address.database, '-tAc', FINGERPRINT_QUERY],
    [FINGERPRINT_OPTIONS],
    // It reads every row, as the copy did, so it gets the copy's time and not a query's.
    context.options.transferTimeoutMs ?? DEFAULT_TRANSFER_TIMEOUT_MS,
  );
  const match = /fingerprint:[0-9]+:[0-9a-f]{32}/.exec(output);
  if (match === null) throw new Error(`the ${role} returned no fingerprint`);
  return match[0];
}

async function serving(context: Context): Promise<{ id: string; image: string; volume: string }> {
  const docker = context.options.docker;
  const found = await findControlPlanePostgres(
    docker,
    context.address.host,
    context.options.network,
  );
  if (found?.image === undefined)
    throw new Error(
      `no single managed PostgreSQL container serves ${context.address.host} on ${context.options.network}`,
    );
  const inspect = await docker.inspectContainer(found.id);
  const mount = inspect.mounts?.find(
    (item) => item.type === 'volume' && item.destination === DATA_ROOT && item.name !== undefined,
  );
  if (mount?.name === undefined)
    throw new Error(`the PostgreSQL container does not keep its data in a volume at ${DATA_ROOT}`);
  return { id: found.id, image: found.image, volume: mount.name };
}

/** The image's own environment overrides the old one's `PGDATA`, `PG_MAJOR`, … */
async function imageEnvironment(context: Context, image: string): Promise<Record<string, string>> {
  const env = await context.options.docker.inspectImageEnv?.(image);
  if (env === undefined) throw new Error(`the environment of ${image} cannot be read`);
  const entries = env.flatMap((entry) => {
    const index = entry.indexOf('=');
    return index > 0 ? [[entry.slice(0, index), entry.slice(index + 1)] as const] : [];
  });
  const values = Object.fromEntries(entries);
  if (!values.PGDATA?.startsWith(`${DATA_ROOT}/`))
    throw new Error(`${image} does not keep PGDATA under ${DATA_ROOT}`);
  return values;
}

async function provenMajor(context: Context, containerId: string, image: string): Promise<number> {
  await context.probe.proveServing(containerId, image);
  const num = await context.probe.serverVersionNum(image);
  const major = num === undefined ? undefined : majorOfServerVersionNum(num);
  if (major === undefined) throw new Error('the PostgreSQL server did not report its version');
  return major;
}

async function save(
  context: Pick<Context, 'options'>,
  record: PostgresUpgradeRecord,
  phase: PostgresUpgradePhase,
  changes: Partial<Pick<PostgresUpgradeRecord, 'fromImage' | 'failure'>> = {},
): Promise<PostgresUpgradeRecord> {
  const next: PostgresUpgradeRecord = {
    ...record,
    ...changes,
    phase,
    updatedAt: (context.options.now ?? (() => new Date()))().toISOString(),
  };
  await writePostgresUpgrade(context.options.root, next);
  return next;
}

async function stage(context: Context, record: PostgresUpgradeRecord): Promise<void> {
  const { docker } = context.options;
  const current = await serving(context);
  const target = record.toImage;
  if (docker.imageExists === undefined || !(await docker.imageExists(target)))
    throw new Error(`${target} was not pulled before the maintenance window opened`);
  const running = await provenMajor(context, current.id, current.image);
  if (running !== record.fromMajor)
    throw new Error(
      `PostgreSQL ${String(running)} is running, not ${String(record.fromMajor)} as requested`,
    );
  const env = await imageEnvironment(context, target);
  if (env.PG_MAJOR !== String(record.toMajor))
    throw new Error(`${target} is not PostgreSQL ${String(record.toMajor)}`);

  context.log(`preparing a PostgreSQL ${String(record.toMajor)} cluster beside ${String(running)}`);
  // A staging server left running by an interrupted attempt goes first: PREPARE
  // deletes the directory it would still be writing.
  await reclaimStaging(context);
  await onVolume(context, 'upgrade-prepare', target, current.volume, PREPARE);
  const staging = await docker.createContainer({
    image: target,
    name: context.stagingName,
    labels: context.labels,
    platform: context.options.platform,
    env: [
      `POSTGRES_USER=${context.address.user}`,
      // SCRAM needs a superuser password at initdb; without one the cluster is `trust`
      // like the one it replaces, whose pg_hba.conf the switch carries over anyway.
      ...(context.address.password === undefined
        ? ['POSTGRES_HOST_AUTH_METHOD=trust']
        : [
            `POSTGRES_PASSWORD=${context.address.password}`,
            'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256',
          ]),
      'POSTGRES_DB=postgres',
      `PGDATA=${DATA_ROOT}/.verity-upgrade-${String(record.toMajor)}/docker`,
    ],
    user: 'postgres',
    groupAdd: [],
    binds: [],
    volumeMounts: [{ volume: current.volume, target: DATA_ROOT }],
    command: ['postgres', '-c', 'max_connections=20'],
    network: context.options.network,
    restartPolicy: 'no',
    securityOpt: ['no-new-privileges=true'],
    capDrop: ['ALL'],
    capAdd: [],
  });
  try {
    await docker.startContainer(staging.id);
    context.log(`copying the database into PostgreSQL ${String(record.toMajor)}`);
    await client(
      context,
      'upgrade-transfer',
      target,
      ['sh', '-c', TRANSFER],
      [
        `FROM=${String(record.fromMajor)}`,
        `OLD=${context.address.host}`,
        `OLDDB=${context.address.database}`,
        `NEW=${context.stagingName}`,
        `TO=${String(record.toMajor)}`,
      ],
      context.options.transferTimeoutMs ?? DEFAULT_TRANSFER_TIMEOUT_MS,
    );
    const before = await fingerprint(context, 'upgrade-check-old', target, context.address.host);
    const after = await fingerprint(context, 'upgrade-check-new', target, context.stagingName);
    if (before !== after)
      throw new Error(
        `the PostgreSQL ${String(record.toMajor)} copy does not match the original (${before} vs ${after})`,
      );
    context.log(`PostgreSQL ${String(record.toMajor)} copy verified (${after})`);
  } finally {
    // Stopped, not killed: the staged cluster is moved into place next, and a clean
    // shutdown means it starts without crash recovery.
    await ignoreMissing(() => docker.stopContainer(staging.id));
    await ignoreMissing(() => docker.removeContainer(staging.id));
  }
}

async function switchOver(context: Context, record: PostgresUpgradeRecord): Promise<void> {
  const { docker } = context.options;
  const current = await serving(context);
  const target = record.toImage;
  // A resumed switch may find the target already serving; it is proven, not redone.
  if (current.image !== target) {
    await onVolume(context, 'upgrade-switch', target, current.volume, SWITCH);
    context.log(`starting PostgreSQL ${String(record.toMajor)} on the upgraded cluster`);
    await docker.replaceContainerImage!(current.id, target, undefined, {
      env: await imageEnvironment(context, target),
      portBindings: {},
    });
  }
  const now = await serving(context);
  const major = await provenMajor(context, now.id, now.image);
  if (now.image !== target || major !== record.toMajor)
    throw new Error(
      `PostgreSQL ${String(major)} on ${now.image} is serving after the switch, not ${String(record.toMajor)}`,
    );
}

/** The target image is serving and reports the target major, or this throws. */
async function provenTarget(
  context: Context,
  record: PostgresUpgradeRecord,
): Promise<{ id: string; image: string; volume: string }> {
  const now = await serving(context);
  const major = await provenMajor(context, now.id, now.image);
  if (now.image !== record.toImage || major !== record.toMajor)
    throw new Error(
      `PostgreSQL ${String(major)} on ${now.image} is serving, not ${String(record.toMajor)}`,
    );
  return now;
}

/** The old major cannot come back: its cluster is gone, or it was started and does not serve. */
class PutBackImpossible extends Error {}

/**
 * Put the old major back on its untouched cluster and move the new one aside.
 * `false` when the old major is back but the new cluster still sits at `<to>/`. */
async function putBack(context: Context, record: PostgresUpgradeRecord): Promise<boolean> {
  const { docker } = context.options;
  await reclaimStaging(context);
  const current = await serving(context);
  const from = record.fromImage;
  // Checked BEFORE the old image is started: on a missing directory its entrypoint
  // would initialise an empty cluster there and the revert would "succeed" onto it.
  // Run on the image that is serving: the target may never have been pulled.
  try {
    await onVolume(context, 'upgrade-revert-check', current.image, current.volume, HAS_FROM);
  } catch (error) {
    // The script's own verdict is final; a worker that could not run is not.
    if (/upgrade-revert-check exited 3:/.test(describe(error)))
      throw new PutBackImpossible(describe(error));
    throw error;
  }
  if (from !== null && current.image !== from) {
    context.log(`putting PostgreSQL ${String(record.fromMajor)} back on its own cluster`);
    await docker.replaceContainerImage!(current.id, from, undefined, {
      env: await imageEnvironment(context, from),
      portBindings: {},
    });
  }
  const now = await serving(context);
  // Proven BEFORE the new cluster moves aside: until then it can still be switched back.
  let major: number;
  try {
    major = await provenMajor(context, now.id, now.image);
  } catch (error) {
    throw new PutBackImpossible(`the old major does not serve: ${describe(error)}`);
  }
  if (major !== record.fromMajor)
    throw new PutBackImpossible(
      `PostgreSQL ${String(major)} is serving after putting ${String(record.fromMajor)} back`,
    );
  // The old major is back and proven; moving the new cluster aside is cleanup now, and
  // its failure must not undo a put-back that worked.
  try {
    await onVolume(context, 'upgrade-revert', now.image, now.volume, REVERT, ['SWITCHED=1']);
  } catch (error) {
    context.log(
      `the PostgreSQL ${String(record.toMajor)} cluster was not moved aside: ${describe(error)}`,
    );
    return false;
  }
  return true;
}

/**
 * Stage, verify and switch. Runs in the cutover's key handoff, idempotently: a resumed
 * call continues from the recorded phase. A failure puts the old major back before it
 * propagates, so the cutover's rollback finds the database exactly as it was.
 */
export async function runPostgresMajorUpgrade(options: PostgresMajorUpgradeOptions): Promise<void> {
  const context = contextOf(options);
  let record = options.record;
  if (record.phase === 'releasing' || record.phase === 'released') return;
  // Put back by an earlier attempt: the handoff must fail again, not let the cutover
  // activate a Server as if the upgrade had happened.
  if (record.phase === 'reverted')
    throw new Error(
      `the PostgreSQL ${String(record.toMajor)} upgrade was put back: ${record.failure ?? 'unknown failure'}`,
    );
  if (record.phase === 'reverting')
    throw new Error('the PostgreSQL upgrade is being put back; it is not resumed');
  try {
    if (record.phase === 'requested' || record.phase === 'staging') {
      const current = await serving(context);
      record = await save(context, record, 'staging', { fromImage: current.image });
      await stage(context, record);
      record = await save(context, record, 'staged');
    }
    if (record.phase === 'staged' || record.phase === 'switching') {
      record = await save(context, record, 'switching');
      await switchOver(context, record);
      record = await save(context, record, 'switched');
    }
    if (record.phase === 'switched') await provenTarget(context, record);
  } catch (error) {
    context.log(`PostgreSQL ${String(record.toMajor)} upgrade failed: ${describe(error)}`);
    try {
      await revertPostgresMajorUpgrade({ ...options, record }, describe(error));
    } catch (revertError) {
      throw new AggregateError(
        [error, revertError],
        `the PostgreSQL ${String(record.toMajor)} upgrade failed and PostgreSQL ${String(record.fromMajor)} could not be put back`,
        { cause: revertError },
      );
    }
    throw error;
  }
}

/**
 * Keep the new major. Called when the Server is activated against it: from then on the
 * Server may write, and the old cluster is retained, not restored.
 */
export async function releasePostgresMajorUpgrade(
  options: PostgresMajorUpgradeOptions,
): Promise<void> {
  let record = options.record;
  if (record.phase === 'released') return;
  if (record.phase !== 'switched' && record.phase !== 'releasing')
    throw new Error(`the PostgreSQL upgrade cannot be kept from phase ${record.phase}`);
  const context = contextOf(options);
  // The old cluster moves only from under a server that is not using it. Proven first,
  // so a failed proof leaves the upgrade `switched` and still able to be put back.
  const current = await provenTarget(context, record);
  // Recorded before the old cluster moves: from here on the upgrade is kept, and a
  // rollback must not look for the old cluster where it no longer is.
  record = await save(context, record, 'releasing');
  await onVolume(context, 'upgrade-release', record.toImage, current.volume, RELEASE);
  await save(context, record, 'released');
  context.log(
    `PostgreSQL ${String(record.toMajor)} is in service; the ${String(record.fromMajor)} cluster is kept as ` +
      `.verity-previous-${String(record.fromMajor)}-${record.updateId.slice(0, 8)}`,
  );
}

/**
 * Put the old major back, unless the upgrade was already released. Safe to call from
 * any phase and to repeat; called by the cutover's rollback as well as on failure.
 */
export async function revertPostgresMajorUpgrade(
  options: PostgresMajorUpgradeOptions,
  failure: string | null = null,
): Promise<void> {
  let record = options.record;
  if (record.phase === 'released' || record.phase === 'reverted') return;
  // The old cluster may already have moved: a started release is finished, not undone,
  // so the volume reads as one major again.
  if (record.phase === 'releasing') {
    await releasePostgresMajorUpgrade(options);
    return;
  }
  const reason = (failure ?? record.failure ?? 'the Server update was rolled back').slice(0, 2048);
  // `reverting` is resumed with the phase it came from unknown, so it assumes the switch.
  if (['requested', 'staging', 'staged'].includes(record.phase)) {
    // Before the switch the old cluster and its container were never touched, so there
    // is nothing to restore and nothing to prove. Cleanup is best effort: the rollback of
    // the Server must not depend on a database or Docker that may be what failed. A
    // staging directory left behind is hidden and removed by the next attempt.
    try {
      const context = contextOf(options);
      await reclaimStaging(context);
      const current = await serving(context);
      await onVolume(context, 'upgrade-revert', current.image, current.volume, REVERT, [
        'SWITCHED=0',
      ]);
    } catch (error) {
      options.log?.(`PostgreSQL upgrade cleanup left work behind: ${describe(error)}`);
    }
    await save({ options }, record, 'reverted', { failure: reason });
    return;
  }
  const context = contextOf(options);
  record = await save(context, record, 'reverting', { failure: reason });
  let settled: boolean;
  try {
    settled = await putBack(context, record);
  } catch (error) {
    // Anything short of a definitive verdict is retried by the next rollback pass, with
    // the record still `reverting`; only an old major that cannot return keeps the new.
    if (!(error instanceof PutBackImpossible)) throw error;
    // The old major cannot come back (its cluster is gone, or it will not serve). If the
    // new one is serving and proven, keep it: the Server image is the same on both sides,
    // so the rollback can still bring the Server back instead of holding it down.
    let kept = false;
    try {
      let now = await serving(context);
      // The old image may have been started and failed to serve; the new cluster is
      // still in place, so the new image goes back onto it.
      if (now.image !== record.toImage) {
        // Only onto a cluster the switch already put in place: on a missing <to>/ the
        // entrypoint would initialise an empty one and the Server would serve that.
        await onVolume(context, 'upgrade-keep-check', now.image, now.volume, HAS_TO);
        await context.options.docker.replaceContainerImage!(now.id, record.toImage, undefined, {
          env: await imageEnvironment(context, record.toImage),
          portBindings: {},
        });
        now = await serving(context);
      }
      if (
        now.image === record.toImage &&
        (await provenMajor(context, now.id, now.image)) === record.toMajor
      ) {
        record = await save(context, record, 'switched', {
          failure:
            `${reason}; kept because the old major could not be put back: ${describe(error)}`.slice(
              0,
              2048,
            ),
        });
        await releasePostgresMajorUpgrade({ ...options, record });
        kept = true;
      }
    } catch {
      kept = false;
    }
    if (!kept) throw error;
    context.log(
      `PostgreSQL ${String(record.fromMajor)} could not be put back; keeping ${String(record.toMajor)}: ${describe(error)}`,
    );
    return;
  }
  // Left `reverting` while <to>/ is still in place: every later operation is refused in
  // preparation, before any window, until an operator settles the volume (see the guide).
  if (settled) await save(context, record, 'reverted');
}
