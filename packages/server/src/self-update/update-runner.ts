import { mkdir, readdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fenceRecovery, canRecoverCandidate, recoverObservation } from './recover-observation.js';
import { recoverRetirement, refreshRetirementFence } from './retirement.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { DockerError, type DockerClient } from '../docker.js';
import {
  createManagedProbe,
  dockerStandbyPromotion,
  type DockerStandbyPromotionOptions,
  type StandbyPromotionDocker,
} from './docker-in-place-cutover.js';
import {
  dockerUpdatePreparation,
  generationOperationId,
  type UpdatePreparationDocker,
} from './docker-update-preparation.js';
import {
  MANAGED_SERVER_NAME,
  MANAGED_DEPLOYMENT_LABEL,
  MANAGED_ROLE_LABEL,
  reconcileManagedServer,
  specImageEnvironment,
  type ManagedServerReconcileResult,
  type ManagedServerReconcileVerdict,
} from './managed-server-owner.js';
import { resumeUpdateCutover } from './update-cutover.js';
import {
  archivedIncumbent,
  rollbackTargetPrefix,
  replaceRecoveredServer,
  advanceCompanionReconciliation,
  failUpdate,
  readUpdateJournal,
  withUpdateJournalLease,
  type PreparationPhase,
  type UpdateJournal,
  type UpdatePhase,
} from './update-journal.js';
import { isTerminalOperationState, projectUpdateOperation } from './update-operation.js';
import { resumeUpdatePreparation } from './update-preparation.js';
import {
  classifyUpdateError,
  clearUpdateAttempt,
  readUpdateAttempt,
  writeUpdateAttempt,
} from './update-attempt.js';
import { openActivationGate } from './activation-gate.js';
import {
  MANAGED_GATEWAY_CONTROL_SOCKET,
  waitForManagedGatewayStatus,
  readManagedGatewayStatus,
  enterManagedGatewayMaintenance,
  leaveManagedGatewayMaintenance,
  switchManagedGatewayBackend,
} from './managed-gateway-control.js';
import { readManagedDeployment } from './managed-deployment.js';
import { reconcileManagedControlPlaneRunner } from './managed-control-plane-runner.js';
import { reconcileManagedCompanions } from './managed-companion-reconcile.js';

/**
 * The Updater's execution loop (ADR 0008 D3/D7 standby promotion).
 *
 * The control boundary (`updater-status.ts`) only writes durable intent: it
 * journals an accepted request and hands back a 202. Everything that touches
 * Docker happens here, driven entirely by what the journal says — so a request,
 * a crash, and an Updater restart all enter through the same door and reach the
 * same place.
 */

const SERVER_VERSION_ENV = 'VERITY_SERVER_VERSION';
const DEV_VERSION = '0.0.0-dev';
const OFFICIAL_DIGEST = /^ghcr\.io\/heey-global\/verity\/verity-server@sha256:[a-f0-9]{64}$/;

/** Phases whose failure can still be recorded on the journal; from `standby`
 *  onwards preparation has already succeeded and the operation is resumable. */
const FAILABLE: readonly UpdatePhase[] = ['requested', 'pulling', 'verifying-image', 'preflight'];

const PREPARING: readonly UpdatePhase[] = [...FAILABLE, 'creating-standby'];
const RESUME_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;
/** At most one operator-requested run per this interval; each run already
 *  makes several attempts, so a faster cadence only adds registry load. */
const RETRY_NOW_INTERVAL_MS = 60_000;
const MAX_DEFERRED_RETRY_MS = 5 * 60_000;

function isFailablePhase(
  phase: UpdatePhase,
): phase is 'requested' | 'pulling' | 'verifying-image' | 'preflight' {
  return FAILABLE.includes(phase);
}

function isPreparingPhase(
  phase: UpdatePhase,
): phase is Exclude<PreparationPhase, 'failed' | 'standby'> {
  return PREPARING.includes(phase);
}

const describe = (error: unknown): string => {
  if (error instanceof DockerError) {
    const context = [
      `kind=${error.kind}`,
      ...(error.id === undefined ? [] : [`container=${error.id}`]),
      ...(error.status === undefined ? [] : [`status=${String(error.status)}`]),
    ];
    return `${error.message} (${context.join(', ')})`;
  }
  return error instanceof Error ? error.message : String(error);
};

const defaultLog = (message: string): void => {
  console.log(`[self-update] ${message}`);
};

/**
 * What the Updater can attest to about a target image on its own.
 *
 * ADR 0008 D4 asks both sides to verify a release independently. The Server does
 * the full check — it fetches the signed channel document and verifies the
 * Sigstore bundle before it ever asks for a digest. The Updater cannot repeat
 * that: it runs with `network_mode: none` precisely because it holds the Docker
 * socket, so it can reach neither the registry nor a TUF root, and handing it a
 * network to re-verify a signature would trade a containment property for a
 * redundant one.
 *
 * What remains is still a real gate, and worth stating exactly:
 *
 * - the target must be a content-addressed digest on the OFFICIAL Server
 *   repository, so a compromised Server cannot point the Updater at an image it
 *   controls — only at some image ghcr serves under Verity's own package;
 * - the pull is by digest, so the daemon itself binds the bytes to that digest;
 * - the pulled image must declare a released `VERITY_SERVER_VERSION`, which a
 *   foreign or locally built image will not.
 *
 * The residual gap — a compromised Server could name an official digest the
 * channel does not advertise, e.g. an older one — is closed by the preflight
 * entrypoint, which runs IN the target image and refuses a build that cannot
 * operate the live schema generation.
 */
export function createOfficialImageVerifier(
  docker: Pick<DockerClient, 'inspectImageEnv'>,
): (journal: Pick<UpdateJournal, 'targetDigest'>) => Promise<void> {
  return async (journal) => {
    if (!OFFICIAL_DIGEST.test(journal.targetDigest))
      throw new Error('update target is not an official Verity Server digest');
    const environment = await specImageEnvironment(docker, journal.targetDigest);
    const entry = environment.find((item) => item.startsWith(`${SERVER_VERSION_ENV}=`));
    const version = entry?.slice(SERVER_VERSION_ENV.length + 1) ?? '';
    if (version === '' || version === DEV_VERSION)
      throw new Error('update target does not declare a released Verity Server version');
  };
}

export type UpdateRunnerDocker = StandbyPromotionDocker & UpdatePreparationDocker;

