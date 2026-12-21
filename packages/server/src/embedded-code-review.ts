import type { ReviewLock } from './code-review/review-lock.js';
import { DEFAULT_AGENT_SEED_SOURCE } from './sandbox-standard-mounts.js';
import type { DockerClient } from './docker.js';
import type { EmbeddedServerConfig } from './embedded-types.js';
import type { ProjectRelayLifecycle } from './project-relay-lifecycle.js';
import type { ServerDeps } from './server-deps.js';

/**
 * The Server's code review needs the data volume — clones, relay sockets and
 * knowledge live there — and the relay of the requesting sandbox generation.
 * Without either it stays off and its route answers 503.
 */
export function createEmbeddedCodeReview(
  config: Pick<
    EmbeddedServerConfig,
    | 'hostCloneRoot'
    | 'dataVolume'
    | 'dataVolumeRoot'
    | 'dockerBaseUrl'
    | 'admitProjectImageOverride'
    | 'projectRelayGid'
    | 'agentSeedHostPath'
  >,
  docker: DockerClient | undefined,
  relay: () => ProjectRelayLifecycle | undefined,
  reviewLock?: ReviewLock,
): Pick<ServerDeps, 'codeReview'> {
  const { hostCloneRoot, dataVolume, dataVolumeRoot } = config;
  if (!docker || !hostCloneRoot || !dataVolume || !dataVolumeRoot) return {};
  const admit = config.admitProjectImageOverride;
  return {
    codeReview: {
      docker,
      hostCloneRoot,
      // The same seed the provisioner hands new sandboxes.
      agentSeedHostDir: config.agentSeedHostPath ?? DEFAULT_AGENT_SEED_SOURCE,
      dataVolume: { name: dataVolume, root: dataVolumeRoot },
      dockerBaseUrl: config.dockerBaseUrl,
      admitImage: admit === undefined ? undefined : (ref) => admit(ref),
      relayActive: (caller) =>
        relay()?.isActive(
          {
            projectId: caller.projectId,
            userId: caller.userId,
            projectDefault: caller.projectDefault,
          },
          caller.containerGeneration,
        ) === true,
      relayGid: config.projectRelayGid ?? 65532,
      reviewLock,
    },
  };
}
