import type { ProjectRecord } from '@verity/store';
import type { EmbeddedServerConfig } from './embedded-types.js';
import type { ServerDeps } from './server-deps.js';
import { DockerError, type DockerClient } from './docker.js';
import { projectClonePath, type DevcontainerFeatureSource } from './provisioner.js';
import type { LocalNetworkGuard } from './local-network-guard.js';
import { DockerExecBackend } from './project-backend.js';
import { createSandboxGit } from './sandbox-git.js';
import { projectSettingsEnv } from './project-settings-env.js';
import { DockerProjectRuntime, type DockerProjectRuntimeOptions } from './project-runtime.js';
import type { ProjectEgressLifecycle } from './project-egress-lifecycle.js';
import { containerGenerationOf, PROJECT_ID_LABEL } from './project-relay-migration.js';
import { projectNetworkName } from './sandbox-identity.js';
import { resolvePublicOciImageVersion } from './oci-ref.js';
import { createSandboxUpdateChecker } from './sandbox-updates.js';

export function createEmbeddedProjectRuntimeBindings(ctx: {
  config: Pick<
    EmbeddedServerConfig,
    | 'defaultProjectImageVersion'
    | 'repoDir'
    | 'dockerBaseUrl'
    | 'hostCloneRoot'
    | 'enableProjectRuntime'
  >;
  projectDocker: DockerClient | undefined;
  projectEgress: ProjectEgressLifecycle | undefined;
  localNetwork: LocalNetworkGuard | undefined;
  defaultProjectImage: Parameters<typeof createSandboxUpdateChecker>[0]['defaultProjectImage'];
  devcontainerFeature: Extract<DevcontainerFeatureSource, () => unknown> | undefined;
  provisioner: ServerDeps['provisioner'];
  projectSandboxLifecycleTelemetry: ServerDeps['projectSandboxLifecycleTelemetry'];
  resolvePreviewUser: NonNullable<DockerProjectRuntimeOptions['resolveUser']>;
}): Pick<
  ServerDeps,
  | 'projectSandboxProtection'
  | 'projectEgressGeneration'
  | 'projectEgressResolve'
  | 'projectEgressDestinations'
  | 'localNetwork'
  | 'sandboxUpdates'
  | 'workspaceDir'
  | 'provisioner'
  | 'projectSandboxLifecycleTelemetry'
  | 'projectCloneRoot'
  | 'projectWorktreeBranchesOnly'
  | 'projectBackend'
  | 'sandboxGit'
  | 'projectRuntime'
> {
  const {
    config,
    projectDocker,
    defaultProjectImage,
    devcontainerFeature,
    provisioner,
    projectSandboxLifecycleTelemetry,
    resolvePreviewUser,
  } = ctx;
  return {
    ...(ctx.localNetwork ? { localNetwork: ctx.localNetwork } : {}),
    ...(ctx.projectEgress
      ? {
          projectEgressResolve: ctx.projectEgress.resolveDirect.bind(ctx.projectEgress),
          projectEgressDestinations: ctx.projectEgress.destinationStates.bind(ctx.projectEgress),
        }
      : {}),
    projectEgressGeneration: async (projectId) =>
      (await ctx.projectEgress?.current(projectId))?.generation,
    ...(projectDocker !== undefined
      ? {
          projectSandboxProtection: async (project: ProjectRecord) => {
            const inspect = await projectDocker
              .inspectContainer(project.containerName)
              .catch((error: unknown) => {
                if (error instanceof DockerError && error.kind === 'container_not_found')
                  return null;
                throw error;
              });
            if (!inspect?.running) return 'stopped' as const;
            if (inspect.labels?.[PROJECT_ID_LABEL] !== project.id) return 'unknown' as const;
            const networks = Object.keys(inspect.networks ?? {});
            if (networks.length !== 1) return 'unknown' as const;
            if (networks[0] === projectNetworkName(project.id)) return 'open' as const;
            const binding = await ctx.projectEgress?.current(project.id);
            return binding &&
              binding.generation === containerGenerationOf(inspect) &&
              binding.networkName === networks[0]
              ? ('protected' as const)
              : ('unknown' as const);
          },
        }
      : {}),
    ...(projectDocker !== undefined
      ? {
          sandboxUpdates: createSandboxUpdateChecker({
            docker: projectDocker,
            defaultProjectImage,
            defaultProjectImageVersion: config.defaultProjectImageVersion,
            freshProjectImageVersion: (ref) =>
              resolvePublicOciImageVersion(ref, AbortSignal.timeout(10_000)),
            toolkitFeatureRef:
              devcontainerFeature === undefined
                ? undefined
                : async () => (await devcontainerFeature())?.ref,
          }),
        }
      : {}),
    // Repo root reserved for the human/main session — the server's delete path
    // never removes it (#105 safety guard); sessions always run in their own worktree.
    ...(config.repoDir !== undefined ? { workspaceDir: config.repoDir } : {}),
    // Multi-repo fleet-registry provisioner + deprovisioner (§19.3/#19.8). Absent →
    // the `project` field on POST /sessions and POST /projects/:id/deprovision
    // both return 503 (the mobile picker hides the fleet-registry UI).
    ...(provisioner !== undefined ? { provisioner } : {}),
    ...(provisioner !== undefined ? { projectSandboxLifecycleTelemetry } : {}),
    ...(config.dockerBaseUrl !== undefined && config.hostCloneRoot !== undefined
      ? { projectCloneRoot: config.hostCloneRoot }
      : {}),
    ...(!config.repoDir && config.hostCloneRoot !== undefined
      ? { projectWorktreeBranchesOnly: true }
      : {}),
    ...(config.dockerBaseUrl !== undefined && config.hostCloneRoot !== undefined
      ? {
          projectBackend: (project: ProjectRecord, selected, settings) =>
            new DockerExecBackend({
              containerName: project.containerName,
              hostProjectRoot: projectClonePath(config.hostCloneRoot as string, project),
              dockerBaseUrl: config.dockerBaseUrl,
              backend: selected,
              containerEnv: projectSettingsEnv(settings),
            }),
          // Git for the GitHub-free merge, run inside the project's own container.
          // Same shape as the backend above on purpose: the merge touches a clone the
          // session owns, so it must execute where the session's own code executes.
          // The daemon distinguishes stopped sandboxes from failed Git commands.
          ...(projectDocker !== undefined
            ? {
                sandboxGit: (project: ProjectRecord, clonePath: string) =>
                  createSandboxGit({
                    containerName: project.containerName,
                    hostRoot: clonePath,
                    dockerBaseUrl: config.dockerBaseUrl,
                    // Trust daemon state rather than repository-controlled Git output.
                    inspect: () => projectDocker.inspectContainer(project.containerName),
                  }),
              }
            : {}),
          ...(config.enableProjectRuntime === true
            ? {
                projectRuntime: new DockerProjectRuntime({
                  resolveUser: resolvePreviewUser,
                  dockerBaseUrl: config.dockerBaseUrl,
                }),
              }
            : {}),
        }
      : {}),
  };
}