export interface UpdateRunnerOptions {
  readonly recoverPostgres?: () => Promise<void>;
  /** Host capability receipt directory; defaults to the installed status bind. */
  readonly hostRuntimeDir?: string;
  /** Updater-owned root holding both the sealed spec and the update journal. */
  readonly managedRoot: string;
  readonly docker: UpdateRunnerDocker;
  /** Environment the sealed `env:` sources resolve against (the Updater's own). */
  readonly environment?: NodeJS.ProcessEnv;
  readonly readFile?: (path: string) => Promise<string>;
  /** Defaults to {@link createOfficialImageVerifier}. */
  readonly verifyImage?: (journal: UpdateJournal) => Promise<void>;
  /** Reconcile every managed non-Server component onto the sealed image. The
   * production implementation performs a successor handoff for the Updater;
   * tests can inject the same transactional boundary without Docker. */
  readonly reconcileCompanions?: (journal: UpdateJournal) => Promise<void>;
  /** Probe endpoint and timings for the cutover; defaults suit a real host. */
  readonly cutover?: Omit<
    DockerStandbyPromotionOptions,
    'managedRoot' | 'docker' | 'environment' | 'readFile'
  >;
  /** Backoff between resumable attempts; defaults to a timer. */
  readonly retrySleep?: (milliseconds: number) => Promise<void>;
  readonly log?: (message: string) => void;
}

export interface UpdateRunner {
  /** Enqueue a run and resolve when it finishes. Never rejects: an operation's
   *  outcome belongs on the journal, not in the caller's error path. */
  run(): Promise<void>;
  /** Fire-and-forget entry point for the control boundary's accept callback. */
  start(): void;
  /** Whatever run is currently queued; excludes deferred retry timers. */
  idle(): Promise<void>;
  /** Operator-requested resume: drop the deferred backoff and run now. False
   *  when paced out — a run started less than a minute ago already tried. */
  retryNow(): boolean;
  /** Serialize another Docker mutation with managed updates. */
  enqueueExclusive(task: () => Promise<void>): Promise<void>;
}

/** A recovered Updater, plus what its startup reconcile concluded about the
 *  Server it found. The verdict is carried out to `startUpdaterStatusServer` so
 *  `GET /v1/reconcile` can answer it; tolerated drift nobody can see is drift
 *  nobody fixes. */
export interface ManagedUpdaterRecovery extends UpdateRunner {
  readonly reconcile: ManagedServerReconcileVerdict;
}

/**
 * Carry the journalled operation from `requested` all the way to a terminal
 * phase, in the one process that owns the Docker socket.
 *
 * Runs are SERIALIZED. The journal is guarded by a single-writer lease that
 * refuses rather than waits, so two overlapping runs would not corrupt anything
 * but would make one of them fail for a reason that has nothing to do with the
 * update.
 */
