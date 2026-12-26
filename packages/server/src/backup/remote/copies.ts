import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import type { BackupTokenGrant, BackupTokenRefusal } from '../../uplink-backup-token.js';
import { readBounded, writeDurable } from '../repository.js';
import type { BackupState } from '../state.js';
import { RemoteBackupClient } from './client.js';
import { RemoteBackupError, objectIdSchema, remoteIdSchema } from './contract.js';
import { UnsealedUploadError } from './envelope.js';
import { RemoteSource, SnapshotGoneError } from './source.js';
import { filesDigest, uploadFiles, uploadSnapshot, type UploadProgress } from './upload.js';

const FIRST_RETRY_MS = 60_000;
const MAX_RETRY_MS = 60 * 60_000;
/** How often an unknown or refused entitlement is asked for again. */
const RECHECK_MS = 10 * 60_000;
const MAX_RESTARTS = 3;
/** How long a status waits for an answer about the subscription, once per recheck. */
const FIRST_ANSWER_MS = 3000;

/** What the app may show; never a message of the service or an exception text. */
const failureCodes = [
  'unreachable',
  'insecure-transport',
  'not-entitled',
  'quota-exceeded',
  'new-key-required',
  'not-post-quantum',
  'service-error',
  'local-error',
] as const;
type RemoteFailureCode = (typeof failureCodes)[number];

const time = z.number().int().nonnegative();
const stateSchema = z
  .object({
    format: z.literal(1),
    enabled: z.boolean(),
    /** False keeps only what the remote copy does not replace yet. */
    localHistory: z.boolean(),
    /** The last answer about the subscription, for a start while Uplink is offline. */
    granted: z.boolean(),
    generation: z.number().int().positive().nullable(),
    repositoryId: remoteIdSchema.nullable(),
    last: z
      .object({
        sequence: z.number().int().positive().safe(),
        entry: remoteIdSchema,
        committedAt: time,
        usedBytes: z.number().int().nonnegative().safe().nullable(),
        filesDigest: objectIdSchema,
      })
      .strict()
      .nullable(),
    failure: z
      .object({ code: z.enum(failureCodes), since: time })
      .strict()
      .nullable(),
  })
  .strict();
type State = z.infer<typeof stateSchema>;
const initial: State = {
  format: 1,
  enabled: false,
  localHistory: true,
  granted: false,
  generation: null,
  repositoryId: null,
  last: null,
  failure: null,
};

export interface RemoteBackupUplink {
  granted: () => boolean | undefined;
  /** `asked`: a person wants it now, so also a subscription key Uplink refused before. */
  check: (asked: boolean) => Promise<unknown>;
  token: (repositoryId: string) => Promise<BackupTokenGrant | BackupTokenRefusal>;
  /** A private CA, for tests. */
  ca?: string | Buffer;
}
export interface RemoteCopiesOptions {
  stateRoot: string;
  /** The pinned backup directory. */
  base: string;
  uplink: RemoteBackupUplink;
  current: () => Promise<BackupState | undefined>;
  /** Whether this generation's recovery key only ever travelled sealed (ADR 0041). */
  sealedKey: (state: BackupState) => Promise<boolean>;
  /** Whether a new recovery key would be a post-quantum one on this host. */
  supportsHybrid: () => Promise<boolean>;
  onError: (error: unknown) => void;
  now?: () => number;
}
/** Why Verity Backup cannot be switched on right now. */
export type RemoteBlocker = 'new-key-required' | 'server-update-required';
export interface RemoteStatus {
  enabled: boolean;
  /** Whether this server keeps its history, not just the newest and pre-update backups. */
  localHistory: boolean;
  blocked: RemoteBlocker | null;
  lastCopy: { at: number; usedBytes: number | null } | null;
  uploading: UploadProgress | null;
  failure: { code: RemoteFailureCode; since: number } | null;
}
export class RemoteSwitchError extends Error {
  constructor(readonly code: RemoteBlocker | 'not-entitled' | 'last-location') {
    super(`Backup location cannot be changed: ${code}`);
  }
}

