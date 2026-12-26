import { createHash, randomUUID } from 'node:crypto';
import type { ProjectRecord } from '@verity/store';
import { DockerError, type ContainerInspect, type DockerClient } from './docker.js';
import { PROJECT_ID_LABEL, containerGenerationOf } from './project-relay-migration.js';
import { carriesCurrentSeccompProfile } from './project-sandbox-seccomp.js';

export type SandboxWakeFallbackReason =
  | 'container_missing'
  | 'container_running'
  | 'ownership_mismatch'
  | 'generation_missing'
  | 'contract_mismatch'
  | 'stale_runtime_state'
  | 'relay_missing';

/**
 * gVisor names the rootfs overlay filestore after the sandbox id, which Docker
 * sets to the container id, creates it with O_EXCL, and removes it only in
 * `runsc delete`. After a teardown that skipped that step the retained
 * container keeps the file in its writable layer, and runsc rejects every later
 * start of that container with this message. Only a new container clears it.
 */
const STALE_GVISOR_FILESTORE_MESSAGE =
  'repeated submounts are not supported with overlay optimizations';

export function isStaleGvisorFilestore(cause: unknown): boolean {
  return cause instanceof DockerError && cause.message.includes(STALE_GVISOR_FILESTORE_MESSAGE);
}

export async function stopAndRemoveExistingContainer(
  docker: DockerClient,
  containerName: string,
): Promise<void> {
  for (const operation of [
    () => docker.stopContainer(containerName),
    () => docker.removeContainer(containerName),
  ]) {
    try {
      await operation();
    } catch (error) {
      if (!(error instanceof DockerError && error.kind === 'container_not_found')) throw error;
    }
  }
}

/** Hash only the immutable Docker contract that must still describe the retained
 * Sandbox when it wakes. Lifecycle fields (running/status/health/restart count)
 * deliberately do not participate. Object keys and set-like arrays are sorted so
 * daemon response ordering cannot manufacture drift. */
export function sandboxSleepCompatibilityFingerprint(inspect: ContainerInspect): string {
  const sortedRecord = <T>(value: Record<string, T> | undefined): Record<string, T> | null =>
    value === undefined
      ? null
      : Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  const contract = {
    id: inspect.id,
    image: inspect.image ?? null,
    labels: sortedRecord(inspect.labels),
    // Docker releases endpoint addresses on stop; only network membership is
    // part of the retained contract. Hashing an address forces every wake cold.
    networks: inspect.networks === undefined ? null : Object.keys(inspect.networks).sort(),
    user: inspect.user ?? null,
    groupAdd: [...(inspect.groupAdd ?? [])].sort(),
    runtime: inspect.runtime ?? null,
    networkMode: inspect.networkMode ?? null,
    readOnlyRootfs: inspect.readOnlyRootfs ?? null,
    tmpfs: sortedRecord(inspect.tmpfs),
    capDrop: [...(inspect.capDrop ?? [])].sort(),
    securityOpt: [...(inspect.securityOpt ?? [])].sort(),
    pidsLimit: inspect.pidsLimit ?? null,
    memoryBytes: inspect.memoryBytes ?? null,
    memorySwapBytes: inspect.memorySwapBytes ?? null,
    memoryReservationBytes: inspect.memoryReservationBytes ?? null,
    oomScoreAdj: inspect.oomScoreAdj ?? null,
    nanoCpus: inspect.nanoCpus ?? null,
    env: [...(inspect.env ?? [])].sort(),
    mounts: [...(inspect.mounts ?? [])].sort((a, b) =>
      `${a.destination ?? ''}\0${a.source ?? ''}`.localeCompare(
        `${b.destination ?? ''}\0${b.source ?? ''}`,
      ),
    ),
    privileged: inspect.privileged ?? null,
    capAdd: [...(inspect.capAdd ?? [])].sort(),
    deviceCount: inspect.deviceCount ?? null,
    restartPolicy: inspect.restartPolicy ?? null,
    entrypoint: inspect.entrypoint ?? null,
    command: inspect.command ?? null,
    init: inspect.init ?? null,
  };
  return createHash('sha256').update(JSON.stringify(contract)).digest('hex');
}

// Only wake can pin a stopped source and its intended protected replacement.
export const protectedWake = Symbol('protected-wake');
export const protectedRecreationRequired = 'protected-recreation-required';

export async function inspectWakeSource(docker: DockerClient, project: ProjectRecord) {
  let inspect: ContainerInspect | null;
  try {
    inspect = await docker.inspectContainer(project.containerName);
  } catch (error) {
    // A transport failure says nothing about the retained object.
    if (!(error instanceof DockerError && error.kind === 'container_not_found')) throw error;
    inspect = null;
  }
  const generation = inspect === null ? undefined : containerGenerationOf(inspect);
  const fallbackReason: SandboxWakeFallbackReason | undefined =
    inspect === null
      ? 'container_missing'
      : inspect.running
        ? 'container_running'
        : inspect.labels?.[PROJECT_ID_LABEL] !== project.id
          ? 'ownership_mismatch'
          : generation === undefined
            ? 'generation_missing'
            : sandboxSleepCompatibilityFingerprint(inspect) !==
                  project.sleepCompatibilityFingerprint || !carriesCurrentSeccompProfile(inspect)
              ? 'contract_mismatch'
              : undefined;

  return { inspect, generation, fallbackReason };
}

export function pinProtectedWake(
  project: ProjectRecord,
  inspect: ContainerInspect,
  failure: (message: string) => Error,
) {
  const generation = containerGenerationOf(inspect);
  if (
    !inspect.id ||
    inspect.running ||
    !generation ||
    inspect.labels?.[PROJECT_ID_LABEL] !== project.id
  )
    throw failure('Cannot verify stopped Sandbox before enabling network protection');
  return { [protectedWake]: { id: inspect.id, generation, candidate: randomUUID() } };
}

// A parked wake source was already stopped. Never adopt or stop another
// generation that took its name while the replacement was being prepared.
export async function verifyStoppedWakeSource(
  docker: DockerClient,
  project: ProjectRecord,
  expected: { id: string; generation: string } | undefined,
): Promise<void> {
  const { inspect, generation } = await inspectWakeSource(docker, project);
  if (
    !expected ||
    !inspect ||
    inspect.running ||
    inspect.id !== expected.id ||
    generation !== expected.generation ||
    inspect.labels?.[PROJECT_ID_LABEL] !== project.id
  )
    throw new Error('Cannot confirm the original stopped Sandbox after protected wake');
}