export function createUpdateRunner(options: UpdateRunnerOptions): UpdateRunner {
  const log = options.log ?? defaultLog;
  const verifyImage = options.verifyImage ?? createOfficialImageVerifier(options.docker);
  const shared = {
    managedRoot: options.managedRoot,
    docker: options.docker,
    ...(options.hostRuntimeDir === undefined ? {} : { hostRuntimeDir: options.hostRuntimeDir }),
    ...(options.environment === undefined ? {} : { environment: options.environment }),
    ...(options.readFile === undefined ? {} : { readFile: options.readFile }),
  };

  const restoreStandby = async (current: UpdateJournal) => {
    const preparation = await dockerUpdatePreparation({ ...shared, verifyImage, log });
    if ((await options.docker.inspectImageEnv!(current.targetDigest)) === undefined) {
      await options.docker.pullImage!(current.targetDigest, { log });
    }
    await preparation.verifyImage(current);
    return preparation.ensureStandby(current);
  };
  const execute = async (): Promise<void> => {
    let journal = await readUpdateJournal(options.managedRoot);
    if (journal === null) return;
    const terminal = isTerminalOperationState(projectUpdateOperation(journal).state);
    if (terminal && journal.phase !== 'committed') return;
    log(
      `operation ${journal.updateId} (generation ${String(journal.generation)}) resuming at ${journal.phase}`,
    );
    if (journal.phase === 'standby')
      await restoreMissingIncumbent(options, journal, restoreStandby);
    if (isPreparingPhase(journal.phase)) {
      const prepared = await resumeUpdatePreparation(
        options.managedRoot,
        await dockerUpdatePreparation({ ...shared, verifyImage, log }),
      );
      // Preparation reports failure by journalling it rather than by throwing,
      // so an unprepared operation has to be checked for, not caught.
      if (prepared.phase !== 'standby') {
        log(`operation ${journal.updateId} did not prepare: ${prepared.phase}`);
        return;
      }
      journal = prepared;
      await restoreMissingIncumbent(options, prepared, restoreStandby, true);
      log(`operation ${journal.updateId} prepared ${prepared.targetDigest}; starting cutover`);
    }
    let phase = journal.phase;

    if (canRecoverCandidate(phase)) await recoverObservation(options, journal, restoreStandby);
    if (phase !== 'committed' && phase !== 'reconciling-companions') {
      const state = await resumeUpdateCutover(
        await dockerStandbyPromotion({ ...shared, log, ...(options.cutover ?? {}) }),
      );
      phase = state.phase;
    }
    if (phase === 'rolled-back') {
      await reconcileManagedControlPlaneRunner(shared);
      log(`operation ${journal.updateId} finished at ${phase}`);
      return;
    }
    await withUpdateJournalLease(options.managedRoot, async () => {
      let current = await readUpdateJournal(options.managedRoot);
      if (current === null) throw new Error('update journal disappeared before companion handoff');
      if (current.phase === 'committed' || current.phase === 'reconciling-companions')
        await refreshRetirementFence(options.managedRoot, options.docker, current);
      if (current.phase === 'committed') {
        current = await advanceCompanionReconciliation(
          options.managedRoot,
          'committed',
          'reconciling-companions',
        );
      }
      if (current.phase === 'reconciling-companions') {
        if (options.reconcileCompanions === undefined)
          await reconcileManagedCompanions({ ...shared, journal: current });
        else await options.reconcileCompanions(current);
        current = await advanceCompanionReconciliation(
          options.managedRoot,
          'reconciling-companions',
          'completed',
        );
      }
      journal = current;
    });
    log(`operation ${journal.updateId} finished at ${journal.phase}`);
  };

  /**
   * Remember why an attempt failed, for the device deciding whether to retry or
   * supersede. Best effort: the journal is the authority, this only explains it.
   */
  const recordAttempt = async (phase: UpdatePhase, updateId: string, error: unknown) => {
    try {
      const previous = await readUpdateAttempt(options.managedRoot);
      await writeUpdateAttempt(options.managedRoot, {
        updateId,
        failures: previous?.updateId === updateId ? previous.failures + 1 : 1,
        lastAttemptAt: new Date().toISOString(),
        lastError: { phase, cause: classifyUpdateError(error) },
      });
    } catch (recordError) {
      log(`could not record the failed attempt: ${describe(recordError)}`);
    }
  };

  /**
   * Record a failure that happened OUTSIDE the journalled steps — building the
   * Docker actions, reading the sealed authority — so the single slot does not
   * stay occupied by an operation that will never move and refuse every later
   * request with `operation-in-progress`. Phases from `standby` on are left
   * alone deliberately: there the operation is genuinely resumable. The runner
   * retries it in the background, including after the quick retries run out.
   */
  const recordStuckFailure = async (updateId: string | undefined): Promise<void> => {
    try {
      const current = await readUpdateJournal(options.managedRoot);
      if (current === null || current.updateId !== updateId || !isFailablePhase(current.phase))
        return;
      const phase = current.phase;
      await withUpdateJournalLease(options.managedRoot, async () => {
        const pinned = await readUpdateJournal(options.managedRoot);
        if (pinned?.updateId !== updateId || pinned.phase !== phase) return;
        await failUpdate(options.managedRoot, phase, `${phase}-failed`);
      });
    } catch (error) {
      log(`could not record the failed operation: ${describe(error)}`);
    }
  };

  let deferredRetry: ReturnType<typeof setTimeout> | undefined;
  let deferredDelay = 8_000;
  // Runs queued or executing. An explicit retry joins them instead of adding
  // another, so repeated taps cannot outpace the work they ask for.
  let pending = 0;
  let retriedAt = -Infinity;

  const run = async (): Promise<void> => {
    clearTimeout(deferredRetry);
    deferredRetry = undefined;
    for (let attempt = 0; ; attempt += 1) {
      // The operation this attempt works on. Its lease is released by the time
      // a failure is handled, so a supersede may already have replaced it; the
      // failure belongs to this one and must not be pinned on its successor.
      const attempted = (await readUpdateJournal(options.managedRoot).catch(() => null))?.updateId;
      try {
        await execute();
        deferredDelay = 8_000;
        const finished = await readUpdateJournal(options.managedRoot).catch(() => null);
        if (finished?.phase === 'completed' || finished?.phase === 'rolled-back')
          await clearUpdateAttempt(options.managedRoot).catch(() => undefined);
        return;
      } catch (error) {
        log(`update operation failed: ${describe(error)}`);
        if (error instanceof Error && error.stack !== undefined)
          log(`update operation failure stack: ${error.stack}`);
        // Read the phase before a failable one is overwritten with `failed`, so
        // the record names the step that broke rather than the outcome.
        const failing = await readUpdateJournal(options.managedRoot).catch(() => null);
        // A journal already at `failed` no longer says which step broke; the
        // closed failure code on the journal explains it instead.
        // Without a pre-read, the journal now in place is the best evidence of
        // what ran; refusing to record would leave a stuck `requested` holding
        // the slot and refusing every later request.
        const owner = attempted ?? failing?.updateId;
        if (failing !== null && failing.updateId === owner && failing.phase !== 'failed')
          await recordAttempt(failing.phase, failing.updateId, error);
        await recordStuckFailure(owner);
      }
      // Read durable intent again after the failed attempt releases its lease.
      // Backoff stays inside the queue so other Docker work cannot interleave.
      try {
        const current = await readUpdateJournal(options.managedRoot);
        const delay = RESUME_RETRY_DELAYS_MS[attempt];
        if (
          current === null ||
          // Standby preparation may already have migrated durable authority:
          // it stays resumable and needs the same retries as cutover phases.
          isFailablePhase(current.phase) ||
          isTerminalOperationState(projectUpdateOperation(current).state)
        )
          return;
        if (delay === undefined) {
          log(
            `operation ${current.updateId} quick retries exhausted at ${current.phase}; deferred retry scheduled in ${String(deferredDelay)}ms`,
          );
          // Only the timer waits outside the queue. Every attempt re-enters the
          // same queue and acquires the journal lease before mutating Docker.
          deferredRetry = setTimeout(() => {
            deferredRetry = undefined;
            void enqueue();
          }, deferredDelay);
          deferredRetry.unref();
          deferredDelay = Math.min(deferredDelay * 2, MAX_DEFERRED_RETRY_MS);
          return;
        }
        log(`operation ${current.updateId} retrying ${current.phase} in ${String(delay)}ms`);
        await (options.retrySleep ?? sleep)(delay);
      } catch (error) {
        log(`could not retry the operation: ${describe(error)}`);
        return;
      }
    }
  };

  let chain: Promise<void> = Promise.resolve();
  const enqueue = (): Promise<void> => {
    pending += 1;
    chain = chain.then(run).finally(() => {
      pending -= 1;
    });
    return chain;
  };
  return {
    run: enqueue,
    start: () => {
      void enqueue();
    },
    idle: () => chain,
    retryNow: () => {
      // Joining a run that is already queued or executing is what was asked for.
      if (pending > 0) return true;
      if (Date.now() - retriedAt < RETRY_NOW_INTERVAL_MS) return false;
      retriedAt = Date.now();
      deferredDelay = 8_000;
      void enqueue();
      return true;
    },
    enqueueExclusive: (task) => {
      const result = chain.then(task);
      chain = result.catch(() => undefined);
      return result;
    },
  };
}

/**
 * Bring a starting Updater back to a consistent state: finish what the journal
 * still owns, THEN reconcile the Server against the sealed spec.
 *
 * The order carries the whole recovery argument. Activation advances the sealed
 * image before it removes the old container — it has to, because the advanced
 * spec is what a rebuild reads — so an Updater killed in that window comes back
 * to a Server running the previous digest under a spec naming the new one. The
 * reconciler judges that container a conflict and throws, which is right when it
 * is the only thing running, and fatal if it runs first: the Updater would exit
 * before reaching the journal, restart, and reject the same container again,
 * turning a recoverable update into a crash loop with no path out. Resuming
 * first closes the window, because the resumed operation rebuilds the Server
 * itself; reconciliation afterwards only faces the ordinary case of a Server
 * that is missing or stopped.
 *
 * Reconciliation is attempted either way — a resume that got as far as removing
 * the old container leaves no Server at all, and rebuilding it is exactly the
 * step the operation would take next — but whether its failure is fatal depends
 * on who owns the state. With nothing in flight, a failure means the Updater
 * cannot do its one job and exiting lets the restart policy retry. With an
 * unfinished operation, exiting would take the boundary down with it and hide
 * the stalled operation from the device that has to decide about it; there the
 * failure is logged, the Updater comes up, and deferred retries keep the
 * operation progressing without another request.
 */