/**
 * Keeps the newest complete backup in Verity Backup. It runs beside the backup service and
 * outside its lock: whatever happens here, a local capture neither waits nor fails.
 */
export class RemoteCopies {
  private state: State = initial;
  private readonly path: string;
  private readonly now: () => number;
  private active: { done: Promise<void>; abort: AbortController } | undefined;
  private wanted = false;
  /** Switching off is under way: nothing may start until it is saved. */
  private stopping = false;
  private switching: Promise<unknown> = Promise.resolve();
  private progress: UploadProgress | null = null;
  private failures = 0;
  private nextAttempt = 0;
  private checkedAt: number | undefined;
  private answer: Promise<void> | undefined;
  private closed = false;
  private tail: Promise<unknown> = Promise.resolve();

  private constructor(private readonly options: RemoteCopiesOptions) {
    this.path = join(options.stateRoot, 'remote-copies');
    this.now = options.now ?? Date.now;
  }
  static async open(options: RemoteCopiesOptions): Promise<RemoteCopies> {
    const copies = new RemoteCopies(options);
    try {
      copies.state = stateSchema.parse(
        JSON.parse((await readBounded(copies.path, 16384)).toString('utf8')),
      );
    } catch (error) {
      // Never fail the local backups over this: copying is then off until switched on again.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') options.onError(error);
    }
    return copies;
  }

  /** Undefined hides the location: the subscription does not include it, and never did. */
  async status(): Promise<RemoteStatus | undefined> {
    const before = this.checkedAt;
    let granted = this.granted();
    if (this.checkedAt !== before) this.answer = this.firstAnswer();
    // The setup screen asks only once: without the answer it would not offer the location.
    // Everyone asking meanwhile waits for the same answer, for example Settings behind it.
    if (!granted && !this.state.enabled && this.answer) {
      await this.answer;
      granted = this.granted();
    }
    if (!granted && !this.state.enabled) return undefined;
    const { enabled, localHistory, last, failure } = this.state;
    return {
      enabled,
      localHistory,
      blocked: await this.blocker(),
      lastCopy: last && { at: last.committedAt, usedBytes: last.usedBytes },
      uploading: this.progress && { ...this.progress },
      failure,
    };
  }

  /** Switching off stops uploads; the service keeps what it promised to keep. */
  setEnabled(enabled: boolean): Promise<void> {
    return this.change(() => this.applySwitch(enabled));
  }
  /** Without the remote copy this server is the only location, so it keeps its history. */
  setLocalHistory(localHistory: boolean): Promise<void> {
    return this.change(async () => {
      if (!localHistory && !this.state.enabled) throw new RemoteSwitchError('last-location');
      await this.save({ localHistory });
    });
  }
  /**
   * Local snapshots of this generation below this sequence are not needed: a newer one is
   * in the remote copy. Undefined keeps everything the normal retention keeps.
   */
  replacedBelow(keyGeneration: number): number | undefined {
    const { enabled, localHistory, generation, last } = this.state;
    if (localHistory || !enabled || !last || generation !== keyGeneration) return undefined;
    return last.sequence;
  }
  /** One change at a time: the last one asked for is the one that applies. */
  private change(apply: () => Promise<void>): Promise<void> {
    const change = this.switching.then(apply);
    this.switching = change.catch(() => undefined);
    return change;
  }
  private async applySwitch(enabled: boolean): Promise<void> {
    if (enabled) {
      if (!this.granted()) throw new RemoteSwitchError('not-entitled');
      const blocked = await this.blocker();
      if (blocked) throw new RemoteSwitchError(blocked);
    }
    // Stop first: off must mean off even when the change cannot be saved.
    this.stopping = !enabled;
    try {
      if (!enabled) {
        this.active?.abort.abort();
        await this.active?.done;
      }
      await this.save({ enabled, failure: null, ...(enabled ? {} : { localHistory: true }) });
    } finally {
      this.stopping = false;
    }
    if (enabled) this.retry();
  }
  retry(): void {
    this.failures = 0;
    this.nextAttempt = 0;
    this.trigger();
  }

