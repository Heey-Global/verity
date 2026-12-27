import { createHash } from 'node:crypto';
import type { ContainerSpec, DockerClient } from '../docker.js';
import { runHostRenewalJob } from './host-runtime-renewal.js';
import {
  PROJECT_EGRESS_MOUNTS,
  markManagedEgressReassessment,
  readDurableManagedUpdateChannel,
  readManagedDeployment,
  readManagedEgressReassessment,
} from './managed-deployment.js';
import {
  PROJECT_EGRESS_PROVISION_LABEL,
  readStagingAssessmentMarker,
  runProjectEgressProvision,
} from './project-egress-provisioning.js';
import { readUpdateJournal, withUpdateJournalLease } from './update-journal.js';

export type DriftDocker = Pick<
  DockerClient,
  | 'createContainer'
  | 'startContainer'
  | 'waitContainer'
  | 'inspectContainer'
  | 'inspectImageEnv'
  | 'inspectImageLabels'
  | 'listContainers'
  | 'removeContainer'
  | 'containerLogs'
>;

/** Host package updates (unattended upgrades) rarely land more than daily; one
 *  re-assessment per interval bounds a host whose packages keep moving. */
export const PROJECT_EGRESS_REASSESSMENT_INTERVAL_MS = 6 * 60 * 60_000;
const official = /^ghcr\.io\/heey-global\/verity\/verity-server@sha256:[a-f0-9]{64}$/u;
const STATUS_TARGET = '/run/verity-egress-status';

export type ProjectEgressDriftOutcome =
  | 'not-managed'
  | 'not-staging'
  | 'operation-pending'
  | 'not-assessed'
  | 'probe-busy'
  | 'no-drift'
  | 'deferred'
  | 'reassessed';

/**
 * The runtime status the host controller records, read through a one-shot
 * container: the Updater has no bind of its own to /run/verity-egress. The
 * container has no network, no capabilities and a read-only view of that one
 * directory. Only the fixed reason code leaves it; anything else is `unknown`,
 * and `busy` while an earlier probe is still running.
 */
export async function readHostEgressReason(
  docker: DriftDocker,
  image: string,
  deploymentId: string,
): Promise<string> {
  const name = `verity-egress-status-${createHash('sha256')
    .update(`${deploymentId}\0egress-status-probe`)
    .digest('hex')
    .slice(0, 24)}`;
  // A finished probe left behind by a crash would be adopted with its old output.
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
      'verity.managed-role': 'egress-status-probe',
    },
    network: 'none',
    restartPolicy: 'no',
    readOnlyRootfs: true,
    capDrop: ['ALL'],
    securityOpt: ['no-new-privileges=true'],
    tmpfs: { '/tmp': 'rw,nosuid,nodev,size=1m' },
    pidsLimit: 16,
    memoryBytes: 32 * 1024 * 1024,
    memorySwapBytes: 32 * 1024 * 1024,
    binds: [`/run/verity-egress:${STATUS_TARGET}:ro`],
    entrypoint: ['timeout', '--kill-after=5s', '10s', 'head'],
    command: ['-c', '4096', `${STATUS_TARGET}/status.json`],
  };
  let id: string;
  try {
    id = await runHostRenewalJob(docker, spec);
  } catch {
    // The renewal error names host recovery, which a read-only probe never needs.
    throw new Error('Network protection status could not be read');
  }
  try {
    return parseHostEgressReason((await docker.containerLogs?.(id, 1)) ?? '');
  } finally {
    await docker.removeContainer(id);
  }
}

export function parseHostEgressReason(output: string): string {
  if (output.length > 4096) return 'unknown';
  try {
    const value: unknown = JSON.parse(output.trim());
    if (typeof value !== 'object' || value === null) return 'unknown';
    const record = value as Record<string, unknown>;
    if (
      record.version !== 1 ||
      typeof record.reason !== 'string' ||
      !/^[a-z_]{1,64}$/u.test(record.reason) ||
      (record.state !== 'ready' && record.state !== 'unavailable')
    )
      return 'unknown';
    // `ready` with any other reason, or the reverse, is not a recorded outcome.
    if ((record.state === 'ready') !== (record.reason === 'ready')) return 'unknown';
    return record.reason;
  } catch {
    return 'unknown';
  }
}

/**
 * Re-assess a Staging host whose controller stopped only because its native
 * packages moved past the recorded assessment, for example after an unattended
 * security upgrade. The re-assessment is the same signed provisioning payload an
 * update runs, admitted from the installed image and the durable Staging channel;
 * it records the packages now installed and restarts the controller.
 *
 * Any other controller outcome, including a changed kernel, Docker version or
 * runtime, is left for an operator or the next update: only package drift is
 * corrected without one. At most one attempt per interval and image.
 */
export async function reassessProjectEgressPackageDrift(options: {
  docker: DriftDocker;
  managedRoot: string;
  environment?: NodeJS.ProcessEnv;
  readFile?: (path: string) => Promise<string>;
  now?: () => number;
}): Promise<ProjectEgressDriftOutcome> {
  return withUpdateJournalLease(options.managedRoot, async () => {
    const state = await readManagedDeployment(options.managedRoot);
    if (!state.managed) return 'not-managed';
    if ((await readDurableManagedUpdateChannel(options.managedRoot)) !== 'staging')
      return 'not-staging';
    const journal = await readUpdateJournal(options.managedRoot);
    if (journal !== null && journal.phase !== 'completed') return 'operation-pending';
    const installed = state.spec.image;
    if (!official.test(installed)) return 'not-assessed';
    const labels = await options.docker.inspectImageLabels?.(installed);
    if (
      labels?.[PROJECT_EGRESS_PROVISION_LABEL] !== '1' ||
      labels['org.verity.project-egress-deployment'] !== '1' ||
      !PROJECT_EGRESS_MOUNTS.every((expected) =>
        state.spec.mounts.some((mount) => JSON.stringify(mount) === JSON.stringify(expected)),
      )
    )
      return 'not-assessed';
    // Only a host this image has assessed before; a first assessment belongs to
    // reconcileInstalledProjectEgressHost and the update that installs the image.
    // An assessment that never completed is still that reconciliation's to finish.
    const marker = await readStagingAssessmentMarker(options.managedRoot);
    if (marker?.image !== installed || !marker.completed || marker.completionVersion !== 2)
      return 'not-assessed';
    const reason = await readHostEgressReason(options.docker, installed, state.spec.deploymentId);
    if (reason === 'busy') return 'probe-busy';
    if (reason !== 'native_packages_changed') return 'no-drift';
    const now = (options.now ?? Date.now)();
    const last = await readManagedEgressReassessment(options.managedRoot, installed);
    // A clock that moved backwards must not defer re-assessment indefinitely.
    if (last !== undefined && now >= last && now - last < PROJECT_EGRESS_REASSESSMENT_INTERVAL_MS)
      return 'deferred';
    await markManagedEgressReassessment(options.managedRoot, installed, now);
    const operationId = createHash('sha256')
      .update(
        `${state.spec.deploymentId}\0package-drift-reassessment-v1\0${installed}\0${String(now)}`,
      )
      .digest('hex')
      .slice(0, 24);
    await runProjectEgressProvision({
      docker: options.docker,
      spec: state.spec,
      environment: options.environment ?? process.env,
      managedRoot: options.managedRoot,
      ...(options.readFile === undefined ? {} : { readFile: options.readFile }),
      request: {
        deploymentId: state.spec.deploymentId,
        operationId,
        installedDigest: installed,
        targetDigest: installed,
      },
    });
    return 'reassessed';
  });
}