export async function recoverManagedUpdater(
  options: UpdateRunnerOptions,
): Promise<ManagedUpdaterRecovery> {
  const runner = createUpdateRunner(options);
  const verdict = (result: ManagedServerReconcileResult): ManagedServerReconcileVerdict =>
    (result.drift === undefined || result.drift.length === 0) &&
    result.backupMountPending !== true &&
    result.diagnosticMountPending !== true &&
    result.projectEgressMountPending !== true &&
    result.devcontainerBuilderPending !== true
      ? { status: 'ok' }
      : {
          status: 'drift',
          environment: result.drift ?? [],
          ...(result.backupMountPending ? { backupMountPending: true } : {}),
          ...(result.diagnosticMountPending ? { diagnosticMountPending: true } : {}),
          ...(result.projectEgressMountPending ? { projectEgressMountPending: true } : {}),
          ...(result.devcontainerBuilderPending ? { devcontainerBuilderPending: true } : {}),
        };
  // `'unknown'` until a reconcile actually returns one. The catch below swallows
  // the failure when an operation is unfinished, and claiming `'ok'` there would
  // report a verdict nothing reached.
  let reconcile: ManagedServerReconcileVerdict = { status: 'unknown' };
  const reportDrift = (result: ManagedServerReconcileVerdict): void => {
    if (result.status !== 'drift') return;
    if (result.diagnosticMountPending)
      (options.log ?? defaultLog)(
        'the running Server predates the diagnostic mount; its next guarded replacement will apply it',
      );
    if (result.devcontainerBuilderPending)
      (options.log ?? defaultLog)(
        'the running Server predates the sandbox image builder socket; repository builds stay unavailable until its next guarded replacement applies it',
      );
    if (result.environment.length === 0) return;
    // The Server is up and serving on values the spec now resolves differently.
    // Names only: these are secrets, and the log is not the place to widen the
    // blast radius of a configuration mistake.
    (options.log ?? defaultLog)(
      `the running Server predates the sealed environment for: ${result.environment.join(', ')}; it keeps serving and a restart of that container will rebuild it`,
    );
  };
  const companion = {
    managedRoot: options.managedRoot,
    docker: options.docker,
    ...(options.environment === undefined ? {} : { environment: options.environment }),
  };
  await runner.run();
  // A deferred resume may become due during startup reconciliation. Keep both
  // paths in the same Docker mutation queue.
  await runner.enqueueExclusive(async () => {
    const journal = await readUpdateJournal(options.managedRoot);
    // Admission must not open over an unfenced journal from an older
    // Updater. Establish this safety condition outside best-effort recovery.
    if (journal?.phase === 'completed' || journal?.phase === 'reconciling-companions') {
      await withUpdateJournalLease(options.managedRoot, async () => {
        const pinned = await readUpdateJournal(options.managedRoot);
        if (pinned?.checksum !== journal.checksum) throw new Error('Update changed during startup');
        await refreshRetirementFence(options.managedRoot, options.docker, pinned);
      });
    }
    // Only the cutover state machine may route or start a generation mid-switch.
    if (
      journal &&
      !['committed', 'reconciling-companions', 'completed', 'rolled-back', 'failed'].includes(
        journal.phase,
      ) &&
      !isPreparingPhase(journal.phase)
    )
      return;
    const pending =
      journal !== null && !isTerminalOperationState(projectUpdateOperation(journal).state)
        ? journal
        : null;
    try {
      const deployment = await readManagedDeployment(options.managedRoot);
      const generationsExist =
        deployment.managed &&
        ((await options.docker.listContainers?.()) ?? []).some(
          (item) =>
            item.labels?.[MANAGED_DEPLOYMENT_LABEL] === deployment.spec.deploymentId &&
            item.labels?.[MANAGED_ROLE_LABEL] === 'server' &&
            item.names?.some((name) => /^verity-managed-server-g[1-9][0-9]*$/u.test(name)),
        );
      // A terminal promoted/rolled-back operation already owns a concrete routed
      // container identity. Falling back to the historical unsuffixed bootstrap
      // name here would create a second Server beside that generation.
      if (
        journal?.phase === 'committed' ||
        journal?.phase === 'reconciling-companions' ||
        journal?.phase === 'completed' ||
        journal?.phase === 'rolled-back' ||
        journal?.phase === 'failed' ||
        (journal && isPreparingPhase(journal.phase) && journal.generation > 1) ||
        generationsExist
      ) {
        const status =
          options.cutover?.gateway === undefined
            ? await waitForManagedGatewayStatus(
                // Recovery reaches this before any ensureRunning() settle window,
                // so it alone can meet a Gateway Compose started milliseconds ago.
                options.cutover?.gatewayControlSocket ?? MANAGED_GATEWAY_CONTROL_SOCKET,
              )
            : await options.cutover.gateway.status();
        let host = status.backend.host;
        let restoreSelection = false;
        let verifiedStart: string | undefined;
        let bootstrapRollbackContainerId: string | undefined;
        // Pin the verified rollback name across a crash between Docker
        // replacement and the journal ID update. The operation ID survives journal replacement.
        const rollback = journal?.phase === 'rolled-back';
        const entries = rollback ? await readdir(options.managedRoot) : [];
        const targetPrefix = rollbackTargetPrefix(journal?.generation ?? 0);
        const targets = entries.filter((n) => n.startsWith(targetPrefix));
        const target = targets[0]?.slice(targetPrefix.length);
        if (
          targets.length > 1 ||
          (target && !/^verity-managed-server(?:-g[1-9][0-9]*)?$/u.test(target))
        )
          throw new Error('Invalid rollback target');
        const bootstrapRollback =
          rollback &&
          (target === MANAGED_SERVER_NAME ||
            (!target &&
              (await archivedIncumbent(options.managedRoot, journal)) === MANAGED_SERVER_NAME));
        if (target && host === MANAGED_SERVER_NAME && target !== host) {
          host = target;
          restoreSelection = true;
        }
        const prefix = '.rollback-' + (journal?.updateId ?? '') + '-';
        const pins = rollback
          ? (await readdir(options.managedRoot)).filter((n) => n.startsWith(prefix))
          : [];
        const pinned = pins[0]?.slice(prefix.length);
        if (
          pins.length > 1 ||
          (pinned && !/^verity-managed-server(?:-g[1-9][0-9]*)?$/u.test(pinned))
        )
          throw new Error('Invalid rollback recovery pin');
        if (pinned && host === MANAGED_SERVER_NAME && host !== pinned) {
          host = pinned;
          restoreSelection = true;
        }
        if (pinned && host !== pinned) throw new Error('Rollback recovery route changed');
        const incumbent =
          journal && (isPreparingPhase(journal.phase) || journal.phase === 'failed')
            ? await archivedIncumbent(options.managedRoot, journal)
            : undefined;
        if (journal?.phase === 'failed' && !incumbent)
          throw new Error('Unverified failed preparation history');
        if (incumbent && journal) {
          if (
            !deployment.managed ||
            deployment.spec.image !== journal.previousDigest ||
            deployment.spec.deploymentId !== journal.deploymentId
          )
            throw new Error('Unverified archived incumbent');
          if (host !== incumbent && host !== MANAGED_SERVER_NAME)
            throw new Error('Unexpected incumbent route');
          restoreSelection = host !== incumbent || status.maintenance;
          host = incumbent;
        }
        if (host === MANAGED_SERVER_NAME && !incumbent) {
          const deployment = await readManagedDeployment(options.managedRoot);
          if (!deployment.managed) throw new Error('Managed Server authority is unavailable');
          const servers = (await options.docker.listContainers!()).filter(
            (item) =>
              item.labels?.[MANAGED_DEPLOYMENT_LABEL] === deployment.spec.deploymentId &&
              item.labels?.[MANAGED_ROLE_LABEL] === 'server',
          );
          const generations = servers.filter(
            (item) =>
              item.labels?.[MANAGED_DEPLOYMENT_LABEL] === deployment.spec.deploymentId &&
              item.labels?.[MANAGED_ROLE_LABEL] === 'server' &&
              item.names?.some((name) => /^verity-managed-server-g[1-9][0-9]*$/u.test(name)),
          );
          // A reset Gateway and a lost promoted container can coincide. A
          // bootstrap replacement would obey the outgoing standby directive.
          if (
            journal?.candidate &&
            ['committed', 'reconciling-companions', 'completed'].includes(journal.phase) &&
            journal.candidate.containerName ===
              `verity-managed-server-g${String(journal.generation)}` &&
            !servers.some((item) => item.names?.includes(journal.candidate!.containerName))
          ) {
            if (
              deployment.spec.image !== journal.targetDigest ||
              deployment.spec.deploymentId !== journal.deploymentId ||
              servers.some((item) => item.id === journal.candidate!.containerId)
            )
              throw new Error('Cannot verify missing promoted Server identity');
            host = journal.candidate.containerName;
            restoreSelection = true;
          } else if (
            rollback &&
            bootstrapRollback &&
            journal.candidate &&
            !servers.some((item) => item.id === journal.previousContainerId)
          ) {
            // The recorded rollback target was bootstrap. The owner checks
            // the rejected generation is inactive before creating its replacement.
            host = MANAGED_SERVER_NAME;
          } else if (generations.length > 0) {
            // The journal, not the highest container number, owns the serving generation.
            // A newer retained standby must never be promoted by startup recovery.
            const selected = servers.filter((item) =>
              journal?.phase === 'rolled-back'
                ? item.id === journal.previousContainerId
                : journal !== null &&
                  item.names?.includes(`verity-managed-server-g${String(journal.generation)}`),
            );
            if (selected.length !== 1)
              throw new Error(
                'Gateway selection is missing and no unique journal-owned Server generation exists',
              );
            const inspect = await options.docker.inspectContainer(selected[0]!.id);
            if (inspect.image !== deployment.spec.image)
              throw new Error('Journal-owned Server differs from the sealed image');
            host = selected[0]!.names!.find(
              (name) =>
                name === MANAGED_SERVER_NAME || /^verity-managed-server-g[1-9][0-9]*$/u.test(name),
            )!;
            if (host === MANAGED_SERVER_NAME) bootstrapRollbackContainerId = selected[0]!.id;
            else restoreSelection = true;
          }
        }
        if (
          journal &&
          (isPreparingPhase(journal.phase) || journal.phase === 'failed') &&
          host !== MANAGED_SERVER_NAME &&
          (host === 'verity-managed-server-g' + String(journal.generation) ||
            host !== (await archivedIncumbent(options.managedRoot, journal)))
        )
          throw new Error('Cannot activate an uncommitted Server during preparation');
        const match = /^verity-managed-server-g([1-9][0-9]{0,9})$/.exec(host);
        if (host !== MANAGED_SERVER_NAME && match === null)
          throw new Error('Gateway selected an invalid managed Server identity');
        const identity =
          match === null
            ? undefined
            : {
                name: host,
                operationId: generationOperationId(Number(match[1])),
                generation: Number(match[1]),
              };
        if (rollback && identity && identity.generation >= journal.generation)
          throw new Error('Rejected rollback generation');
        if (
          journal?.candidate &&
          ['committed', 'reconciling-companions', 'completed'].includes(journal.phase) &&
          host !== journal.candidate.containerName
        )
          throw new Error('Unexpected promoted generation');
        if (target && host !== target)
          throw new Error('Gateway conflicts with recorded rollback target');
        const original = rollback
          ? (await options.docker.listContainers!()).find(
              (item) => item.id === journal.previousContainerId,
            )
          : undefined;
        if (rollback && original && !original.names?.includes(host))
          throw new Error('Rollback route differs from predecessor');
        const pin = join(options.managedRoot, prefix + host);
        if (rollback && !pinned) {
          if (!original) {
            // A persisted rollback route can identify an absent predecessor. Never
            // infer ownership of an existing same-name replacement from the route.
            const inventory = await options.docker.listContainers!();
            if (
              !deployment.managed ||
              deployment.spec.image !== journal.previousDigest ||
              deployment.spec.deploymentId !== journal.deploymentId ||
              (!target && (await archivedIncumbent(options.managedRoot, journal)) !== host) ||
              (status.backend.host !== host && target !== host) ||
              (identity && identity.generation >= journal.generation) ||
              inventory.some(
                (item) => item.names?.includes(host) || item.id === journal.previousContainerId,
              )
            )
              throw new Error('Unverified missing rollback predecessor');
          }
          await mkdir(pin, { mode: 0o700 });
        }
        // Remember a cold start before Docker can turn it into an
        // apparently unchanged running container on the next attempt.
        const readinessName = '.readiness-g' + String(journal?.generation);
        const readinessPath = join(options.managedRoot, readinessName);
        let pendingReadiness = false;
        if (
          journal &&
          ['failed', 'completed', 'committed', 'reconciling-companions', 'rolled-back'].includes(
            journal.phase,
          )
        ) {
          pendingReadiness = (await readdir(options.managedRoot)).includes(readinessName);
          const named = (await options.docker.listContainers!()).find((item) =>
            item.names?.includes(host),
          );
          const initial = named ? await options.docker.inspectContainer(named.id) : undefined;
          if (!pendingReadiness && (!initial?.running || initial.status !== 'running')) {
            await mkdir(readinessPath, { mode: 0o700 });
            pendingReadiness = true;
          }
        }
        if (pendingReadiness) await fenceRecovery(options, host);
        const reconciled = await reconcileManagedServer({
          managedRoot: options.managedRoot,
          allowDiagnosticMountMigration: pending === null,
          ...(journal && incumbent === MANAGED_SERVER_NAME
            ? { preparedCandidate: { generation: journal.generation } }
            : {}),
          ...(rollback && bootstrapRollback && journal.candidate && host === MANAGED_SERVER_NAME
            ? {
                rejectedBootstrapCandidate: {
                  generation: journal.generation,
                  id: journal.candidate.containerId,
                  image: journal.targetDigest,
                },
              }
            : {}),
          docker: options.docker,
          ...(options.environment === undefined ? {} : { environment: options.environment }),
          ...(options.readFile === undefined ? {} : { readFile: options.readFile }),
          ...(identity === undefined ? {} : { identity }),
          ...(bootstrapRollbackContainerId === undefined ? {} : { bootstrapRollbackContainerId }),
        });
        // Restore only the journal-selected side of an interrupted switch.
        const rebuiltRollback = rollback && reconciled.containerId !== journal.previousContainerId;
        if (
          (status.maintenance || restoreSelection || rebuiltRollback) &&
          journal &&
          (rollback ||
            (journal.candidate?.containerName === host &&
              ['committed', 'reconciling-companions', 'completed'].includes(journal.phase)))
        ) {
          const live = await options.docker.inspectContainer(reconciled.containerId);
          if (
            !deployment.managed ||
            deployment.spec.deploymentId !== journal.deploymentId ||
            live.image !== (rollback ? journal.previousDigest : journal.targetDigest) ||
            !live.running ||
            live.status !== 'running' ||
            live.labels?.[MANAGED_DEPLOYMENT_LABEL] !== journal.deploymentId ||
            live.labels[MANAGED_ROLE_LABEL] !== 'server' ||
            (rollback
              ? (rebuiltRollback &&
                  ((!pinned && reconciled.action !== 'created') ||
                    live.id !== reconciled.containerId ||
                    (identity !== undefined &&
                      (live.labels['verity.update-id'] !== identity.operationId ||
                        !live.env?.includes('VERITY_UPDATE_ID=' + identity.operationId))))) ||
                live.labels['verity.generation'] !== match?.[1]
              : live.labels['verity.generation'] !== String(journal.generation) ||
                host !== 'verity-managed-server-g' + String(journal.generation))
          )
            throw new Error('Unverified maintenance recovery');
          restoreSelection = status.maintenance || restoreSelection;
        }
        if (identity !== undefined) {
          const deployment = await readManagedDeployment(options.managedRoot);
          if (!deployment.managed)
            throw new Error(`managed Server authority unavailable: ${deployment.reason}`);
          await (options.cutover?.activate ?? openActivationGate)(
            identity.operationId,
            deployment.spec.user.gid,
          );
        }
        if (
          journal &&
          deployment.managed &&
          (pendingReadiness ||
            restoreSelection ||
            rebuiltRollback ||
            (['completed', 'committed', 'reconciling-companions'].includes(journal.phase) &&
              ((await options.docker.listContainers!()).some(
                (item) => item.id === journal.previousContainerId,
              ) ||
                reconciled.action !== 'unchanged' ||
                reconciled.containerId !== journal.candidate?.containerId)))
        ) {
          // The periodic database check is armed only after startup returns.
          // Run it in the same exclusive queue before depending on healthz.
          await options
            .recoverPostgres?.()
            .catch(() =>
              (options.log ?? defaultLog)(
                'PostgreSQL recovery check failed; checking Server readiness',
              ),
            );
          const before = await options.docker.inspectContainer(reconciled.containerId);
          await createManagedProbe(options.docker, deployment, journal)(
            { candidateContainerId: before.id, candidateGeneration: journal.generation },
            'recovery',
            options.cutover?.readinessTimeoutMs ?? 120000,
            host,
            deployment.spec.image,
          ).catch(() => {
            throw new Error('Recovered Server readiness probe failed');
          });
          const after = await options.docker.inspectContainer(reconciled.containerId);
          if (
            !after.running ||
            after.status !== 'running' ||
            after.id !== before.id ||
            !before.startedAt ||
            after.startedAt !== before.startedAt ||
            !(await options.docker.listContainers!()).some(
              (item) => item.id === before.id && item.names?.includes(host),
            )
          )
            throw new Error('Recovered Server changed during readiness probe');
          const route = options.cutover?.gateway
            ? await options.cutover.gateway.status()
            : await readManagedGatewayStatus(
                options.cutover?.gatewayControlSocket ?? MANAGED_GATEWAY_CONTROL_SOCKET,
              );
          if (
            route.backend.host !== host &&
            route.backend.host !== status.backend.host &&
            route.backend.host !== MANAGED_SERVER_NAME
          )
            throw new Error('Gateway changed during recovery');
          verifiedStart = before.startedAt;
          restoreSelection = route.maintenance || route.backend.host !== host;
          if (pendingReadiness) await rmdir(readinessPath);
        }
        if (
          (journal?.phase === 'completed' ||
            journal?.phase === 'committed' ||
            journal?.phase === 'reconciling-companions') &&
          journal.candidate &&
          journal.candidate.containerId !== reconciled.containerId
        ) {
          const verifiedPhase = journal.phase;
          await withUpdateJournalLease(options.managedRoot, async () => {
            const live = await options.docker.inspectContainer(reconciled.containerId);
            if (
              !identity ||
              !live.running ||
              live.status !== 'running' ||
              live.image !== journal.targetDigest ||
              live.labels?.[MANAGED_DEPLOYMENT_LABEL] !== journal.deploymentId ||
              live.labels[MANAGED_ROLE_LABEL] !== 'server' ||
              live.labels['verity.generation'] !== String(journal.generation) ||
              live.labels['verity.update-id'] !== identity.operationId ||
              !live.env?.includes('VERITY_UPDATE_ID=' + identity.operationId) ||
              (await options.docker.listContainers!()).some(
                (item) => item.id === journal.candidate?.containerId,
              )
            )
              throw new Error('Unverified promoted replacement');
            await replaceRecoveredServer(options.managedRoot, journal, live.id, verifiedPhase);
          });
        }
        if (rebuiltRollback)
          await withUpdateJournalLease(options.managedRoot, async () => {
            const items = await options.docker.listContainers!();
            if (
              items.some((item) => item.id === journal.previousContainerId) ||
              !items.some(
                (item) => item.id === reconciled.containerId && item.names?.includes(host),
              )
            )
              throw new Error('Rollback replacement changed');
            await replaceRecoveredServer(
              options.managedRoot,
              journal,
              reconciled.containerId,
              'rolled-back',
            );
          });
        if (rollback) await rmdir(pin);
        if (restoreSelection)
          await restoreVerifiedRoute(options, host, reconciled.containerId, verifiedStart);
        reconcile = verdict(reconciled);
        reportDrift(reconcile);
        if (journal?.phase === 'completed') {
          const gateway = options.cutover?.gateway;
          const socket = options.cutover?.gatewayControlSocket ?? MANAGED_GATEWAY_CONTROL_SOCKET;
          await recoverRetirement(
            options.managedRoot,
            options.docker,
            () => (gateway ? gateway.status() : readManagedGatewayStatus(socket)),
            options.cutover?.standby,
          ).catch(() => (options.log ?? defaultLog)('Server retirement deferred'));
        }
        await reconcileManagedControlPlaneRunner(companion);
        return;
      }
      const reconciled = await reconcileManagedServer({
        managedRoot: options.managedRoot,
        docker: options.docker,
        ...(options.environment === undefined ? {} : { environment: options.environment }),
        ...(options.readFile === undefined ? {} : { readFile: options.readFile }),
      });
      reconcile = verdict(reconciled);
      reportDrift(reconcile);
      await reconcileManagedControlPlaneRunner(companion);
    } catch (error) {
      if (
        pending === null ||
        pending.phase === 'committed' ||
        pending.phase === 'reconciling-companions'
      )
        throw error;
      (options.log ?? defaultLog)(
        `operation ${pending.updateId} is unfinished at ${pending.phase}; the Server is left as it stands: ${describe(error)}`,
      );
    }
  });
  return { ...runner, reconcile };
}