  /** Someone asked: the subscription may have been renewed since Uplink refused it. */
  async retryNow(): Promise<void> {
    await this.options.uplink.check(true).catch(() => undefined);
    this.retry();
  }

  /** The key arrived in the clear: a running upload must not finish with it. */
  keyExposed(): void {
    if (!this.active) return;
    this.wanted = true;
    this.active.abort.abort();
  }

  /** After a capture, after a device revocation and from the timer; cheap when up to date. */
  trigger(): void {
    if (this.closed || this.stopping || !this.state.enabled) return;
    if (this.active) {
      this.wanted = true;
      return;
    }
    if (this.now() < this.nextAttempt) return;
    const abort = new AbortController();
    const done = this.run(abort.signal)
      .catch(this.options.onError)
      .finally(() => {
        this.active = undefined;
        this.progress = null;
        if (!this.wanted) return;
        this.wanted = false;
        this.trigger();
      });
    this.active = { done, abort };
  }
  /** For tests and shutdown: resolves once nothing is running. */
  async settled(): Promise<void> {
    while (this.active) await this.active.done;
  }
  async close(): Promise<void> {
    this.closed = true;
    await this.switching;
    this.active?.abort.abort();
    await this.settled();
    await this.tail;
  }

  /** From the check just started, or from a connection that is already being made. */
  private async firstAnswer(): Promise<void> {
    const deadline = performance.now() + FIRST_ANSWER_MS;
    while (this.options.uplink.granted() === undefined && performance.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 50));
    this.answer = undefined;
  }

  private granted(): boolean {
    const answer = this.options.uplink.granted();
    if (answer !== undefined && answer !== this.state.granted)
      void this.save({ granted: answer }).catch(this.options.onError);
    // Uplink connects on demand only, so nobody else asks for a feature granted later.
    if (
      answer !== true &&
      !this.closed &&
      (this.checkedAt === undefined || this.now() - this.checkedAt >= RECHECK_MS)
    ) {
      this.checkedAt = this.now();
      void this.options.uplink.check(false).catch(() => undefined);
    }
    return answer ?? this.state.granted;
  }

  private async blocker(): Promise<RemoteBlocker | null> {
    const current = await this.options.current();
    // Before setup nothing blocks: the key made there qualifies if the host supports it.
    if (current && (await this.keyReady(current))) return null;
    if (!(await this.options.supportsHybrid())) return 'server-update-required';
    return current ? 'new-key-required' : null;
  }
  private async keyReady(current: BackupState): Promise<boolean> {
    return current.host.recipient.startsWith('age1pq1') && (await this.options.sealedKey(current));
  }

  private async run(signal: AbortSignal): Promise<void> {
    try {
      await this.upload(signal);
      this.failures = 0;
      this.nextAttempt = 0;
      if (this.state.failure) await this.save({ failure: null });
    } catch (error) {
      if (signal.aborted) return;
      this.failures++;
      const code = failureCode(error);
      // Nothing changes these within minutes, and each attempt sends sealed blocks anew.
      const settled = ['quota-exceeded', 'not-entitled', 'not-post-quantum'].includes(code);
      this.nextAttempt =
        this.now() +
        (settled
          ? MAX_RETRY_MS
          : Math.min(FIRST_RETRY_MS * 2 ** Math.min(this.failures - 1, 10), MAX_RETRY_MS));
      if (code === 'local-error' || code === 'service-error') this.options.onError(error);
      const previous = this.state.failure;
      if (previous?.code !== code)
        await this.save({ failure: { code, since: previous?.since ?? this.now() } });
    }
  }

  private async upload(signal: AbortSignal): Promise<void> {
    try {
      await this.uploadNewest(signal);
    } catch (error) {
      if (!(error instanceof RemoteBackupError) || error.code !== 'foreign_repository') throw error;
      // The subscription changed. Its predecessor's copies stay with it; start anew once.
      await this.save({ repositoryId: null, last: null });
      await this.uploadNewest(signal);
    }
  }

  private async uploadNewest(signal: AbortSignal): Promise<void> {
    const current = await this.options.current();
    if (!current) return;
    if (!(await this.keyReady(current))) throw new Failure('new-key-required');
    const { host, keyGeneration, installationId, repositoryNumber } = current;
    if (this.state.generation !== keyGeneration || this.state.repositoryId === null)
      await this.save({
        generation: keyGeneration,
        repositoryId: randomBytes(16).toString('hex'),
        last: null,
      });
    const repositoryId = this.state.repositoryId!;
    const source = new RemoteSource(
      this.options.base,
      `${installationId}-r${String(repositoryNumber)}`,
      host,
    );
    const client = new RemoteBackupClient({
      repositoryId,
      ...(this.options.uplink.ca === undefined ? {} : { ca: this.options.uplink.ca }),
      grant: async (aborted) => {
        // The control connection has no way to cancel; switching off must not wait for it.
        const answer = await untilAborted(this.options.uplink.token(repositoryId), aborted).catch(
          (error: unknown) => {
            throw new RemoteBackupError('unreachable', { cause: error });
          },
        );
        if (typeof answer !== 'string') return answer;
        throw new RemoteBackupError(answer);
      },
    });
    const options = {
      client,
      source,
      host,
      signal,
      onProgress: (progress: UploadProgress) => {
        this.progress = progress;
      },
    };
    try {
      for (let restart = 0; ; restart++) {
        try {
          const snapshot = await source.newest(signal);
          // Nothing to copy yet; revocations belong to a snapshot.
          if (!snapshot) return;
          const { last } = this.state;
          const isNew = !last || last.sequence < snapshot.root.sequence;
          if (!isNew && filesDigest(await source.files()) === last.filesDigest) return;
          this.progress = { uploadedBytes: 0, totalBytes: null };
          const result = isNew
            ? await uploadSnapshot(snapshot, options)
            : await uploadFiles(options);
          const { usedBytes } = await client
            .repository(signal)
            .catch(() => ({ usedBytes: last?.usedBytes ?? null }));
          await this.save({
            last: {
              sequence: snapshot.root.sequence,
              entry: result.entry,
              // An update leaves the age of the copied backup as it was.
              committedAt: isNew ? Date.parse(result.committedAt) : last.committedAt,
              usedBytes,
              filesDigest: result.filesDigest,
            },
          });
          return;
        } catch (error) {
          const stale =
            error instanceof SnapshotGoneError ||
            (error instanceof RemoteBackupError &&
              (error.code === 'missing_objects' || error.code === 'conflict'));
          if (!stale || restart >= MAX_RESTARTS) throw error;
        }
      }
    } finally {
      client.close();
    }
  }

  /** A change that cannot be saved does not apply: memory and disk stay the same. */
  private save(change: Partial<State>): Promise<void> {
    const work = this.tail.then(async () => {
      const next = { ...this.state, ...change };
      await writeDurable(this.path, Buffer.from(JSON.stringify(next)), false);
      this.state = next;
    });
    this.tail = work.catch(() => undefined);
    return work;
  }
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error('Remote backup aborted'));
    // First, so that a late refusal is handled even when nobody waits for it.
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
  });
}

class Failure extends Error {
  constructor(readonly code: RemoteFailureCode) {
    super(code);
  }
}
function failureCode(error: unknown): RemoteFailureCode {
  if (error instanceof Failure) return error.code;
  if (error instanceof UnsealedUploadError) return 'not-post-quantum';
  if (!(error instanceof RemoteBackupError)) return 'local-error';
  switch (error.code) {
    case 'unreachable':
      return 'unreachable';
    case 'insecure_transport':
      return 'insecure-transport';
    case 'not_entitled':
      return 'not-entitled';
    case 'quota_exceeded':
      return 'quota-exceeded';
    case 'post_quantum_required':
      return 'not-post-quantum';
    default:
      return 'service-error';
  }
}
