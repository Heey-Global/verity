import { createHash } from 'node:crypto';
import type { ContainerSpec, DockerClient } from '../docker.js';
import {
  projectEgressHealthReasons,
  type ProjectEgressHealthReason,
} from '../project-egress-health.js';
import type { ServerDeploymentSpec } from './deployment-spec.js';
import { runHostRenewalJob } from './host-runtime-renewal.js';
import { PROJECT_EGRESS_MOUNTS } from './managed-deployment.js';

/** Images that carry the probe entrypoint and the host recovery script. */
export const PROJECT_EGRESS_VERIFICATION_LABEL = 'org.verity.project-egress-verification';
const PROBE_BUDGET_MS = 90_000;

type VerificationDocker = Parameters<typeof runHostRenewalJob>[0] &
  Pick<DockerClient, 'inspectImageLabels'>;

/** Outcomes the host itself recorded for a machine that cannot run protection. The
 * update neither caused nor can repair them, and protected starts stay refused. */
const undecidable: readonly ProjectEgressHealthReason[] = [
  'runtime_unsupported',
  'docker_host_unsupported',
  'native_package_unavailable',
  'native_packages_changed',
  'relay_runtime_missing',
  'assessment_authorization_invalid',
  'packet_enforcement_unavailable',
];

export function hasProjectEgressMounts(spec: Pick<ServerDeploymentSpec, 'mounts'>): boolean {
  return PROJECT_EGRESS_MOUNTS.every((expected) =>
    spec.mounts.some((mount) => JSON.stringify(mount) === JSON.stringify(expected)),
  );
}

export function parseProjectEgressProbe(
  output: string,
): { reason: ProjectEgressHealthReason; required: boolean } | undefined {
  if (output.length > 1024) return undefined;
  try {
    const value = JSON.parse(output.trim()) as {
      version?: unknown;
      reason?: unknown;
      required?: unknown;
    } | null;
    const reason = projectEgressHealthReasons.find((item) => item === value?.reason);
    return value?.version === 1 && reason !== undefined
      ? { reason, required: value.required !== false }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Refuse an update whose Server could not use the network protection service.
 *
 * systemd reporting the controller active says nothing about the Server's side: its
 * bind mounts, its group and its key projection. The probe repeats that side exactly
 * and waits for the candidate's first inventory synchronization. A failure throws
 * inside the cutover's readiness step, which rolls back to the retained Server. While
 * protection is switched off nothing depends on the service: its state is only logged.
 */
export async function verifyCandidateProjectEgress(options: {
  docker: VerificationDocker;
  spec: ServerDeploymentSpec;
  image: string;
  /** The candidate's own resolved database coordinates, to read the switch. */
  databaseUrl: string | undefined;
  updateId: string;
  generation: number;
  log: (message: string) => void;
}): Promise<'unconfigured' | 'unverifiable' | 'unavailable' | 'not-required' | 'ready'> {
  const { docker, spec, image, log } = options;
  if (!hasProjectEgressMounts(spec)) return 'unconfigured';
  if ((await docker.inspectImageLabels?.(image))?.[PROJECT_EGRESS_VERIFICATION_LABEL] !== '1') {
    log('Network protection: the target image cannot verify its host connection.');
    return 'unverifiable';
  }
  const probe: ContainerSpec = {
    image,
    name: `verity-egress-check-${createHash('sha256')
      .update(`${spec.deploymentId}\0${options.updateId}\0${String(options.generation)}`)
      .digest('hex')
      .slice(0, 24)}`,
    user: `${String(spec.user.uid)}:${String(spec.user.gid)}`,
    groupAdd: spec.user.supplementaryGids.map(String),
    runtime: 'runc',
    labels: {
      'verity.managed-deployment-id': spec.deploymentId,
      'verity.managed-role': 'egress-check',
      'verity.update-id': options.updateId,
    },
    // The control plane database is reachable only here; the service itself is a socket.
    network: spec.network,
    env: options.databaseUrl === undefined ? [] : [`DATABASE_URL=${options.databaseUrl}`],
    restartPolicy: 'no',
    readOnlyRootfs: true,
    capDrop: ['ALL'],
    securityOpt: ['no-new-privileges=true'],
    tmpfs: { '/tmp': 'rw,nosuid,nodev,size=8m' },
    pidsLimit: 64,
    memoryBytes: 256 * 1024 * 1024,
    memorySwapBytes: 256 * 1024 * 1024,
    binds: PROJECT_EGRESS_MOUNTS.map((mount) =>
      mount.source.kind === 'bind' ? `${mount.source.path}:${mount.target}:ro` : '',
    ),
    entrypoint: ['timeout', '--kill-after=5s', '120s', 'node'],
    command: ['/app/packages/server/dist/project-egress-probe-main.js', String(PROBE_BUDGET_MS)],
  };
  // An interrupted attempt's finished probe would be adopted with its old answer.
  for (const item of (await docker.listContainers?.()) ?? [])
    if (item.names?.includes(probe.name)) await docker.removeContainer(item.id);
  const id = await runHostRenewalJob(docker, probe).catch(() => {
    throw new Error('Network protection check could not run for the updated Server');
  });
  let answer: ReturnType<typeof parseProjectEgressProbe>;
  try {
    answer = parseProjectEgressProbe((await docker.containerLogs?.(id, 1)) ?? '');
  } finally {
    await docker.removeContainer(id);
  }
  const reason = answer?.reason;
  if (reason === 'ready') {
    log('Network protection: the updated Server reaches the host service.');
    return 'ready';
  }
  if (reason !== undefined && undecidable.includes(reason)) {
    log(
      `Network protection is unavailable on this host (${reason}); protected starts stay blocked.`,
    );
    return 'unavailable';
  }
  if (answer?.required === false) {
    log(`Network protection is off; its host service is not ready (${answer.reason}).`);
    return 'not-required';
  }
  throw new Error(
    `The updated Server cannot use the network protection service (${reason ?? 'no answer'})`,
  );
}
