import { randomBytes } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  positiveVersionSchema,
  safeSecretNameSchema,
  secretContractIdSchema,
} from '@verity/secret-contracts';
import { z } from 'zod';

/**
 * The Safe's own record of built-in values it released in plaintext (ADR 0035).
 *
 * `release` opens whatever stored ciphertext and wrapped owner key the Server sends, so
 * a compromised Server can read built-in values. Until device-signed approvals exist
 * (ADR 0034 step 5), the Safe at least writes down every such release on its state
 * volume before the value leaves it. The Safe socket offers no way to change the log,
 * so a Server that only speaks to the Safe cannot release a value without an entry or
 * remove one. A Server that uses its Docker socket can still rewrite the volume: the log
 * is a record to check after an incident, not a control. It keeps the newest entries;
 * `total` is never reduced, so flooding the log still shows, and a deleted file starts
 * over with a new `since`.
 */

/** Entries kept, newest last. */
export const SAFE_RELEASE_LOG_LIMIT = 256;
const LOG_MAX_BYTES = 1024 * 1024;
const idSchema = z.string().min(1).max(256);

const entrySchema = z
  .object({
    at: z.string().datetime(),
    secretId: secretContractIdSchema,
    /** The project the secret belongs to. */
    projectId: secretContractIdSchema,
    /** The project the Server named for this use; differs for a shared secret. */
    usedInProjectId: idSchema,
    name: safeSecretNameSchema,
    version: positiveVersionSchema,
  })
  .strict();
const logSchema = z
  .object({
    format: z.literal(1),
    /** When the Safe wrote its first entry. */
    since: z.string().datetime(),
    /** Every release since then, including entries no longer kept. */
    total: z.number().int().min(0),
    entries: z.array(entrySchema).max(SAFE_RELEASE_LOG_LIMIT),
  })
  .strict()
  // A count below the kept entries was lowered by hand, which would hide a flood.
  .refine((log) => log.total >= log.entries.length);

export type SafeReleaseLogEntry = z.infer<typeof entrySchema>;
export type SafeReleaseLog = z.infer<typeof logSchema>;

/** The log is unreadable or would grow too large; the Safe releases nothing built-in. */
export class SafeReleaseLogDamagedError extends Error {
  constructor() {
    super('The Safe release log is damaged.');
    this.name = 'SafeReleaseLogDamagedError';
  }
}

/** The log file beside the master key: it belongs to the volume that holds the values' key. */
export function safeReleaseLogPath(masterKeyPath: string): string {
  return join(dirname(masterKeyPath), 'safe-releases.json');
}

/** Appends run one at a time per file, so concurrent releases cannot lose each other. */
const queues = new Map<string, Promise<unknown>>();

/**
 * Records one release. Resolves only after the entry is on disk; a caller must not let
 * the value leave the Safe before that, or the release would be one the log cannot show.
 */
export function recordSafeRelease(
  path: string,
  release: Omit<SafeReleaseLogEntry, 'at'>,
  now: () => Date = () => new Date(),
): Promise<void> {
  return recordSafeReleases(path, [release], now);
}

/** Appends a delivery batch as one write, so an audit failure cannot leave a partial batch. */
export function recordSafeReleases(
  path: string,
  releases: readonly Omit<SafeReleaseLogEntry, 'at'>[],
  now: () => Date = () => new Date(),
): Promise<void> {
  if (releases.length === 0) return Promise.resolve();
  const previous = queues.get(path) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => appendLocked(path, releases, now));
  queues.set(path, next);
  void next
    .finally(() => {
      if (queues.get(path) === next) queues.delete(path);
    })
    .catch(() => undefined);
  return next;
}

async function appendLocked(
  path: string,
  releases: readonly Omit<SafeReleaseLogEntry, 'at'>[],
  now: () => Date,
): Promise<void> {
  const at = now().toISOString();
  const entries = releases.map((release) => entrySchema.parse({ at, ...release }));
  const log = (await readSafeReleaseLog(path)) ?? { format: 1, since: at, total: 0, entries: [] };
  await writeLog(path, {
    format: 1,
    since: log.since,
    total: log.total + entries.length,
    entries: [...log.entries, ...entries].slice(-SAFE_RELEASE_LOG_LIMIT),
  });
}

/** The log as stored; `undefined` before the first release. */
export async function readSafeReleaseLog(path: string): Promise<SafeReleaseLog | undefined> {
  let raw: Buffer;
  try {
    raw = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  // A damaged log must not start over empty: that would erase what it showed.
  const parsed =
    raw.length > LOG_MAX_BYTES ? undefined : logSchema.safeParse(safeJson(raw.toString('utf8')));
  if (parsed?.success !== true) throw new SafeReleaseLogDamagedError();
  return parsed.data;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function writeLog(path: string, log: SafeReleaseLog): Promise<void> {
  const text = `${JSON.stringify(log)}\n`;
  // A log the next read would reject must not be written: it would stop every later
  // release instead of only this one.
  if (Buffer.byteLength(text) > LOG_MAX_BYTES) throw new SafeReleaseLogDamagedError();
  const temporary = join(dirname(path), `.safe-releases-${randomBytes(8).toString('hex')}`);
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  const directory = await open(dirname(path), 'r');
  try {
    await directory.sync().catch(() => undefined);
  } finally {
    await directory.close();
  }
}
