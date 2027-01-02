import { DockerError, type DockerClient } from './docker.js';
import type { EventStore, ManagedDevServerInstanceRecord, ProjectRecord } from '@verity/store';
import type { ManagedDevServerLiveness } from './managed-dev-server-liveness.js';
import type { ManagedDevServerManagerOptions } from './managed-dev-server-manager.js';
import { isPausedServer } from './managed-dev-server-options.js';

/** Recovery must probe the replacement, never reuse pre-replacement liveness. */
export async function verifyRecoveryInstances(
  options: Pick<ManagedDevServerManagerOptions, 'store' | 'runtime'>,
  inSandbox: (project: ProjectRecord, userId: string | null) => Promise<ProjectRecord>,
  ids: readonly string[],
): Promise<Set<string>> {
  const verified = new Set<string>();
  // One listing answers for every server in the same container.
  const listings = new Map<string, ReturnType<typeof options.runtime.listListeningProcesses>>();
  for (const id of ids) {
    const instance = await options.store.managedDevServers.getInstance(id);
    if (instance?.desired !== 'running' || instance.state !== 'running') continue;
    const project = await options.store.getProject(instance.projectId);
    if (!project) continue;
    const target = await inSandbox(project, instance.lastRunUserId);
    let listing = listings.get(target.containerName);
    if (!listing) {
      listing = options.runtime.listListeningProcesses(target, { fresh: true });
      listings.set(target.containerName, listing);
    }
    const listeners = await listing;
    if (
      listeners.some(
        (listener) => listener.instanceId === id && listener.port === instance.sandboxPort,
      )
    )
      verified.add(id);
  }
  return verified;
}

const LIVENESS_REFRESH_TIMEOUT_MS = 5_000;
const refreshes = new WeakMap<ManagedDevServerLiveness, Map<string, Promise<void>>>();

/**
 * Verify a project's late servers now. Supervision walks every project in turn,
 * so on a busy Server a pass outlasts the short evidence lease and a perfectly
 * healthy server reads as unverified in between. Read-only on purpose: callers
 * hold or are about to take the project's mutation barrier, where restarting a
 * server would wait for itself. A server that is not found stays unverified.
 */
export function refreshLiveness(
  liveness: ManagedDevServerLiveness,
  servers: Pick<EventStore['managedDevServers'], 'listInstances'>,
  verifier: { verifyRecoveryInstances(ids: readonly string[]): Promise<ReadonlySet<string>> },
  projectId: string,
): Promise<void> {
  if (!liveness.unverified(projectId)) return Promise.resolve();
  const pending = refreshes.get(liveness) ?? new Map<string, Promise<void>>();
  refreshes.set(liveness, pending);
  const running = pending.get(projectId);
  if (running) return running;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = (async () => {
    const late = (await servers.listInstances({ projectId, desired: 'running' })).filter(
      (instance) => instance.state === 'running' && !liveness.verified(instance.id),
    );
    const found = await verifier.verifyRecoveryInstances(late.map((instance) => instance.id));
    for (const id of found) liveness.verify(id);
  })().catch(() => undefined);
  const bounded = Promise.race([
    work,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LIVENESS_REFRESH_TIMEOUT_MS);
    }),
  ]).finally(() => {
    clearTimeout(timer);
    pending.delete(projectId);
  });
  pending.set(projectId, bounded);
  return bounded;
}

export async function stopOrphanManagedProcesses(
  options: Pick<ManagedDevServerManagerOptions, 'store' | 'runtime'>,
  project: ProjectRecord,
  tags: ReadonlySet<string>,
): Promise<void> {
  // Rows may have been deleted or stopped while the sandbox was paused.
  const wanted = new Set(
    (
      await options.store.managedDevServers.listInstances({
        projectId: project.id,
        desired: 'running',
      })
    ).map((instance) => instance.id),
  );
  for (const tag of tags) {
    if (!wanted.has(tag))
      await options.runtime.stopManagedServer(project, tag).catch(() => undefined);
  }
}

export async function managedSiblingEnvironment(
  servers: EventStore['managedDevServers'],
  projectId: string,
  sessionId: string,
  exceptServerId: string,
): Promise<Record<string, string>> {
  const [entries, instances] = await Promise.all([
    servers.list(projectId),
    servers.listInstances({ sessionId }),
  ]);
  const env: Record<string, string> = {};
  for (const instance of instances) {
    if (instance.serverId === exceptServerId) continue;
    // A paused server comes back on the port it holds, in no particular order with this one.
    if (!['running', 'starting'].includes(instance.state) && !isPausedServer(instance)) continue;
    const entry = entries.find((value) => value.id === instance.serverId);
    if (entry)
      env[`VERITY_SERVER_${entry.nameKey}_URL`] =
        `http://127.0.0.1:${String(instance.sandboxPort)}`;
  }
  return env;
}

export async function isManagedSandboxRunning(
  docker: DockerClient,
  name: string,
): Promise<boolean> {
  try {
    return (await docker.inspectContainer(name)).running;
  } catch (error) {
    if (error instanceof DockerError && error.kind === 'container_not_found') return false;
    throw error;
  }
}

/** Stops a managed process unless its sandbox is confirmed gone. A deleted
 * sandbox has no process left to stop, so retrying it could never succeed and
 * would keep the instance marked running. */
export async function stopManagedServerUnlessGone(
  options: Pick<ManagedDevServerManagerOptions, 'runtime' | 'sandboxRunning'>,
  target: ProjectRecord,
  instanceId: string,
): Promise<void> {
  await options.runtime.stopManagedServer(target, instanceId).catch(async (error: unknown) => {
    if ((await options.sandboxRunning?.(target.containerName)) !== false) throw error;
  });
}

export async function stopPreviousManagedRun(
  options: Pick<ManagedDevServerManagerOptions, 'store' | 'runtime' | 'sandboxRunning'>,
  instance: ManagedDevServerInstanceRecord,
  inSandbox: (userId: string | null) => Promise<ProjectRecord>,
): Promise<ManagedDevServerInstanceRecord> {
  if (instance.previousRunSandboxUserId == null) return instance;
  const target = await inSandbox(instance.previousRunSandboxUserId || null);
  await stopManagedServerUnlessGone(options, target, instance.id);
  return (
    (await options.store.managedDevServers.updateInstance(instance.id, {
      previousRunSandboxUserId: null,
    })) ?? instance
  );
}

/** Why a managed server that should run is no longer counted as running. */
export function managedExitDetail(
  status: { alive: boolean; exitCode: number | null },
  silent: boolean,
  elsewherePort: number | undefined,
): string {
  if (!status.alive)
    return status.exitCode === null
      ? 'The server exited'
      : `The server exited with code ${String(status.exitCode)}`;
  if (silent) return 'Stopped answering on its port';
  return elsewherePort !== undefined
    ? `Did not answer on its port: it listens on ${String(elsewherePort)} instead. Use $PORT or {port} in the command.`
    : 'Did not answer on its port within 60 seconds';
}
