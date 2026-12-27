import { readBounded, writeDurable } from './backup/repository.js';
import { gitFailure } from './backup/git-diagnostics.js';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { diagnose, diagnosticSchema, type Diagnostic } from './backup/diagnostics.js';
import { z } from 'zod';
import type { UpdateOperation } from './self-update/update-operation.js';

/**
 * The Server's half of a PostgreSQL major upgrade (ADR 0008 D14, ADR 0025): a fresh
 * `pre-update` snapshot first, while Verity still serves normally, and only then the
 * request to the Updater. A failed snapshot stops here, before anything changed; the
 * administrator may repeat the request explicitly without one, which is recorded.
 *
 * The record is a file beside the Server's data because it has to outlive the upgrade's
 * own restart: afterwards it still says whether that upgrade was backed.
 */

/** The snapshot that preceded the hand-over, or why there was none. */
export type PreparationBackup = 'captured' | 'skipped' | 'unavailable';
/** Closed codes: a device learns what happened, not the destination's error text. */
export type PreparationFailure =
  | 'backup-failed'
  | 'backup-interrupted'
  | 'upgrade-refused'
  | 'updater-busy'
  | 'updater-unavailable';

export interface PostgresUpgradePreparationView {
  readonly idempotencyKey: string;
  readonly toMajor: number;
  readonly state: 'backing-up' | 'failed' | 'handed-over';
  readonly backup: PreparationBackup | null;
  readonly diagnostic?: Diagnostic;
  readonly failure: PreparationFailure | null;
  /** The Updater's operation, once it accepted the request. */
  readonly updateId: string | null;
  readonly updatedAt: string;
}

const recordSchema = z
  .object({
    format: z.literal(1),
    idempotencyKey: z.string().max(128),
    toMajor: z.number().int(),
    // `handing-over` is on file only while the Updater is being asked.
    state: z.enum(['backing-up', 'handing-over', 'failed', 'handed-over']),
    backup: z.enum(['captured', 'skipped', 'unavailable']).nullable(),
    diagnostic: diagnosticSchema.optional(),
    failure: z
      .enum([
        'backup-failed',
        'backup-interrupted',
        'upgrade-refused',
        'updater-busy',
        'updater-unavailable',
      ])
      .nullable(),
    updateId: z.string().max(128).nullable(),
    updatedAt: z.string().max(64),
    /** When the snapshot committed; retries must not move it. */
    capturedAt: z.string().max(64).nullable().optional(),
  })
  .strict();
type PreparationRecord = z.infer<typeof recordSchema>;

export interface PreUpdateBackup {
  takesPreUpdateSnapshots(): Promise<boolean>;
  capturePreUpdate(signal?: AbortSignal): Promise<void>;
}

export interface PostgresUpgradePreparationOptions {
  /** Where the record lives; without one it is kept in memory only. */
  readonly file?: string | undefined;
  readonly backup?: PreUpdateBackup | undefined;
  readonly handOver: (input: {
    readonly idempotencyKey: string;
    readonly toMajor: number;
  }) => Promise<UpdateOperation>;
  /** Why the Updater did not take the request: refused, busy with another operation,
   *  or not reachable. */
  readonly classify: (error: unknown) => 'upgrade-refused' | 'updater-busy' | 'updater-unavailable';
  readonly onError?: (error: unknown) => void;
  /** Whether the installed release offers this target major now. */
  readonly offered?: (toMajor: number) => Promise<boolean>;
  readonly now?: () => number;
}

/** How long a snapshot taken before a failed hand-over still backs a retry. */
const FRESH_SNAPSHOT_MS = 60 * 60 * 1000;

/** The device confirmed an upgrade with a backup, and backups are off or paused now. */
export class BackupUnavailableError extends Error {
  constructor() {
    super('backups are off or paused');
    this.name = 'BackupUnavailableError';
  }
}