// Before cutover records a predecessor, only the routed older generation or
// the first deployment's bootstrap name establishes the incumbent identity.
async function restoreMissingIncumbent(
  options: UpdateRunnerOptions,
  journal: UpdateJournal,
  restoreStandby: (current: UpdateJournal) => Promise<NonNullable<UpdateJournal['candidate']>>,
  justPrepared = false,
) {
  const { managedRoot, docker } = options;
  const route = async () =>
    options.cutover?.gateway
      ? options.cutover.gateway.status()
      : waitForManagedGatewayStatus(
          options.cutover?.gatewayControlSocket ?? MANAGED_GATEWAY_CONTROL_SOCKET,
        );
  const routed = (await route()).backend.host;
  const prefix = '.standby-recovery-g' + String(journal.generation) + '-';
  const pending = (await readdir(managedRoot)).filter((n) => n.startsWith(prefix));
  const inventory = await docker.listContainers!();
  const prepared = journal.candidate;
  if (!prepared) throw new Error('Missing standby identity');
  const present = inventory.some(
    (item) => item.id === prepared.containerId && item.names?.includes(prepared.containerName),
  );
  // Leave the journal resumable for the runner's bounded retry loop.
  if (justPrepared && !present) throw new Error('Standby disappeared after preparation');
  // Never rewind an open handoff mailbox. Hold the lease across verification
  // and persist the replacement only after Docker confirms the prior ID is gone.
  const replaceMissing = async () => {
    if ((await readUpdateJournal(managedRoot))?.checksum !== journal.checksum)
      throw new Error('Standby changed during recovery');
    await docker.inspectContainer(prepared.containerId).then(
      () => {
        throw new Error('Standby identity changed');
      },
      (error: unknown) => {
        if ((error as { kind?: string })?.kind !== 'container_not_found') throw error;
      },
    );
    const replacement = await restoreStandby(journal);
    if (
      replacement.containerName !== prepared.containerName ||
      !(await docker.inspectContainer(replacement.containerId)).running
    )
      throw new Error('Unverified standby replacement');
    await replaceRecoveredServer(managedRoot, journal, replacement.containerId, 'standby');
  };
  if (!present && inventory.some((item) => item.names?.includes(prepared.containerName))) {
    await withUpdateJournalLease(managedRoot, replaceMissing);
    throw new Error('Resuming with recovered standby identity');
  }
  const host = await archivedIncumbent(managedRoot, journal);
  const routedItem = inventory.find((item) => item.names?.includes(routed));
  const live = routedItem ? await docker.inspectContainer(routedItem.id) : undefined;
  if (
    (!host || host === routed) &&
    !pending.length &&
    live?.running &&
    live.status === 'running' &&
    live.id === routedItem?.id &&
    live.image === journal.previousDigest &&
    live.labels?.[MANAGED_DEPLOYMENT_LABEL] === journal.deploymentId &&
    live.labels[MANAGED_ROLE_LABEL] === 'server'
  ) {
    if (present) return;
    return withUpdateJournalLease(managedRoot, replaceMissing);
  }

  if (
    !host ||
    pending.some((n) => n !== prefix + host) ||
    (routed !== host && routed !== MANAGED_SERVER_NAME)
  )
    throw new Error('Pending standby recovery route changed');
  const existing = inventory.find((item) => item.names?.includes(host));
  return withUpdateJournalLease(managedRoot, async () => {
    const current = await readUpdateJournal(managedRoot);
    const deployment = await readManagedDeployment(managedRoot);
    const match = /^verity-managed-server-g([1-9][0-9]*)$/u.exec(host);
    const generation = match ? Number(match[1]) : 0;
    if (
      current?.checksum !== journal.checksum ||
      !journal.candidate ||
      !deployment.managed ||
      deployment.spec.image !== journal.previousDigest ||
      deployment.spec.deploymentId !== journal.deploymentId ||
      generation >= journal.generation
    )
      throw new Error('Unverified standby predecessor');
    const candidate = await docker
      .inspectContainer(journal.candidate.containerId)
      .catch((error: unknown) => {
        if ((error as { kind?: string })?.kind === 'container_not_found') return undefined;
        throw error;
      });
    const items = await docker.listContainers!();
    const bootstrap = generation
      ? items.find((item) => item.names?.includes(MANAGED_SERVER_NAME))
      : undefined;
    if (bootstrap) {
      const old = await docker.inspectContainer(bootstrap.id);
      if (
        old.id !== bootstrap.id ||
        old.running ||
        !['dead', 'exited', 'created'].includes(old.status ?? '') ||
        old.labels?.[MANAGED_DEPLOYMENT_LABEL] !== journal.deploymentId ||
        old.labels[MANAGED_ROLE_LABEL] !== 'server'
      )
        throw new Error('Unverified bootstrap leftover');
    }
    if (
      (!candidate &&
        items.some(
          (item) =>
            item.id === journal.candidate!.containerId ||
            item.names?.includes(journal.candidate!.containerName),
        )) ||
      (candidate &&
        (candidate.id !== journal.candidate.containerId ||
          candidate.image !== journal.targetDigest ||
          candidate.labels?.[MANAGED_DEPLOYMENT_LABEL] !== journal.deploymentId ||
          candidate.labels[MANAGED_ROLE_LABEL] !== 'server' ||
          candidate.labels['verity.update-id'] !== journal.updateId ||
          candidate.labels['verity.generation'] !== String(journal.generation) ||
          !candidate.env?.includes('VERITY_CONTROL_PLANE_WAIT_FOR_ACTIVATION=1') ||
          !items.some(
            (item) =>
              item.id === candidate.id && item.names?.includes(journal.candidate!.containerName),
          ))) ||
      items.some((item) =>
        item.names?.includes(host)
          ? item.id !== existing?.id
          : item.id !== bootstrap?.id &&
            item.id !== candidate?.id &&
            item.labels?.[MANAGED_DEPLOYMENT_LABEL] === journal.deploymentId &&
            item.labels[MANAGED_ROLE_LABEL] === 'server' &&
            !item.names?.some((name) => /^verity-managed-server-g[1-9][0-9]*$/u.test(name)),
      )
    )
      throw new Error('Ambiguous standby recovery');
    const identity = generation
      ? { generation, name: host, operationId: generationOperationId(generation) }
      : undefined;
    const pin = join(managedRoot, prefix + host);
    if (!pending.length) await mkdir(pin, { mode: 0o700 });
    await fenceRecovery(options, host);
    const restored = await reconcileManagedServer({
      allowDiagnosticMountMigration: true,
      managedRoot,
      docker,
      ...(identity ? { identity } : {}),
      // A missing standby still bounds the generations allowed to remain.
      // Only a verified present candidate may bypass the stopped-state check.
      preparedCandidate: {
        generation: journal.generation,
        ...(candidate ? { id: candidate.id } : {}),
      },
      ...(options.environment ? { environment: options.environment } : {}),
      ...(options.readFile ? { readFile: options.readFile } : {}),
    });
    if (identity)
      await (options.cutover?.activate ?? openActivationGate)(
        identity.operationId,
        deployment.spec.user.gid,
      );
    await options.recoverPostgres?.();
    const before = await docker.inspectContainer(restored.containerId);
    await createManagedProbe(docker, deployment, journal)(
      { candidateContainerId: restored.containerId, candidateGeneration: journal.generation },
      'incumbent',
      options.cutover?.readinessTimeoutMs ?? 120000,
      host,
      journal.previousDigest,
    ).catch(() => {
      throw new Error('Incumbent readiness probe failed');
    });
    const live = await docker.inspectContainer(restored.containerId);
    if (
      !before.running ||
      !before.startedAt ||
      before.startedAt !== live.startedAt ||
      !live.running ||
      live.status !== 'running' ||
      live.image !== journal.previousDigest ||
      (await route()).backend.host !== routed ||
      !(await docker.listContainers!()).some(
        (item) => item.id === restored.containerId && item.names?.includes(host),
      )
    )
      throw new Error('Standby route changed');
    if (routed !== host || (await route()).maintenance)
      await restoreVerifiedRoute(options, host, restored.containerId, before.startedAt);
    await rmdir(pin);
    if (!candidate) {
      if (justPrepared) throw new Error('Standby disappeared during incumbent recovery');
      const fresh = await docker.listContainers!();
      if (
        fresh.some(
          (item) =>
            item.id === journal.candidate!.containerId ||
            item.names?.includes(journal.candidate!.containerName),
        )
      )
        throw new Error('Lost standby reappeared');
      await replaceMissing();
    }
    return undefined;
  });
}

