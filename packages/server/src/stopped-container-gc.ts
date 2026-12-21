import { hasCacheHelperIdentity, retainLatestCacheHelper } from './cache-helper-retention.js';
import type { ProjectRecord } from '@verity/store';
import type { DockerClient, DockerContainerSummary, DockerImageSummary } from './docker.js';

const DAY = 24 * 60 * 60_000;
/** How long a project's stopped container is kept once a build was refused for
 *  lack of space. Long enough that a sandbox which just went to sleep is not
 *  recreated on its next wake for the sake of a build that may not need it. */
export const CAPACITY_GRACE_MS = 60 * 60_000;
const projectLabel = 'verity.project-id';
const componentLabel = 'verity.component';
const generationLabel = 'verity.container-generation';
const serviceLabel = 'com.docker.compose.service';
const composeLabel = 'com.docker.compose.project';
const relay = (c: DockerContainerSummary) =>
  ['project-relay', 'project-broker-relay'].includes(c.labels?.[componentLabel] ?? '');
const stopped = (c: DockerContainerSummary) =>
  ['exited', 'created', 'dead'].includes(c.state ?? '');
function repositories(image: DockerImageSummary): string[] {
  return [...image.repoTags, ...image.repoDigests].map((ref) =>
    ref.split('@')[0]!.replace(/:[^/:]+$/, ''),
  );
}
function superseded(c: DockerContainerSummary, images: DockerImageSummary[]): boolean {
  const old = images.find((i) => i.id === c.imageId);
  if (!old) return false;
  const repos = repositories(old).filter(
    (r) =>
      r.startsWith('verity-devc-') ||
      [
        'ghcr.io/heey-global/verity/verity-sandbox',
        'ghcr.io/heey-global/verity/verity-project-relay',
      ].includes(r),
  );
  return images.some(
    (i) =>
      i.id !== old.id && i.created > old.created && repositories(i).some((r) => repos.includes(r)),
  );
}

/** All mutations run under the same barriers used by project starts and previews. */
/** A bounded reason for a failed helper retention: a safeguard that refused
 *  the project, or an error after verification began. */