/** The release does not offer an upgrade to the requested major. */
export class NotOfferedError extends Error {
  constructor() {
    super('this upgrade is not offered');
    this.name = 'NotOfferedError';
  }
}

export class PreparationInProgressError extends Error {
  constructor() {
    super('another PostgreSQL upgrade is being prepared');
    this.name = 'PreparationInProgressError';
  }
}

export interface PreparationRequest {
  readonly idempotencyKey: string;
  readonly toMajor: number;
  /** The administrator chose to go on without a snapshot. */
  readonly withoutBackup?: boolean | undefined;
}

export class PostgresUpgradePreparation {
  private memory: PreparationRecord | null = null;
  /** The key this process is preparing, from the snapshot through the hand-over; a
   *  record still `backing-up` otherwise was left by a Server that stopped mid-backup. */
  private preparing: string | null = null;
  private attempts = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;

  constructor(private readonly options: PostgresUpgradePreparationOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Whether a request would be preceded by a snapshot; for display, so it never throws. */
  async takesBackup(): Promise<boolean> {
    return (await this.options.backup?.takesPreUpdateSnapshots().catch(() => false)) ?? false;
  }

  /**
   * @param latest The Updater's latest upgrade record. A Server that stopped while it
   *   handed over cannot know whether the Updater took the request; an upgrade record
   *   written since says it did.
   */
  async status(
    latest?: {
      readonly updateId: string;
      readonly toMajor: number;
      readonly updatedAt: string;
    } | null,
  ): Promise<PostgresUpgradePreparationView | null> {
    const record = await this.read();
    if (record === null) return null;
    // An unreadable Updater record fails the whole status read before this; `undefined`
    // is an Updater without the record, which cannot have run the upgrade either.
    if (record.state === 'handing-over' && this.preparing !== record.idempotencyKey) {
      const taken =
        latest != null &&
        latest.toMajor === record.toMajor &&
        Date.parse(latest.updatedAt) >= Date.parse(record.updatedAt);
      return this.viewOf(
        taken
          ? { ...record, state: 'handed-over', updateId: latest.updateId }
          : { ...record, state: 'failed', failure: 'updater-unavailable' },
      );
    }
    return this.viewOf(record);
  }

  private viewOf(record: PreparationRecord): PostgresUpgradePreparationView {
    const view: PostgresUpgradePreparationView = {
      idempotencyKey: record.idempotencyKey,
      toMajor: record.toMajor,
      // Asking the Updater is the last moment of the backup step for a device.
      state: record.state === 'handing-over' ? 'backing-up' : record.state,
      backup: record.backup,
      failure: record.failure,
      ...(record.diagnostic ? { diagnostic: record.diagnostic } : {}),
      updateId: record.updateId,
      updatedAt: record.updatedAt,
    };
    if (record.state === 'backing-up' && this.preparing !== record.idempotencyKey)
      return { ...view, state: 'failed', failure: 'backup-interrupted' };
    return view;
  }

  /**
   * Start or join the upgrade named by the key. Resolves with the Updater's operation
   * once it has the request, or with `null` while the snapshot is still being taken.
   * Requests run one at a time, so two devices cannot both start a snapshot.
   */
  request(input: PreparationRequest): Promise<{
    operation: UpdateOperation | null;
    preparation: PostgresUpgradePreparationView | null;
  }> {
    const work = this.queue.then(() => this.accept(input));
    this.queue = work.catch(() => undefined);
    return work;
  }

  private async accept(input: PreparationRequest): Promise<{
    operation: UpdateOperation | null;
    preparation: PostgresUpgradePreparationView | null;
  }> {
    if (this.preparing !== null) {
      if (this.preparing !== input.idempotencyKey) throw new PreparationInProgressError();
      return { operation: null, preparation: await this.status() };
    }
    const current = await this.read();
    // A repeated request for an upgrade already handed over joins it: the Updater
    // answers the same key with the same operation.
    // The same key for another major is a different request, not a retry of this one.
    const joined =
      current?.idempotencyKey === input.idempotencyKey && current.toMajor === input.toMajor
        ? current
        : null;
    let backup: PreparationBackup;
    // Cut off while handing over, the Updater may already run it: ask again, the key
    // makes that safe, and never take a second snapshot of a database it may be quiescing.
    // A snapshot just taken for this key stays on record when only the hand-over
    // failed; an older one is missing too much to call the upgrade backed.
    const capturedAt = joined?.backup === 'captured' ? (joined.capturedAt ?? null) : null;
    const fresh = capturedAt !== null && this.now() - Date.parse(capturedAt) <= FRESH_SNAPSHOT_MS;
    if (joined?.state === 'handed-over') backup = joined.backup ?? 'unavailable';
    else if (
      joined?.state === 'handing-over' &&
      joined.backup === 'captured' &&
      !fresh &&
      input.withoutBackup === false
    )
      // Its snapshot is too old to count, and this device promised its user a backup.
      throw new BackupUnavailableError();
    else if (joined?.state === 'handing-over')
      backup =
        joined.backup === 'captured' && !fresh ? 'skipped' : (joined.backup ?? 'unavailable');
    else if (input.withoutBackup === true) backup = fresh ? 'captured' : 'skipped';
    // Fails closed: a backup state that cannot be read never turns into an unbacked upgrade.
    else if (await this.options.backup?.takesPreUpdateSnapshots()) {
      // Checked before the snapshot, not by the Updater an hour later: a capture for a
      // major that is not offered would only push a useful pre-update snapshot out.
      if (this.options.offered !== undefined && !(await this.options.offered(input.toMajor)))
        throw new NotOfferedError();
      await this.capture(input);
      return { operation: null, preparation: await this.status() };
    }
    // The device promised a backup, and none would be taken: its user did not agree to that.
    else if (input.withoutBackup === false) throw new BackupUnavailableError();
    else backup = 'unavailable';
    const release = this.claim(input.idempotencyKey);
    let operation: UpdateOperation;
    try {
      operation = await this.askUpdater(
        input,
        backup,
        backup === 'captured' ? capturedAt : null,
        release,
      );
    } finally {
      release();
    }
    const record = this.record(input, 'handed-over', backup, null, operation.updateId);
    return { operation, preparation: this.viewOf(record) };
  }

  /**
   * Hand the request over, on file before and after. A record that cannot be written
   * never turns an upgrade the Updater took into a failed request.
   */
  private async askUpdater(
    input: PreparationRequest,
    backup: PreparationBackup,
    capturedAt: string | null,
    release: () => void,
  ): Promise<UpdateOperation> {
    await this.persist(this.record(input, 'handing-over', backup, null, null, capturedAt));
    let operation: UpdateOperation;
    try {
      operation = await this.handOver(input);
    } catch (error) {
      const failure = this.options.classify(error);
      // Released as the outcome becomes visible, so a device acting on it at once (going
      // on without a backup) is not told this key is still being prepared.
      release();
      await this.persist(this.record(input, 'failed', backup, failure, null, capturedAt));
      throw error;
    }
    release();
    await this.persist(
      this.record(input, 'handed-over', backup, null, operation.updateId, capturedAt),
    );
    return operation;
  }

  /** Only the Updater's own fields: it refuses anything else. */
  private handOver(input: PreparationRequest): Promise<UpdateOperation> {
    return this.options.handOver({ idempotencyKey: input.idempotencyKey, toMajor: input.toMajor });
  }

  /** Writes the record; a failure is logged, and the in-memory copy still answers. */
  private async persist(record: PreparationRecord): Promise<void> {
    try {
      await this.write(record);
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  /** Recorded before it starts, then run on its own: a snapshot takes minutes. */
  private async capture(input: PreparationRequest): Promise<void> {
    // Claimed before the record exists: a status read in between must not take it for
    // a backup that a restart cut off.
    const release = this.claim(input.idempotencyKey);
    // Like every other step: an unwritable data directory does not stop the upgrade,
    // the record then lives in this process only.
    await this.persist(this.record(input, 'backing-up', null, null, null));
    const settle = async (): Promise<void> => {
      try {
        await this.options.backup!.capturePreUpdate();
      } catch (error) {
        const diagnostic = diagnose(error, 'preparation');
        const interrupted = diagnostic.reason === 'interrupted';
        release();
        await this.persist({
          ...this.record(
            input,
            'failed',
            null,
            interrupted ? 'backup-interrupted' : 'backup-failed',
            null,
          ),
          diagnostic,
        });
        return;
      }
      const capturedAt = new Date(this.now()).toISOString();
      await this.askUpdater(input, 'captured', capturedAt, release).catch((error: unknown) =>
        this.options.onError?.(error),
      );
    };
    void settle()
      .catch((error: unknown) => this.options.onError?.(error))
      .finally(release);
  }

  /**
   * Take the one preparation slot. The release frees it only while this attempt still
   * holds it: an attempt released early, as its outcome became visible, must not later
   * free a slot that a newer request has taken since.
   */
  private claim(key: string): () => void {
    const attempt = ++this.attempts;
    this.preparing = key;
    return () => {
      if (this.attempts === attempt) this.preparing = null;
    };
  }

  private record(
    input: PreparationRequest,
    state: PreparationRecord['state'],
    backup: PreparationBackup | null,
    failure: PreparationFailure | null,
    updateId: string | null,
    capturedAt: string | null = null,
  ): PreparationRecord {
    return {
      format: 1,
      idempotencyKey: input.idempotencyKey,
      toMajor: input.toMajor,
      state,
      backup,
      failure,
      updateId,
      updatedAt: new Date(this.now()).toISOString(),
      capturedAt,
    };
  }

  private async read(): Promise<PreparationRecord | null> {
    // What this process wrote last is newest, even when writing it failed; the file
    // speaks only for a Server that ran before this one.
    const file = this.options.file;
    if (file === undefined || this.memory !== null) return this.memory;
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      // Like a damaged record: it only ever described an earlier attempt.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.options.onError?.(error);
      return null;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return null;
    }
    const parsed = recordSchema.safeParse(json);
    // A damaged record only ever described an earlier attempt; it never blocks a new one.
    if (!parsed.success) return null;
    const record = parsed.data;
    if (record.diagnostic?.reason === 'incomplete') {
      try {
        const bytes = await readBounded(file + '.git-check', 2048);
        const detail = z
          .object({
            idempotencyKey: z.literal(record.idempotencyKey),
            updatedAt: z.literal(record.updatedAt),
            toMajor: z.literal(record.toMajor),
            gitReason: gitFailure,
          })
          .strict()
          .parse(JSON.parse(bytes.toString()));
        record.diagnostic.gitReason = detail.gitReason;
      } catch {
        // Optional diagnostic detail cannot invalidate the upgrade gate.
      }
    }
    return record;
  }

  private async write(record: PreparationRecord): Promise<void> {
    this.memory = record;
    const file = this.options.file;
    if (file === undefined) return;
    await mkdir(dirname(file), { recursive: true });
    // Older servers strictly parse the format-1 diagnostic. Keep Git detail
    // separate and bound to this attempt, even if a write is interrupted.
    const { idempotencyKey, updatedAt, toMajor, diagnostic } = record;
    if (diagnostic?.gitReason) {
      const { gitReason, ...legacy } = diagnostic;
      await writeDurable(
        file + '.git-check',
        Buffer.from(JSON.stringify({ idempotencyKey, updatedAt, toMajor, gitReason })),
        false,
      ).catch((error) => this.options.onError?.(error));
      record = { ...record, diagnostic: legacy };
    }
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temp, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify(record));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, file);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }
}
