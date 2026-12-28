import { createHash } from 'node:crypto';
import type { ContainerSpec } from '../docker.js';
import { runHostRenewalJob } from './host-runtime-renewal.js';
import { readManagedDeployment } from './managed-deployment.js';
import { readHostEgressReason, type DriftDocker } from './project-egress-drift.js';
import {
  hasProjectEgressMounts,
  PROJECT_EGRESS_VERIFICATION_LABEL,
} from './project-egress-verification.js';
import { readUpdateJournal, withUpdateJournalLease } from './update-journal.js';

/** Longer than systemd's own restarts need, so only a lasting outage is acted on. */
export const PROJECT_EGRESS_RECOVERY_CHECK_MS = 2 * 60_000;
const FIRST_RETRY_MS = 10 * 60_000;
const MAX_RETRY_MS = 6 * 60 * 60_000;
const official = /^ghcr\.io\/heey-global\/verity\/verity-server@sha256:[a-f0-9]{64}$/u;
const hostOutcomes = [
  'started',
  'active',
  'busy',
  'stopped',
  'start_failed',
  'recovery_required',
  'unmanaged',
] as const;

export type ProjectEgressRecoveryOutcome =
  | 'not-managed'
  | 'operation-pending'
  | 'probe-busy'
  | 'serving'
  | 'observing'
  | 'deferred'
  | 'unknown'
  | (typeof hostOutcomes)[number];

/** Held by the Updater process between checks. */
export interface ProjectEgressRecoveryState {
  /** The previous check already saw the controller stopped. */
  seen: boolean;
  attempts: number;
  lastAttemptAt: number | undefined;
}
export const newProjectEgressRecoveryState = (): ProjectEgressRecoveryState => ({
  seen: false,
  attempts: 0,
  lastAttemptAt: undefined,
});

/**
 * Start a network protection controller that stayed down after its own restarts.
 *
 * The first check that finds it stopped only takes note, and further attempts back
 * off from ten minutes to six hours. Everything else keeps its owner: an update or a
 * provisioning run in progress, an interrupted activation, changed host packages and
 * a unit an operator stopped. Starting the unit replays no sandbox start; it restores
 * denial first, and the Server then reconciles each registered generation.
 */
export async function recoverProjectEgressController(options: {
  docker: DriftDocker;
  managedRoot: string;
  state: ProjectEgressRecoveryState;
  now?: () => number;
}): Promise<ProjectEgressRecoveryOutcome> {
  const { docker, state } = options;
  // Watching takes no lease: an update request arriving meanwhile would be refused as
  // if another operation were running.
  const target = await recoverableDeployment(options);
  if (typeof target === 'string') return target;
  const reason = await readHostEgressReason(docker, target.image, target.deploymentId);
  if (reason === 'busy') return 'probe-busy';
  if (reason !== 'controller_failed') {
    Object.assign(state, newProjectEgressRecoveryState());
    return 'serving';
  }
  if (!state.seen) {
    state.seen = true;
    return 'observing';
  }
  const now = (options.now ?? Date.now)();
  const wait = Math.min(FIRST_RETRY_MS * 2 ** Math.max(0, state.attempts - 1), MAX_RETRY_MS);
  // A clock that moved backwards must not defer recovery indefinitely.
  if (
    state.lastAttemptAt !== undefined &&
    now >= state.lastAttemptAt &&
    now - state.lastAttemptAt < wait
  )
    return 'deferred';
  return withUpdateJournalLease(options.managedRoot, async () => {
    // An update accepted since the check owns the controller now.
    const current = await recoverableDeployment(options);
    if (typeof current === 'string') return current;
    if (current.image !== target.image) return 'operation-pending';
    // Recorded first: a job that throws must back off like one that reports a failure.
    const { lastAttemptAt, attempts } = state;
    state.lastAttemptAt = now;
    state.attempts++;
    const outcome = await startController(docker, current.image, current.deploymentId);
    // Another owner was at work and nothing was tried, so the next check may.
    if (outcome === 'busy') Object.assign(state, { lastAttemptAt, attempts });
    return outcome;
  });
}

async function recoverableDeployment(options: {
  docker: DriftDocker;
  managedRoot: string;
}): Promise<{ image: string; deploymentId: string } | 'not-managed' | 'operation-pending'> {
  const deployment = await readManagedDeployment(options.managedRoot);
  if (!deployment.managed) return 'not-managed';
  const journal = await readUpdateJournal(options.managedRoot);
  // A failed or rolled-back operation has ended; its host may be what needs this.
  if (journal !== null && !['completed', 'failed', 'rolled-back'].includes(journal.phase))
    return 'operation-pending';
  const { image, deploymentId } = deployment.spec;
  if (
    !official.test(image) ||
    !hasProjectEgressMounts(deployment.spec) ||
    (await options.docker.inspectImageLabels?.(image))?.[PROJECT_EGRESS_VERIFICATION_LABEL] !== '1'
  )
    return 'not-managed';
  return { image, deploymentId };
}

async function startController(
  docker: DriftDocker,
  image: string,
  deploymentId: string,
): Promise<ProjectEgressRecoveryOutcome> {
  const name = `verity-egress-recover-${createHash('sha256')
    .update(`${deploymentId}\0egress-recovery`)
    .digest('hex')
    .slice(0, 24)}`;
  // Never adopt an earlier attempt's result, and never interrupt one still running.
  for (const item of (await docker.listContainers?.()) ?? []) {
    if (!item.names?.includes(name)) continue;
    if ((await docker.inspectContainer(item.id)).running) return 'busy';
    await docker.removeContainer(item.id);
  }
  const spec: ContainerSpec = {
    image,
    name,
    user: '0:0',
    runtime: 'runc',
    labels: {
      'verity.managed-deployment-id': deploymentId,
      'verity.managed-role': 'egress-recovery',
    },
    pidMode: 'host',
    network: 'none',
    restartPolicy: 'no',
    readOnlyRootfs: true,
    capDrop: ['ALL'],
    securityOpt: ['no-new-privileges=true', 'label=disable'],
    tmpfs: { '/tmp': 'rw,nosuid,nodev,size=1m' },
    pidsLimit: 32,
    memoryBytes: 64 * 1024 * 1024,
    memorySwapBytes: 64 * 1024 * 1024,
    // The host manager's private socket and the two installation locks; nothing else.
    binds: ['/run/systemd:/run/systemd', '/var/lib/verity-egress:/var/lib/verity-egress:ro'],
    entrypoint: ['timeout', '--kill-after=5s', '120s', 'bash'],
    command: ['/opt/verity-install/deploy/host/verity-egress-recover'],
    env: ['SYSTEMD_IGNORE_CHROOT=1'],
  };
  let id: string;
  try {
    id = await runHostRenewalJob(docker, spec);
  } catch {
    // The renewal error describes host runtime recovery, which this never performs.
    throw new Error('Network protection service could not be restarted');
  }
  try {
    return parseRecoveryOutcome((await docker.containerLogs?.(id, 1)) ?? '');
  } finally {
    await docker.removeContainer(id);
  }
}

function parseRecoveryOutcome(output: string): ProjectEgressRecoveryOutcome {
  if (output.length > 1024) return 'unknown';
  try {
    const value = JSON.parse(output.trim()) as { version?: unknown; outcome?: unknown } | null;
    if (value?.version !== 1) return 'unknown';
    return hostOutcomes.find((outcome) => outcome === value.outcome) ?? 'unknown';
  } catch {
    return 'unknown';
  }
}