export function helperRetentionFailure(error: unknown, barrierEntered: boolean): string {
  const message = error instanceof Error ? error.message : '';
  if (message === 'Managed dev server is active') return 'deferred: managed dev server is active';
  if (message === 'Preview is active') return 'deferred: preview is active';
  if (!barrierEntered)
    return 'deferred: project lifecycle or storage barrier refused or unavailable';
  return 'failed during verification';
}
export async function retireStoppedContainers(input: {
  docker: DockerClient;
  listProjects: () => Promise<ProjectRecord[]>;
  withProjectMutation: (projectId: string, run: () => Promise<void>) => Promise<void>;
  now?: number;
  dryRun?: boolean;
  /** Fast reclamation passes bound both helper projects and generic candidates. */
  cacheHelpersOnly?: boolean;
  maxHelperProjects?: number;
  helperProjectOffset?: number;
  maxStoppedContainers?: number;
  stoppedContainerOffset?: number;
  /** A build was refused for lack of space: shorten the wait for a project's
   *  stopped container to {@link CAPACITY_GRACE_MS}. Every other condition
   *  stays, so only a container that a newer image supersedes is removed. */
  capacityPressure?: boolean;
}): Promise<{
  removed: string[];
  errors: string[];
  retained: Array<{ name: string; reason: string }>;
}> {
  const result = {
    removed: [] as string[],
    errors: [] as string[],
    retained: [] as Array<{ name: string; reason: string }>,
  };
  const keep = (c: DockerContainerSummary, reason: string) => {
    result.retained.push({ name: c.names?.[0] ?? c.id, reason });
  };
  const { docker } = input;
  if (!docker.listContainers || !docker.listImages || !docker.removeStoppedContainer) return result;
  const now = input.now ?? Date.now();
  const projects = await input.listProjects(); // A failed inventory must not mean all projects were deleted.
  await docker.listImages(); // Inventory errors must fail closed.
  const containers = await docker.listContainers();
  const heldProjects = new Set(projects.map((p) => p.id));
  const cacheProjects = new Set(
    containers
      .filter(hasCacheHelperIdentity)
      .map((c) => c.labels?.[projectLabel])
      .filter((id): id is string => !!id),
  );
  const helperProjects = [...cacheProjects].sort();
  const offset = helperProjects.length
    ? (input.helperProjectOffset ?? 0) % helperProjects.length
    : 0;
  const selected = [...helperProjects.slice(offset), ...helperProjects.slice(0, offset)].slice(
    0,
    input.maxHelperProjects,
  );
  for (const projectId of selected) {
    let barrierEntered = false;
    try {
      await input.withProjectMutation(projectId, async () => {
        barrierEntered = true;
        const freshProjects = await input.listProjects();
        if (heldProjects.has(projectId) && !freshProjects.some((p) => p.id === projectId)) return;
        const retention = await retainLatestCacheHelper({
          docker,
          projectId,
          now,
          expireAfterMs: 7 * DAY,
          ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
        });
        if (retention.blocked && retention.retained.length === 0)
          result.errors.push(
            `${projectId}: Cache helper retention inventory unavailable or too large; containers retained`,
          );
        for (const id of retention.removed)
          result.removed.push(containers.find((c) => c.id === id)?.names?.[0] ?? id);
        for (const id of retention.retained)
          result.retained.push({
            name: containers.find((c) => c.id === id)?.names?.[0] ?? id,
            reason: retention.blocked
              ? (retention.blockedReason ??
                'Cache helper retention blocked by unverified state or identity')
              : 'Latest cache helper evidence retained (7 days)',
          });
      });
    } catch (error) {
      // Before the barrier was entered this pass removed nothing. An exception
      // inside verification may follow partial cleanup, so its old inventory
      // cannot truthfully identify every container that remains.
      if (!barrierEntered) {
        for (const candidate of containers.filter(
          (item) => item.labels?.[projectLabel] === projectId && hasCacheHelperIdentity(item),
        )) {
          result.retained.push({
            name: candidate.names?.[0] ?? candidate.id,
            reason: 'Project lifecycle or storage barrier unavailable; helpers retained',
          });
        }
      }
      // Fixed text only: raw errors can carry paths or Docker detail. The
      // safeguards themselves stay unchanged; only their refusal is named.
      result.errors.push(
        `${projectId}: Cache helper retention ${helperRetentionFailure(error, barrierEntered)}; unverified containers retained`,
      );
    }
  }
  if (input.cacheHelpersOnly) return result;
  const candidates = containers.filter(
    (candidate) => stopped(candidate) && !hasCacheHelperIdentity(candidate),
  );
  if (input.maxStoppedContainers !== undefined) candidates.sort((a, b) => a.id.localeCompare(b.id));
  const start = candidates.length ? (input.stoppedContainerOffset ?? 0) % candidates.length : 0;
  const batch = [...candidates.slice(start), ...candidates.slice(0, start)].slice(
    0,
    input.maxStoppedContainers,
  );
  for (const candidate of batch) {
    const projectId = candidate.labels?.[projectLabel];
    if (!projectId) {
      keep(candidate, 'No project identity; outside managed ownership');
      continue;
    }
    const maintenance =
      candidate.labels?.[componentLabel] === 'storage-maintenance' &&
      candidate.names?.some((name) => /^verity-query-[a-f0-9-]{36}$/.test(name));
    const project = projects.find((p) => p.id === projectId);
    const ownedSandbox =
      !relay(candidate) &&
      project?.containerName !== undefined &&
      candidate.names?.includes(project.containerName);
    // An orphan still needs identity labels; names or image ancestry alone are insufficient.
    if (
      !maintenance &&
      !relay(candidate) &&
      !ownedSandbox &&
      !candidate.labels?.[generationLabel]
    ) {
      keep(candidate, 'Container ownership is ambiguous');
      continue;
    }
    try {
      await input.withProjectMutation(projectId, async () => {
        const freshProjects = await input.listProjects();
        const latestProject = freshProjects.find((p) => p.id === projectId);
        if (
          !maintenance &&
          latestProject &&
          !['sleeping', 'absent', 'failed'].includes(latestProject.state)
        ) {
          keep(candidate, 'Project is active or changing state');
          return;
        }
        if (!maintenance && latestProject?.imageOverrideRef) {
          keep(candidate, 'Explicit project image override');
          return;
        }
        const current = (await docker.listContainers!()).find((c) => c.id === candidate.id);
        if (!current || !stopped(current) || current.imageId !== candidate.imageId) return;
        const inspect = await docker.inspectContainer(current.id);
        if (
          inspect.running ||
          inspect.status !== current.state ||
          !['exited', 'created', 'dead'].includes(inspect.status ?? '') ||
          inspect.imageId !== current.imageId
        )
          return;
        const since =
          !maintenance &&
          inspect.status !== 'created' &&
          latestProject?.state === 'sleeping' &&
          latestProject.sleepingSince
            ? latestProject.sleepingSince.getTime()
            : inspect.status === 'created'
              ? (current.created ?? NaN) * 1000
              : Date.parse(inspect.finishedAt ?? '');
        // A container that was only created may belong to a provision between
        // create and start, so pressure never shortens its wait.
        const relaxed = input.capacityPressure === true && inspect.status !== 'created';
        const grace = latestProject && !maintenance ? (relaxed ? CAPACITY_GRACE_MS : DAY) : 7 * DAY;
        if (!Number.isFinite(since) || since <= 0) {
          keep(current, 'Stop time is unknown');
          return;
        }
        if (now - since < grace) {
          keep(
            current,
            grace < DAY
              ? `Stopped-container grace period (${grace / 60_000} minutes)`
              : `Stopped-container grace period (${grace / DAY} days)`,
          );
          return;
        }
        if (!maintenance && latestProject && !superseded(current, await docker.listImages!())) {
          keep(current, 'No newer image in the managed repository');
          return;
        }
        // A relay is retired only after its sandbox generation is gone. A sleeping
        // project keeps a STOPPED sandbox whose wake adopts this exact relay by
        // name; removing the relay alone left that sandbox un-wakeable. Once the
        // sandbox itself is retired (earlier in this pass or later), the re-listing
        // here no longer finds it and the relay follows.
        if (
          relay(current) &&
          (await docker.listContainers!()).some(
            (c) =>
              c.labels?.[projectLabel] === projectId &&
              !relay(c) &&
              c.labels?.[generationLabel] === current.labels?.[generationLabel],
          )
        ) {
          keep(current, 'Relay generation still has a sandbox');
          return;
        }
        if (!latestProject && heldProjects.has(projectId)) return; // Project changed during the pass; retry next time.
        if (!input.dryRun) await docker.removeStoppedContainer!(current.id);
        result.removed.push(current.names?.[0] ?? current.id);
      });
    } catch (error) {
      result.errors.push(
        `${candidate.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return result;
}

/** Reconcile bootstrap containers after their consumers have completed initialization. */
export async function retireCompletedUpdateContainers(
  docker: Pick<DockerClient, 'listContainers' | 'inspectContainer' | 'removeStoppedContainer'>,
  completedDeployment?: { composeProject: string },
): Promise<string[]> {
  if (!docker.listContainers || !docker.removeStoppedContainer) return [];
  const removed: string[] = [];
  for (const c of await docker.listContainers()) {
    if (
      (c.state !== 'exited' && !(completedDeployment && c.state === 'created')) ||
      !['verity-agent-seed', 'verity-managed-data-init'].includes(c.labels?.[serviceLabel] ?? '')
    )
      continue;
    const project = c.labels?.[composeLabel];
    if (!project || (completedDeployment && project !== completedDeployment.composeProject))
      continue;
    const inspect = await docker.inspectContainer(c.id);
    if (
      inspect.running ||
      inspect.status !== c.state ||
      inspect.imageId !== c.imageId ||
      inspect.labels?.[serviceLabel] !== c.labels?.[serviceLabel] ||
      inspect.labels?.[composeLabel] !== project ||
      (inspect.status === 'exited' && inspect.exitCode !== 0)
    )
      continue;
    // Re-list at mutation time; the running consumer establishes successful bootstrap completion.
    const ready =
      completedDeployment !== undefined ||
      (await docker.listContainers()).some(
        (server) =>
          server.state === 'running' &&
          Number.isFinite(c.created) &&
          Number.isFinite(server.created) &&
          server.created! > c.created! &&
          (completedDeployment !== undefined || server.imageId !== c.imageId) &&
          server.labels?.[composeLabel] === project &&
          server.labels?.[serviceLabel] === 'verity-server',
      );
    if (!ready) continue;
    await docker.removeStoppedContainer(c.id);
    removed.push(c.names?.[0] ?? c.id);
  }
  return removed;
}

/** Called under the completed update's journal lease, after companion reconciliation. */
export async function retireCompletedHostPreparationJobs(
  docker: Pick<DockerClient, 'listContainers' | 'inspectContainer' | 'removeStoppedContainer'>,
  completed: { deploymentId: string; updateId: string; targetDigest: string },
): Promise<string[]> {
  if (!docker.listContainers || !docker.removeStoppedContainer) return [];
  const removed: string[] = [];
  const ownership = {
    'verity.managed-deployment-id': completed.deploymentId,
    'verity.update-id': completed.updateId,
    'verity.target-digest': completed.targetDigest,
  };
  for (const candidate of await docker.listContainers()) {
    const role = candidate.labels?.['verity.managed-role'];
    const stage = candidate.labels?.['verity.renewal-stage'];
    if (
      candidate.state !== 'exited' ||
      !['runtime-renewal', 'egress-provisioning'].includes(role ?? '') ||
      !['verify', 'install'].includes(stage ?? '') ||
      Object.entries(ownership).some(([key, value]) => candidate.labels?.[key] !== value)
    )
      continue;
    const inspect = await docker.inspectContainer(candidate.id);
    if (
      inspect.running ||
      inspect.status !== 'exited' ||
      inspect.exitCode !== 0 ||
      inspect.imageId !== candidate.imageId ||
      inspect.labels?.['verity.managed-role'] !== role ||
      inspect.labels?.['verity.renewal-stage'] !== stage ||
      Object.entries(ownership).some(([key, value]) => inspect.labels?.[key] !== value)
    )
      continue;
    // Never force-remove a helper that resumed after inspection, or delete its volumes.
    await docker.removeStoppedContainer(candidate.id);
    removed.push(candidate.names?.[0] ?? candidate.id);
  }
  return removed;
}

/** Each capacity pass leaves time for image reclamation, while rotating later work in. */
export function boundedContainerRetirement(
  cacheHelpersOnly: boolean,
  offset: number,
  capacityPressure = false,
) {
  return {
    cacheHelpersOnly,
    capacityPressure,
    maxHelperProjects: 8,
    helperProjectOffset: offset,
    maxStoppedContainers: 8,
    stoppedContainerOffset: offset,
  };
}
