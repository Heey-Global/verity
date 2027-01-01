import { GitDiagnostics } from './git-diagnostics.js';
import type { CompactProgress } from './compact-progress.js';
import { CaptureLog } from './capture-log.js';
import { IncompleteBackupError } from './capture-errors.js';
import {
  maintainBackupGenerations,
  registerBackupGeneration,
  readBackupGenerations,
} from './generation-maintenance.js';
import { PreUpdateFailure, recordFailure, type CaptureStage, type Attempt } from './diagnostics.js';
import { BackupOperationalAlerts, type BackupAlertNotifier } from './operational-alerts.js';
import { validateReadableIdentity } from './restore-identity.js';
import { lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { CompactStore } from './compact-store.js';
import { captureCompactInstallation } from './capture.js';
import type { BackupKind } from './format.js';
import { captureReserve, manualCapacity, sharesServerDisk } from './manual-capacity.js';
import { BackupDestination, BackupSpaceError } from './destination.js';
import { readCaptureInventory, UNASSIGNED_BACKUP_SCOPE } from './inventory.js';
import { backupHelperSupportsHybrid, requestBackupIdentity } from './identity-request.js';
import { backupLifecycle } from './lifecycle.js';
import { readBackupCapabilities } from './prerequisites.js';
import { BackupRepository, readBounded } from './repository.js';
import { withRepositoryLock } from './repository-lock.js';
import {
  BackupRevocationJournal,
  syncRevocationOutbox,
  type BackupRevocationOutboxStore,
} from './revocations.js';
import {
  BackupScheduler,
  settledUnlessAborted,
  DEFAULT_BACKUP_INTERVAL_MS,
  backupScheduleAlerts,
  nextAttemptAt,
  validateScheduleState,
} from './scheduler.js';
import { BackupSetup, type BackupKeyConfirmation, type BackupKeyOffer } from './setup.js';
import { ProbeTransportKeys, SealedKeyRecord } from './key-delivery.js';
import {
  RemoteCopies,
  RemoteSwitchError,
  type RemoteBackupUplink,
  type RemoteStatus,
} from './remote/copies.js';
import { confirmRecoveryKey } from './crypto.js';
import type { SealedRecoveryKey } from '@verity/secret-contracts';
import type { SafeKeyEscrowStatus, SafeKeyEscrowSync } from './safe-key-escrow.js';
import { BackupKeyReplacement, type ReplacementReason } from './key-replacement.js';
import { retireBackupIdentity } from './identity-request.js';
import { BackupStateStore, type BackupState } from './state.js';
import { BackupProbeJobs, probeVerificationAlerts, type ProbeJob } from './probe-jobs.js';
import { createProbeExecution, type ProbeRuntimeOptions } from './probe-runtime.js';

/** ADR 0025: the pre-update snapshot gets one hour, against six for a scheduled run. */
const PRE_UPDATE_TIMEOUT_MS = 60 * 60 * 1000;

/** Least time between escrow retries that the status starts. */
const ESCROW_RETRY_MS = 60_000;

interface BackupServiceStore extends BackupRevocationOutboxStore {
  setBackupJournaling(enabled: boolean): Promise<void>;
  subscribeBackupRevocations(listener: () => Promise<void>): () => void;
  backupGitRepositoryKey(projectId: string | null, path: string): Promise<string>;
}
export interface BackupServiceOptions {
  probe?: ProbeRuntimeOptions;
  root: string;
  pairing: string;
  identityRoot: string;
  destination: string;
  identityRequests: string;
  image: string;
  release: string;
  schema: string;
  architecture: 'amd64' | 'arm64';
  /** Must use the dedicated installer-provisioned read-only role. */
  connect: () => Promise<PoolClient>;
  store: BackupServiceStore;
  onError: (error: unknown) => void;
  /** Escrows the Safe master key for the recovery key (ADR 0035); absent without a Safe. */
  safeKeyEscrow?: SafeKeyEscrowSync | undefined;
  /** Remote copies through Uplink (ADR 0042); absent without an Uplink connection. */
  uplink?: RemoteBackupUplink | undefined;
}

/** Internal runtime composition. Routes remain gated until full fresh-host acceptance passes. */
export class BackupService {
  private compact: { generation: number; progress: CompactProgress } | undefined;
  private alerts!: BackupOperationalAlerts;
  private probes: BackupProbeJobs | undefined;
  private readonly setup: BackupSetup;
  private readonly replacementSetup: BackupSetup;
  private readonly replacement: BackupKeyReplacement;
  private readonly sealedKey: SealedKeyRecord;
  private readonly probeKeys = new ProbeTransportKeys();
  private remote: RemoteCopies | undefined;
  private readonly supportsHybrid: () => Promise<boolean>;
  private replacementReason: ReplacementReason | undefined;
  private readonly scheduler: BackupScheduler;
  private readonly shutdown = new AbortController();
  private active: Promise<unknown> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private closed = false;
  private lastEscrowRetry = 0;
  private sharedDisk: boolean | null = null;
  private preUpdateStarted: number | null = null;
  private healthActive: Promise<void> | undefined;
  private readonly unsubscribeRevocations: () => void;
  private revocationActive: Promise<void> | undefined;
  private revocationRequested = false;
  private constructor(
    private readonly options: BackupServiceOptions,
    private readonly state: BackupStateStore,
    private readonly destination: BackupDestination,
  ) {
    const configured = async () => (await state.load()) !== undefined;
    // Both the host helper and, when it escrows, the Safe must accept a hybrid recipient.
    const supportsHybrid = (this.supportsHybrid = async () =>
      (await backupHelperSupportsHybrid(options.identityRequests)) &&
      (options.safeKeyEscrow === undefined || (await options.safeKeyEscrow.acceptsHybrid())));
    this.setup = new BackupSetup(configured, Date.now, false, supportsHybrid);
    this.replacementSetup = new BackupSetup(configured, Date.now, true, supportsHybrid);
    this.replacement = new BackupKeyReplacement(state);
    this.sealedKey = new SealedKeyRecord(state.root);
    this.scheduler = new BackupScheduler({
      shutdown: this.shutdown.signal,
      load: async () => (await this.configured()).schedule,
      update: async (change) => {
        let attempt: Attempt | undefined;
        const updated = await state.update((current) => {
          const { attempt: result, ...schedule } = change(current.schedule);
          attempt = result;
          return { ...current, schedule };
        });
        if (attempt) await state.saveAttempt(updated, attempt).catch(options.onError);
        return updated.schedule;
      },
      capture: async (signal, onStage, kind, deadline, onGitCheck) => {
        await this.capture(signal, onStage, kind, deadline, onGitCheck);
        this.remote?.trigger();
      },
      maintain: () => this.maintain(),
      syncRevocations: () => this.syncRevocations(),
    });
    this.unsubscribeRevocations = options.store.subscribeBackupRevocations(() =>
      this.syncRevocations(),
    );
  }
  private async maintain(): Promise<void> {
    const current = await this.configured();
    try {
      const replacedBelow = this.remote?.replacedBelow(current.keyGeneration);
      // Asked again before every deletion: turning a switch back stops the run at once.
      const mayPrune = async () =>
        !(await this.configured()).schedule.paused &&
        (replacedBelow === undefined ||
          (this.remote?.replacedBelow(current.keyGeneration) ?? 0) >= replacedBelow);
      await maintainBackupGenerations(
        this.state.root,
        this.destination,
        current,
        Date.now(),
        mayPrune,
        replacedBelow,
      );
      await this.alerts.maintenanceFailed(false);
    } catch (error) {
      await this.alerts.maintenanceFailed(true);
      throw error;
    }
  }
  private syncRevocations(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.revocationRequested = true;
    if (this.revocationActive) return this.revocationActive;
    const work = Promise.resolve().then(async () => {
      while (this.revocationRequested && !this.closed) {
        this.revocationRequested = false;
        const current = await this.state.load();
        if (!current) return;
        await this.options.store.setBackupJournaling(true);
        await registerBackupGeneration(this.state.root, current);
        const journals: BackupRevocationJournal[] = [];
        const seen = new Set<number>();
        for (const generation of await readBackupGenerations(
          this.state.root,
          current.installationId,
        )) {
          if (generation.targetId !== current.targetId)
            throw new Error('Invalid backup generation');
          if (seen.has(generation.keyGeneration)) continue;
          seen.add(generation.keyGeneration);
          journals.push(
            new BackupRevocationJournal(
              this.destination,
              join(this.state.root, `key-${generation.keyGeneration}`),
              generation.installationId,
              generation.keyGeneration,
              generation.host,
            ),
          );
        }
        await syncRevocationOutbox(
          this.options.store,
          {
            queue: async (id, event) => {
              for (const journal of journals) if (!(await journal.queue(id, event))) return false;
              return true;
            },
          },
          this.shutdown.signal,
        );
        for (const journal of journals) await journal.flush();
        this.remote?.trigger();
      }
    });
    this.revocationActive = work;
    void work
      .finally(() => {
        if (this.revocationActive === work) this.revocationActive = undefined;
      })
      .catch(this.options.onError);
    return work;
  }
  static async open(options: BackupServiceOptions): Promise<BackupService | undefined> {
    const capabilities = await readBackupCapabilities({
      pairing: options.pairing,
      destination: options.destination,
      identityRequests: options.identityRequests,
    });
    if (!capabilities.available || !capabilities.installationId || !capabilities.targetId)
      return undefined;
    const state = new BackupStateStore(
      join(options.root, 'backup-state'),
      capabilities.installationId,
    );
    const current = await state.load();
    if (current && current.targetId !== capabilities.targetId)
      throw new Error('Configured backup destination changed');
    const destination = await BackupDestination.open(options.destination, capabilities.targetId);
    const service = new BackupService(options, state, destination);
    try {
      service.sharedDisk = await sharesServerDisk(destination, options.root).catch(() => null);
      service.alerts = await BackupOperationalAlerts.open(state.root);
      if (options.uplink)
        service.remote = await RemoteCopies.open({
          stateRoot: state.root,
          base: destination.pinnedPath() + '/.',
          uplink: options.uplink,
          current: () => state.load(),
          sealedKey: (current) => service.sealedKey.covers(current),
          supportsHybrid: service.supportsHybrid,
          onError: options.onError,
        });
      if (current) await service.run(() => service.resumeReplacement());
      if (current) await registerBackupGeneration(state.root, current);
      // The Safe may start after the Server; the next capture retries a failed escrow.
      if (current) void service.escrowSafeKey().catch(options.onError);
      const probe = options.probe;
      if (probe)
        service.probes = await service.run(() =>
          BackupProbeJobs.open({
            root: state.root,
            installationId: state.installationId,
            exclusive: (action) => service.run(action),
            ...createProbeExecution(
              {
                ...probe,
                compactGeneration: async (signal) => {
                  const current = await service.configured();
                  const store = service.compactStore(current);
                  return (await store.hasComplete(signal)) ? current.repositoryNumber : undefined;
                },
              },
              state.root,
              async () => {
                await service.configured();
                await destination.assertPresent();
                return destination.pinnedPath() + '/.';
              },
              options.architecture,
            ),
            verified: async (result) => {
              const verified = await state.update((current) => ({
                ...current,
                lastProbe: {
                  ...(result.format === 2 ? { format: result.format } : {}),
                  repository: result.repository,
                  sequence: result.sequence,
                  finishedAt: Date.now(),
                },
              }));
              if (result.capturedAt !== undefined)
                await state.saveProbeTime(verified, result.capturedAt).catch(options.onError);
            },
          }),
        );
      return service;
    } catch (error) {
      await service.close();
      throw error;
    }
  }
  private async configured(): Promise<BackupState> {
    const current = await this.state.load();
    if (!current) throw new Error('Backups are not configured');
    if (current.targetId !== this.destination.targetId) throw new Error('Backup target mismatch');
    return current;
  }
  private compactStore(current: BackupState) {
    if (current.keyGeneration !== current.repositoryNumber)
      throw new Error('Invalid compact generation');
    return new CompactStore(
      this.destination.pinnedPath() + '/.',
      this.state.root,
      this.repository(current).name,
      current.host,
    );
  }
  private repository(current: BackupState): BackupRepository {
    return new BackupRepository(
      this.destination.path,
      this.state.root,
      `${current.installationId}-r${current.repositoryNumber}`,
      current.host,
      this.destination,
    );
  }
  private run<T>(action: () => T | Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Backup service is closed'));
    if (this.active) return Promise.reject(new Error('Backup operation is already in progress'));
    const work = Promise.resolve().then(async () => {
      await mkdir(this.state.root, { recursive: true, mode: 0o700 });
      return withRepositoryLock(join(this.state.root, 'operation.lock'), async () => action());
    });
    this.active = work;
    void work
      .finally(() => {
        if (this.active === work) this.active = undefined;
      })
      .catch(() => undefined);
    return work;
  }
  beginSetup(): Promise<{ id: string; recoveryKey: string; expiresAt: number }>;
  beginSetup(sealTo: string | undefined): Promise<BackupKeyOffer>;
  async beginSetup(sealTo?: string): Promise<BackupKeyOffer> {
    return this.run(() => this.setup.begin(sealTo));
  }
  async cancelSetup(): Promise<void> {
    return this.run(() => {
      this.setup.cancel();
    });
  }
  async confirmSetup(id: string, confirmation: BackupKeyConfirmation): Promise<void> {
    if (typeof confirmation === 'string') await this.exposeKey(confirmation);
    return this.run(() =>
      this.setup.confirm(id, confirmation, async (host, sealed) => {
        await mkdir(this.state.root, { recursive: true, mode: 0o700 });
        await withRepositoryLock(join(this.state.root, 'setup.lock'), async () => {
          if (await this.state.load()) throw new Error('Backups are already configured');
          await this.destination.assertWritable();
          let repositoryNumber = 1;
          // Failed setup may have published a header. Never reuse that repository or key generation.
          while (repositoryNumber <= 999999999) {
            try {
              await lstat(
                this.destination.repositoryPath(
                  `${this.state.installationId}-r${repositoryNumber}`,
                ),
              );
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
              throw error;
            }
            repositoryNumber++;
          }
          if (repositoryNumber > 999999999) throw new Error('Backup repository number exhausted');
          const current: BackupState = {
            format: 1,
            installationId: this.state.installationId,
            targetId: this.destination.targetId,
            keyGeneration: repositoryNumber,
            repositoryNumber,
            confirmedAt: Date.now(),
            host,
            lastProbe: null,
            schedule: {
              intervalMs: DEFAULT_BACKUP_INTERVAL_MS,
              paused: false,
              lastSuccess: null,
              lastAttempt: null,
              failures: 0,
            },
          };
          // Reserve the repository before requesting CA material. A crash leaves an orphan, never configured state.
          await this.repository(current).initialize();
          await registerBackupGeneration(this.state.root, current);
          await this.identity(current, this.shutdown.signal);
          await this.sealedKey.settle(current, sealed());
          await this.state.create(current);
          // From here on exposeKey finds the state; this covers the time before.
          if (!sealed()) await this.sealedKey.revoke(current);
          await this.options.store.setBackupJournaling(true);
        });
        this.escrowSafeKeyAfterCommit();
      }),
    );
  }
  /** After a committed setup or replacement: runs on its own, so a slow Safe neither
   *  delays the confirmation nor turns its success into an error. */
  private escrowSafeKeyAfterCommit(): void {
    void this.escrowSafeKey().catch(this.options.onError);
  }
  /** Brings the escrow of the Safe master key in line with the current recovery key. */
  private async escrowSafeKey(): Promise<void> {
    const current = await this.state.load();
    if (current)
      await this.options.safeKeyEscrow?.sync(current.host.recipient, current.keyGeneration);
  }
  beginKeyReplacement(
    reason: ReplacementReason,
  ): Promise<{ id: string; recoveryKey: string; expiresAt: number }>;
  beginKeyReplacement(
    reason: ReplacementReason,
    sealTo: string | undefined,
  ): Promise<BackupKeyOffer>;
  async beginKeyReplacement(reason: ReplacementReason, sealTo?: string): Promise<BackupKeyOffer> {
    return this.run(async () => {
      if (reason !== 'lost' && reason !== 'exposed') throw new Error('Invalid replacement reason');
      const pending = await this.replacement.load();
      if (pending && !pending.complete) throw new Error('Confirmed replacement requires retry');
      const candidate = await this.replacementSetup.begin(sealTo);
      this.replacementReason = reason;
      return candidate;
    });
  }
  async cancelKeyReplacement(): Promise<void> {
    return this.run(async () => {
      const pending = await this.replacement.load();
      if (pending && !pending.complete)
        throw new Error('Confirmed replacement cannot be cancelled');
      this.replacementSetup.cancel();
      this.replacementReason = undefined;
    });
  }
  async confirmKeyReplacement(id: string, confirmation: BackupKeyConfirmation): Promise<void> {
    if (typeof confirmation === 'string') await this.exposeKey(confirmation);
    return this.run(async () => {
      const pending = await this.replacement.load();
      if (pending?.id === id) {
        await this.resumeReplacement();
        this.escrowSafeKeyAfterCommit();
        return;
      }
      if (pending && !pending.complete) throw new Error('Confirmed replacement requires retry');
      await this.replacementSetup.confirm(id, confirmation, async (host, sealed) => {
        const previous = await this.configured();
        if (!this.replacementReason) throw new Error('Replacement reason missing');
        await this.destination.assertWritable();
        let number = Math.max(previous.repositoryNumber, previous.keyGeneration) + 1;
        for (; number <= 999999999; number++) {
          try {
            await lstat(this.destination.repositoryPath(`${previous.installationId}-r${number}`));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
            throw error;
          }
        }
        if (number > 999999999) throw new Error('Backup repository number exhausted');
        const next: BackupState = {
          ...previous,
          host,
          repositoryNumber: number,
          keyGeneration: number,
          confirmedAt: Date.now(),
          lastProbe: null,
          schedule: {
            ...previous.schedule,
            lastSuccess: null,
            lastAttempt: null,
            failures: 0,
          },
        };
        await this.sealedKey.settle(next, sealed());
        await this.replacement.save({
          format: 1,
          id,
          reason: this.replacementReason,
          previous,
          next,
          complete: false,
        });
        if (!sealed()) await this.sealedKey.revoke(next);
        await this.resumeReplacement();
      });
      this.escrowSafeKeyAfterCommit();
    });
  }
  private async resumeReplacement(): Promise<void> {
    const replaced = await this.replacement.resume({
      retire: async (journal) => {
        // Whoever holds the exposed key could read a copy that a running upload completes.
        await this.sealedKey.revoke(journal.previous);
        this.remote?.keyExposed();
        await retireBackupIdentity({
          requestRoot: this.options.identityRequests,
          destination: this.destination,
          installationId: journal.previous.installationId,
          retiredGeneration: journal.previous.keyGeneration,
          keyGeneration: journal.next.keyGeneration,
          recipient: journal.next.host.recipient,
          signal: this.shutdown.signal,
        });
      },
      publish: async (next) => {
        await this.repository(next).initialize(true);
        await registerBackupGeneration(this.state.root, next);
        await this.identity(next, this.shutdown.signal);
      },
    });
    // A remote copy waiting for this key must not sit out the delay of its last failure.
    if (replaced) this.remote?.retry();
  }
  private async identity(current: BackupState, signal: AbortSignal): Promise<string> {
    return requestBackupIdentity({
      requestRoot: this.options.identityRequests,
      destination: this.destination,
      installationId: current.installationId,
      keyGeneration: current.keyGeneration,
      recipient: current.host.recipient,
      certificate: await readBounded(
        join(this.options.identityRoot, 'tls-ca-cert.pem'),
        1024 * 1024,
      ),
      signal,
    });
  }
  private async capture(
    signal: AbortSignal,
    reportStage: (stage: CaptureStage) => void,
    kind: BackupKind,
    deadline: number,
    onGitCheck: GitDiagnostics['observe'],
  ): Promise<void> {
    // A queued pre-update request can predate the preceding run’s estimate.
    this.alerts.beginCapture();
    await this.resumeReplacement();
    // Before the database is read, so the snapshot holds the escrow of the current key.
    await this.escrowSafeKey();
    const current = await this.configured();
    const combined = AbortSignal.any([signal, this.shutdown.signal]);
    this.compact = undefined;
    const log = new CaptureLog(kind, () => this.compact?.progress);
    const onStage = (stage: CaptureStage): void => {
      reportStage(stage);
      log.stage(stage);
    };
    try {
      await this.captureStages(current, combined, onStage, kind, deadline, onGitCheck);
      log.end('complete');
    } catch (error) {
      log.end(
        combined.aborted
          ? 'interrupted'
          : error instanceof IncompleteBackupError
            ? 'incomplete'
            : 'failed',
      );
      throw error;
    }
  }
  private async captureStages(
    current: BackupState,
    combined: AbortSignal,
    onStage: (stage: CaptureStage) => void,
    kind: BackupKind,
    deadline: number,
    onGitCheck: GitDiagnostics['observe'],
  ): Promise<void> {
    onStage('identity');
    const caCiphertext = await this.identity(current, combined);
    onStage('staging');
    const repository = this.repository(current);
    await captureCompactInstallation(
      {
        deadline,
        onStage,
        onGitCheck,
        onCompact: (progress) => {
          this.compact = { generation: current.keyGeneration, progress };
        },
        root: this.options.root,
        identityRoot: this.options.identityRoot,
        caCiphertext,
        installationId: current.installationId,
        keyGeneration: current.keyGeneration,
        image: this.options.image,
        release: this.options.release,
        schema: this.options.schema,
        architecture: this.options.architecture,
        kind,
        onEstimate: (bytes) => this.alerts.estimate(bytes),
        connect: this.options.connect,
        repository,
        lifecycle: backupLifecycle,
        destination: this.destination,
        inventory: (client, compact) =>
          readCaptureInventory(client, this.options.root, this.options.schema, compact),
        repoKey: (projectId, path) =>
          this.options.store.backupGitRepositoryKey(
            projectId === UNASSIGNED_BACKUP_SCOPE ? null : projectId,
            path,
          ),
        signal: combined,
      },
      { store: this.compactStore(current), sequence: await repository.reserveSequence() },
    );
  }
  /** Whether an update would be preceded by a snapshot: backups are set up and running. */
  async takesPreUpdateSnapshots(): Promise<boolean> {
    const current = await this.state.load();
    return current !== undefined && !current.schedule.paused;
  }
  /**
   * Capture one `pre-update` snapshot now (ADR 0025), resolving once it is committed.
   *
   * A scheduled capture, probe or setup step that is already running is waited for, never
   * run beside: both hold the repository lock, and the second would only fail. The wait
   * counts against the same one-hour limit, so a stuck scheduled run cannot hold an
   * update for its own six hours.
   */
  async capturePreUpdate(signal?: AbortSignal): Promise<void> {
    if (this.closed) throw new Error('Backup service is closed');
    const deadline = performance.now() + PRE_UPDATE_TIMEOUT_MS;
    const limit = AbortSignal.timeout(PRE_UPDATE_TIMEOUT_MS);
    // The Server shutting down ends the wait too, not only the capture.
    const combined = AbortSignal.any([limit, this.shutdown.signal, ...(signal ? [signal] : [])]);
    // Reported as capturing from the request on, also while it waits for a scheduled run.
    const startedAt = Date.now();
    let stage: CaptureStage = 'waiting';
    const git = new GitDiagnostics();
    this.preUpdateStarted = startedAt;
    try {
      // No await between the last check of `active` and `run`, which claims it.
      for (let busy = this.active; busy !== undefined; busy = this.active) {
        await settledUnlessAborted(busy, combined);
      }
      combined.throwIfAborted();
      await this.run(async () => {
        try {
          // No abort check after this: a snapshot that committed as the limit ran out is
          // still a snapshot, and reporting it failed would push toward an unbacked upgrade.
          stage = 'preparation';
          await this.capture(
            combined,
            (value) => {
              stage = value;
            },
            'pre-update',
            deadline,
            git.observe,
          );
        } catch (error) {
          const failure = recordFailure('pre-update', startedAt, error, stage, combined, git);
          const pending =
            failure.reason === 'incomplete'
              ? this.state.update((current) => ({
                  ...current,
                  schedule: {
                    ...current.schedule,
                    lastAttempt: startedAt,
                    failures: Math.min(1000000, current.schedule.failures + 1),
                  },
                }))
              : this.configured();
          await pending
            .then((current) =>
              this.state.saveAttempt(current, { startedAt, failure, ...git.details() }),
            )
            .catch(this.options.onError);
          throw new PreUpdateFailure(failure, error);
        } finally {
          this.preUpdateStarted = null;
        }
        this.remote?.trigger();
        // A committed snapshot is a committed snapshot: it settles staleness and failure
        // alerts exactly as a scheduled one does. Bookkeeping that fails afterwards is
        // logged, never reported as a failed snapshot.
        try {
          const finished = await this.state.update((current) => ({
            ...current,
            schedule: {
              ...current.schedule,
              lastSuccess: Date.now(),
              failures: 0,
            },
          }));
          await this.state
            .saveAttempt(finished, { startedAt, failure: null, ...git.details() })
            .catch(this.options.onError);
          // Retention keeps the last two pre-update snapshots.
          if (!finished.schedule.paused) await this.maintain();
        } catch (error) {
          this.options.onError(error);
        }
      });
    } catch (error) {
      if (error instanceof PreUpdateFailure) throw error;
      throw new PreUpdateFailure(
        recordFailure('pre-update', startedAt, error, stage, combined),
        error,
      );
    } finally {
      this.preUpdateStarted = null;
    }
  }
  /**
   * An app from before ADR 0041 just sent this key in the clear. Called before taking the
   * operation lock: a busy service refuses the request, but the key was sent all the same.
   */
  private async exposeKey(recoveryKey: string): Promise<void> {
    this.setup.expose(recoveryKey);
    this.replacementSetup.expose(recoveryKey);
    const pending = await this.replacement.load();
    for (const state of [
      await this.state.load(),
      pending && !pending.complete ? pending.next : undefined,
    ])
      if (
        state &&
        (await this.sealedKey.covers(state)) &&
        (await confirmRecoveryKey(recoveryKey, state.host).then(
          () => true,
          () => false,
        ))
      ) {
        await this.sealedKey.revoke(state);
        this.remote?.keyExposed();
      }
  }
  async startProbe(recoveryKey: string): Promise<ProbeJob> {
    await this.exposeKey(recoveryKey);
    if (this.closed || !this.probes) throw new Error('Restore probe unavailable');
    return this.probes.start(recoveryKey);
  }
  createProbeKey(): { id: string; publicKey: string; expiresAt: number } {
    if (this.closed || !this.probes) throw new Error('Restore probe unavailable');
    return this.probeKeys.create();
  }
  async startSealedProbe(keyId: string, sealed: SealedRecoveryKey): Promise<ProbeJob> {
    if (this.closed || !this.probes) throw new Error('Restore probe unavailable');
    return this.probes.start(this.probeKeys.open(keyId, sealed));
  }
  probeStatus(id: string): ProbeJob | null {
    return this.probes?.status(id) ?? null;
  }
  async cancelProbe(id: string): Promise<ProbeJob> {
    if (this.closed || !this.probes) throw new Error('Restore probe unavailable');
    return this.probes.cancel(id);
  }
  /** Keep the operation lock through completion, but acknowledge the durable reservation. */
  async startManual(): Promise<number | 'busy' | 'unconfigured' | 'space'> {
    if (this.active || this.preUpdateStarted !== null) return 'busy';
    return new Promise((resolve, reject) => {
      const work = this.run(async () => {
        if (!(await this.state.load())) return resolve('unconfigured');
        const capacity = await manualCapacity(this.destination, this.sharedDisk, this.alerts);
        if (capacity.blocked) return resolve('space');
        this.shutdown.signal.throwIfAborted();
        await this.runScheduled(resolve);
      });
      void work.catch((error: unknown) => {
        reject(error instanceof Error ? error : new Error('Backup start failed'));
        this.options.onError(error);
      });
    });
  }
  private async runScheduled(manual?: (startedAt: number) => void): Promise<void> {
    try {
      await this.resumeReplacement();
      await this.scheduler.tick(manual);
    } finally {
      await this.health();
    }
  }
  async tick(): Promise<void> {
    if (!(await this.state.load())) return;
    return this.run(() => this.runScheduled());
  }
  start(): void {
    if (this.closed) throw new Error('Backup service is closed');
    if (this.timer) return;
    const tick = (): void => {
      this.remote?.trigger();
      if (!this.active) void this.tick().catch(this.options.onError);
      else if (!this.closed) void this.health().catch(this.options.onError);
    };
    this.timer = setInterval(tick, 30000);
    this.timer.unref();
    tick();
  }
  async status(): Promise<{
    configured: boolean;
    paused?: boolean;
    intervalMs?: number;
    compact?: ReturnType<CompactProgress['read']>;
    lastSuccess?: number | null;
    attempt?: Attempt | undefined;
    capturing?: boolean;
    manual?: Awaited<ReturnType<typeof manualCapacity>> & {
      startedAt: number | null;
      nextAttemptAt: number | null;
    };
    keyGeneration?: number;
    /** The current recovery key only ever travelled sealed (ADR 0041). */
    sealedKey?: boolean;
    lastProbe?: Awaited<ReturnType<BackupStateStore['probeDetails']>>;
    probe?: ProbeJob | null;
    secretsKey?: SafeKeyEscrowStatus;
    /** Verity Backup; absent while the subscription does not include it. */
    remote?: RemoteStatus;
    alerts: string[];
  }> {
    // Keep an overlapping run visible for this poll if it finishes while reading
    // state. The next idle poll will read its committed schedule and diagnostics.
    const observedStart = this.scheduler.startedAt ?? this.preUpdateStarted;
    const current = await this.state.load();
    const attempt =
      current && observedStart === null ? await this.state.loadAttempt(current) : undefined;
    const capacity = await manualCapacity(
      this.destination,
      this.sharedDisk,
      this.alerts,
      Math.max(observedStart ?? 0, attempt?.startedAt ?? 0, current?.schedule.lastAttempt ?? 0),
    );
    // The escrow's records must not take the whole backup status down with them.
    const secretsKey = current
      ? await this.options.safeKeyEscrow
          ?.status(current.host.recipient, current.keyGeneration)
          .catch((error: unknown) => {
            this.options.onError(error);
            return undefined;
          })
      : undefined;
    // The Safe may come up, gain its master key, or have its pin reset on the host after
    // the last attempt, and paused backups run no capture to retry.
    if (current && secretsKey?.current !== true && !this.closed) {
      const now = Date.now();
      if (now - this.lastEscrowRetry >= ESCROW_RETRY_MS) {
        this.lastEscrowRetry = now;
        void this.escrowSafeKey().catch(this.options.onError);
      }
    }
    const startedAt = this.scheduler.startedAt ?? this.preUpdateStarted ?? observedStart;
    const remote = await this.remote?.status();
    return current
      ? {
          ...(remote === undefined ? {} : { remote }),
          ...(secretsKey === undefined ? {} : { secretsKey }),
          configured: true,
          ...(this.compact?.generation === current.keyGeneration
            ? { compact: this.compact.progress.read() }
            : {}),
          manual: {
            ...capacity,
            startedAt,
            nextAttemptAt: nextAttemptAt(current.schedule),
          },
          paused: current.schedule.paused,
          intervalMs: current.schedule.intervalMs,
          lastSuccess: current.schedule.lastSuccess,
          attempt: startedAt === null ? attempt : undefined,
          capturing: startedAt !== null,
          keyGeneration: current.keyGeneration,
          sealedKey: await this.sealedKey.covers(current),
          lastProbe: await this.state.probeDetails(current),
          probe: this.probes?.status() ?? null,
          alerts: [
            ...backupScheduleAlerts(
              { ...current.schedule, attempt },
              Date.now(),
              current.confirmedAt,
              this.alerts.status().includes('incomplete-backup'),
            ),
            ...probeVerificationAlerts(current.confirmedAt, current.lastProbe, Date.now()),
            ...this.alerts
              .status()
              .filter(
                (code) =>
                  ![
                    'incomplete-backup',
                    'stale-backup',
                    'consecutive-failures',
                    'probe-overdue',
                  ].includes(code),
              ),
            ...(secretsKey?.current === false
              ? [secretsKey.refused ? 'secrets-key-escrow-refused' : 'secrets-key-not-escrowed']
              : []),
          ],
        }
      : { configured: false, ...(remote === undefined ? {} : { remote }), alerts: [] };
  }

  async setLocalHistory(localHistory: boolean): Promise<void> {
    if (this.closed || !this.remote) throw new RemoteSwitchError('last-location');
    await this.remote.setLocalHistory(localHistory);
  }
  async setRemoteEnabled(enabled: boolean): Promise<void> {
    if (this.closed || !this.remote) throw new RemoteSwitchError('not-entitled');
    await this.remote.setEnabled(enabled);
  }
  retryRemote(): void {
    void this.remote?.retryNow().catch(this.options.onError);
  }
  setAlertNotifier(notify: BackupAlertNotifier): void {
    this.alerts.setNotifier(notify);
  }
  private health(): Promise<void> {
    if (this.healthActive) return this.healthActive;
    const work = this.refreshAlerts();
    this.healthActive = work;
    void work
      .finally(() => {
        if (this.healthActive === work) this.healthActive = undefined;
      })
      .catch(() => undefined);
    return work;
  }
  private async refreshAlerts(): Promise<void> {
    const current = await this.configured();
    const attempt = await this.state.loadAttempt(current);
    const codes = [
      ...backupScheduleAlerts(
        { ...current.schedule, attempt },
        Date.now(),
        current.confirmedAt,
        this.alerts.status().includes('incomplete-backup'),
      ),
      ...probeVerificationAlerts(current.confirmedAt, current.lastProbe, Date.now()),
    ];
    let present = true;
    try {
      await this.destination.assertPresent();
    } catch {
      present = false;
      codes.push('destination-unavailable');
    }
    if (present) {
      try {
        const required = this.alerts.currentEstimate(
          Math.max(attempt?.startedAt ?? 0, current.schedule.lastAttempt ?? 0),
        )
          ? this.alerts.requiredBytes()
          : 0n;
        const capacity = await this.destination.assertWritable(required);
        if (
          capacity.nearlyFull ||
          capacity.availableBytes < required + captureReserve(capacity, this.sharedDisk)
        )
          codes.push('insufficient-space');
        await this.destination.checkWritable();
      } catch (error) {
        codes.push(
          error instanceof BackupSpaceError ? 'insufficient-space' : 'destination-unwritable',
        );
      }
    }
    try {
      const files = new Map<string, Buffer>();
      for (const name of [
        'deployment-id',
        'pairing-identity.pem',
        'tls-key.pem',
        'tls-cert.pem',
        'tls-ca-cert.pem',
      ])
        files.set(name, await readBounded(join(this.options.identityRoot, name), 1024 * 1024));
      validateReadableIdentity(files);
    } catch {
      codes.push('identity-unreadable');
    }
    await this.alerts.refresh(codes);
  }
  async setPaused(paused: boolean): Promise<void> {
    await this.setPolicy({ paused });
  }
  async setPolicy(policy: { paused?: boolean; intervalMs?: number }): Promise<void> {
    if (this.closed) throw new Error('Backup service is closed');
    await this.state.update((current) => {
      const schedule = { ...current.schedule, ...policy };
      validateScheduleState(schedule);
      return { ...current, schedule };
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.unsubscribeRevocations();
    if (this.timer) clearInterval(this.timer);
    this.shutdown.abort();
    this.probes?.abort();
    this.probeKeys.clear();
    // Before the destination closes: an upload reads from its pinned directory.
    await this.remote?.close().catch(this.options.onError);
    try {
      await Promise.allSettled([this.active, this.revocationActive, this.healthActive]);
    } finally {
      this.setup.cancel();
      this.replacementSetup.cancel();
      await this.destination.close();
    }
  }
}
