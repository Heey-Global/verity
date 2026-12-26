import type { EventStore, ProjectRecord } from '@verity/store';

import type { GitOutput } from './branches.js';
import { DockerError, type DockerClient } from './docker.js';
import { PROJECT_RUNSC_RUNTIME } from './gvisor-runtime-config.js';
import type { MaintenanceNetwork } from './maintenance-network.js';
import { MaintenanceImageError, type MaintenanceImages } from './maintenance-image.js';
import {
  gitAuthHeader,
  projectClonePath,
  type ProjectImageRefSource,
  type Provisioner,
} from './provisioner.js';
import {
  createSandboxGit,
  SandboxUnavailableError,
  withSleepingSessionGit,
} from './sandbox-git.js';
import { storageHold, type SessionStorage } from './session-storage.js';

type StorageDeps = ConstructorParameters<typeof SessionStorage>[0];
type HoldInput = Parameters<typeof storageHold>[0];

// A failed exec can include the authentication header in its command line.
// Treat stderr as an untrusted diagnostic hint only. Never return it or let
// the classification decide whether retirement is safe.
function fetchFailure(error: unknown) {
  if (error instanceof SandboxUnavailableError) return 'sandbox-unavailable';
  if (!(error instanceof Error)) return 'unknown';
  if ('killed' in error && error.killed === true && 'signal' in error && error.signal === 'SIGTERM')
    return 'timeout';
  if (!('stderr' in error) || typeof error.stderr !== 'string') return 'unknown';
  const detail = error.stderr.slice(0, 8192);
  if (
    /cannot (open .*FETCH_HEAD|lock ref)|not a git repository|dubious ownership|unable to (write|create) .*\.git|read-only file system|no space left on device/i.test(
      detail,
    )
  )
    return 'local-git';
  if (
    /authentication failed|could not read (username|password)|requested URL returned error: (401|403)\b|permission denied \(publickey/i.test(
      detail,
    )
  )
    return 'permission';
  if (/timed out|operation timeout/i.test(detail)) return 'timeout';
  if (
    /could not resolve (host|proxy)|failed to connect|network is unreachable|connection (reset|refused)|SSL certificate problem/i.test(
      detail,
    )
  )
    return 'network';
  return 'unknown';
}

/**
 * How session storage reaches a project: `mutate` runs a worktree change under the
 * project's exclusive mutation and refuses while a dev server or preview needs it,
 * starting a maintenance image for a sleeping project whose container is gone;
 * `withGit` runs Git in the running sandbox, or in a short-lived one beside a
 * sleeping project, with the project's token only on fetches.
 */
export function sessionStorageAccess(deps: {
  store: Pick<EventStore, 'getProject' | 'listPublicPreviewShares'> &
    Partial<Pick<EventStore, 'listDevServers'>>;
  docker: DockerClient;
  provisioner: Required<Pick<Provisioner, 'withProjectExclusiveMutation'>>;
  withStorageProjectMutation: <T>(
    projectId: string,
    run: () => Promise<T>,
    options?: { sessionId?: string | undefined },
  ) => Promise<T>;
  /** Read on use: the dev server manager is created after session storage. */
  devServers: () => HoldInput['devServers'];
  localPreviews:
    | (NonNullable<HoldInput['localPreviews']> & {
        withSessionStorageMutation?<T>(sessionId: string, run: () => Promise<T>): Promise<T>;
      })
    | undefined;
  preparedWorktreeImages: Map<string, string>;
  defaultProjectImage: ProjectImageRefSource;
  admitImage?: ((ref: string) => Promise<string>) | undefined;
  maintenanceImages: MaintenanceImages | undefined;
  projectTokenMint: (project: ProjectRecord) => Promise<string | undefined>;
  /** The guarded network for a Git helper beside a sleeping project. */
  maintenanceNetwork?: ((projectId: string) => Promise<MaintenanceNetwork>) | undefined;
  hostCloneRoot: string;
  dockerBaseUrl: string;
  dataVolume: string | undefined;
  dataVolumeRoot: string | undefined;
}): Pick<StorageDeps, 'mutate' | 'mutateSession' | 'withGit'> {
  const {
    store: eventStore,
    docker: projectDocker,
    provisioner,
    withStorageProjectMutation,
    preparedWorktreeImages,
    defaultProjectImage,
    maintenanceImages,
    dataVolumeRoot,
  } = deps;
  const cachedProjectTokenMint = deps.projectTokenMint;
  /** The project's public shares with the session each dev server previews,
   *  read only when a share names a dev server rather than a session. */
  const publicServing = async (
    projectId: string,
  ): Promise<Pick<HoldInput, 'publicShares' | 'devServerSessions'>> => {
    const publicShares = await eventStore.listPublicPreviewShares(projectId);
    if (!publicShares.some((share) => !share.sessionId && share.devServerId))
      return { publicShares };
    const servers = await eventStore.listDevServers?.(projectId);
    return {
      publicShares,
      ...(servers
        ? {
            devServerSessions: new Map(
              servers.map((server) => [server.id, server.previewSessionId] as const),
            ),
          }
        : {}),
    };
  };
  const config = {
    hostCloneRoot: deps.hostCloneRoot,
    dockerBaseUrl: deps.dockerBaseUrl,
    dataVolume: deps.dataVolume,
  };
  return {
    // One session's dependency steps: that session's dev servers and previews
    // hold them, other sessions' turns do not. A sleeping project has no sandbox
    // for Git here and goes through `mutate` and its maintenance image instead.
    mutateSession: async (projectId, sessionId, operation, signal) => {
      if ((await eventStore.getProject(projectId))?.state !== 'active')
        throw new Error('Project sandbox is not running');
      // Not the project storage mutation: its preview wrappers refuse while any
      // session of the project has a preview, which kept every idle sibling of a
      // previewing session in place. This fence covers this session's local
      // previews; the hold below covers its own and project-level public shares.
      const fenced = deps.localPreviews?.withSessionStorageMutation?.bind(deps.localPreviews);
      const run = async () => {
        const hold = storageHold({
          projectId,
          sessionId,
          devServers: deps.devServers(),
          localPreviews: deps.localPreviews,
          ...(await publicServing(projectId)),
        });
        if (hold) throw new Error(hold);
        signal?.throwIfAborted();
        await operation();
      };
      await (fenced ? fenced(sessionId, run) : run());
    },
    mutate: async (projectId, sessionId, operation, signal) => {
      const run = (imageId?: string, recheck?: () => Promise<void>) =>
        // Wait for the project owner before taking preview locks: that owner
        // may itself need preview teardown in order to finish.
        provisioner.withProjectExclusiveMutation(
          projectId,
          () =>
            withStorageProjectMutation(
              projectId,
              async () => {
                const hold = storageHold({
                  projectId,
                  sessionId,
                  devServers: deps.devServers(),
                  localPreviews: deps.localPreviews,
                  ...(await publicServing(projectId)),
                });
                if (hold) throw new Error(hold);
                await recheck?.();
                if (imageId) preparedWorktreeImages.set(projectId, imageId);
                try {
                  await operation();
                } finally {
                  preparedWorktreeImages.delete(projectId);
                }
              },
              // One session's worktree: the preview fences refuse only for
              // that session's previews; the hold above decides its shares.
              sessionId ? { sessionId } : {},
            ),
          sessionId ? new Set([sessionId]) : undefined,
          signal,
        );
      const project = await eventStore.getProject(projectId);
      // A settled project without a sandbox container (retired while asleep, or
      // a failed or absent project) reaches Git through a maintenance image.
      // Only `sleeping` qualified, so a failed project's worktrees met
      // `container_not_found` on every pass and were never collected.
      if (project && ['sleeping', 'failed', 'absent'].includes(project.state)) {
        const parent = await projectDocker
          .inspectContainer(project.containerName)
          .catch((error: unknown) => {
            if (error instanceof DockerError && error.kind === 'container_not_found')
              return undefined;
            throw error;
          });
        if (!parent) {
          const selected =
            typeof defaultProjectImage === 'function'
              ? await defaultProjectImage()
              : defaultProjectImage;
          if (!selected || !maintenanceImages) throw new MaintenanceImageError('image-unavailable');
          return maintenanceImages.withImage(
            selected,
            (image, recheck) => run(image.id, recheck),
            signal,
          );
        }
      }
      return run();
    },
    withGit: async (project, operation) => {
      if (config.dataVolume && !dataVolumeRoot) throw new Error('Data volume root is unavailable');
      const containerName = project.containerName;
      const hostRoot = projectClonePath(config.hostCloneRoot, project);
      const inspect = await projectDocker
        .inspectContainer(containerName)
        .catch((error: unknown) => {
          if (error instanceof DockerError && error.kind === 'container_not_found') return null;
          throw error;
        });
      const authenticated = async (git: GitOutput) =>
        operation(async (args) => {
          if (!args.includes('fetch')) return git(args);
          // Keep provider credentials out of persistent Git config and cleanup reports.
          if (project.kind === 'forgejo')
            throw new Error('Forgejo retirement fetch is unavailable; worktree retained');
          let token: string | undefined;
          try {
            if (project.kind !== 'local') token = await cachedProjectTokenMint(project);
          } catch {
            throw new Error('Retirement remote verification failed [token]; worktree retained');
          }
          try {
            return await git([
              ...(token
                ? ['-c', `http.https://github.com/.extraHeader=${gitAuthHeader(token)}`]
                : []),
              ...args,
            ]);
          } catch (error) {
            // eslint-disable-next-line preserve-caught-error -- the raw cause may contain the Git authorization header.
            throw new Error(
              `Retirement remote verification failed [${fetchFailure(error)}]; worktree retained`,
            );
          }
        });
      if (!inspect?.running)
        return withSleepingSessionGit(
          {
            docker: projectDocker,
            templateContainer: containerName,
            admitImage: deps.admitImage,
            projectId: project.id,
            hostRoot,
            dockerBaseUrl: config.dockerBaseUrl,
            maintenance: {
              ...(deps.maintenanceNetwork
                ? { attachment: await deps.maintenanceNetwork(project.id) }
                : {}),
              ...(preparedWorktreeImages.has(project.id)
                ? {
                    fallback: {
                      imageId: preparedWorktreeImages.get(project.id)!,
                      runtime: PROJECT_RUNSC_RUNTIME,
                      memoryBytes: 512 * 1024 ** 2,
                      nanoCpus: 1_000_000_000,
                      pidsLimit: 128,
                    },
                  }
                : {}),
            },
            ...(config.dataVolume && dataVolumeRoot
              ? { dataVolume: { name: config.dataVolume, root: dataVolumeRoot } }
              : {}),
          },
          authenticated,
        );
      return authenticated(
        createSandboxGit({
          containerName,
          hostRoot,
          dockerBaseUrl: config.dockerBaseUrl,
          inspect: () => projectDocker.inspectContainer(containerName),
          timeoutMs: 15_000,
        }),
      );
    },
  };
}