async function restoreVerifiedRoute(
  options: UpdateRunnerOptions,
  host: string,
  id: string,
  startedAt: string | undefined,
) {
  const gateway = options.cutover?.gateway;
  const socket = options.cutover?.gatewayControlSocket ?? MANAGED_GATEWAY_CONTROL_SOCKET;
  const route = () => (gateway ? gateway.status() : readManagedGatewayStatus(socket));
  const verify = async () => {
    const current = await options.docker.inspectContainer(id);
    if (
      !startedAt ||
      current.startedAt !== startedAt ||
      current.id !== id ||
      !current.running ||
      current.status !== 'running' ||
      !(await options.docker.listContainers!()).some(
        (item) => item.id === id && item.names?.includes(host),
      )
    )
      throw new Error('Recovered Server changed during routing');
  };
  if (gateway) await gateway.enterMaintenance();
  else await enterManagedGatewayMaintenance(socket);
  await verify();
  if (gateway) await gateway.switchBackend(host);
  else await switchManagedGatewayBackend(socket, { host, publicPort: 8082, internalPort: 8083 });
  const selected = await route();
  if (!selected.maintenance || selected.backend.host !== host)
    throw new Error('Unconfirmed recovery route');
  await verify();
  if (gateway) await gateway.leaveMaintenance();
  else await leaveManagedGatewayMaintenance(socket);
  const final = await route();
  if (final.maintenance || final.backend.host !== host)
    throw new Error('Incumbent route not restored');
}
