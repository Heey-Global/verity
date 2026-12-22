import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isLocalProject, type EventStore, type ProjectRecord } from '@verity/store';
import {
  CLAUDE_EGRESS_PLACEHOLDER,
  CODEX_EGRESS_PLACEHOLDER,
  connectionPlaceholder,
} from '@verity/vault';
import type { DockerClient } from '../docker.js';
import { containerPathFor } from '../project-backend.js';
import { projectRelayContainerName, projectSocketBindingName } from '../project-relay-identity.js';
import type { ProjectRepository } from '../project-repo-route.js';
import { codexGatewayConfig, projectClonePath } from '../provisioner.js';
import { assertQuerySandboxAllowed } from '../query-sandbox-policy.js';
import { withSleepingSessionGit } from '../sandbox-git.js';
import { sandboxIdentity } from '../sandbox-identity.js';
import { resolveTurnAccount, turnProviderOf } from '../turn-sandbox.js';
import type { ReviewMountSource } from './review-containers.js';
import { defaultRepositoryId, volumeSubpath, type ReviewLock } from './review-lock.js';
import type { ReviewCaller, ReviewProjectContext, ReviewRefusal } from './review-service.js';

export interface ReviewContextDeps {
  store: Pick<
    EventStore,
    | 'getSession'
    | 'getProject'
    | 'userProviderConnections'
    | 'sharedOpenCode'
    | 'projectSandboxes'
    | 'projectTeam'
  >;
  docker: Pick<
    DockerClient,
    | 'inspectContainer'
    | 'createContainer'
    | 'startContainer'
    | 'removeContainer'
    | 'pullImage'
    | 'imageExists'
  >;
  repositoryFor: (project: ProjectRecord) => Promise<ProjectRepository | undefined>;
  hostCloneRoot: string;
  /** This Server's agent-seed on the host: the review steps run from it. */
  agentSeedHostDir: string;
  /** The data volume the clones, relay sockets and knowledge live on. */
  dataVolume: { name: string; root: string };
  dockerBaseUrl?: string | undefined;
  admitImage?: ((ref: string) => Promise<string>) | undefined;
  /** Whether this process holds the relay of the caller's sandbox generation. */
  relayActive: (caller: ReviewCaller) => boolean;
  relayGid: number;
  /** Where it applies, the sandbox's own review cannot stand in for this Server's. */
  reviewLock?: ReviewLock | undefined;
}

/**
 * Builds what a review needs of one session, from the Server's own records:
 * the session's worktree and backend, the person's sandbox, the project's code
 * host and the gateway sockets of the sandbox generation the request came from.
 * Answers a sentence instead when the session cannot be reviewed.
 */
export function createReviewContext(deps: ReviewContextDeps) {
  return async (
    sessionId: string,
    caller: ReviewCaller,
  ): Promise<ReviewProjectContext | ReviewRefusal> => {
    try {
      assertQuerySandboxAllowed();
    } catch {
      return { refusal: 'This server runs no query containers.', fallback: true };
    }
    const session = await deps.store.getSession(sessionId);
    if (!session || session.projectId !== caller.projectId)
      return { refusal: 'The session is not in this project.' };
    if (!session.worktree) return { refusal: 'The session has no worktree to review.' };
    const project = await deps.store.getProject(caller.projectId);
    if (!project) return { refusal: 'The project is unavailable.' };
    // Without a code host there is no default branch to review against: such a
    // project keeps the review in its sandbox.
    if (isLocalProject(project))
      return { refusal: 'This project has no code host to review against.', fallback: true };
    const hostRoot = projectClonePath(deps.hostCloneRoot, project);
    const cloneSubpath = volumeSubpath(deps.dataVolume.root, hostRoot);
    if (cloneSubpath === undefined)
      return { refusal: 'The project clone is not on the data volume.', fallback: true };
    let containerWorktree: string;
    try {
      containerWorktree = containerPathFor(session.worktree, hostRoot, '/work');
    } catch {
      return { refusal: 'The session worktree is outside the project clone.' };
    }
    const sandbox = sandboxIdentity(project, caller);
    const inspect = await deps.docker
      .inspectContainer(sandbox.containerName)
      .catch(() => undefined);
    if (!inspect?.running) return { refusal: 'The sandbox is not running.' };
    // Admission applies whenever it is configured; an image it cannot check is none.
    const image = deps.admitImage
      ? inspect.image
        ? await deps.admitImage(inspect.image).catch(() => undefined)
        : undefined
      : (inspect.imageId ?? inspect.image);
    // Under the review lock a push needs this Server's receipt, so the sandbox's
    // own review would only end in a refused push: the review waits instead.
    const locked = deps.reviewLock?.applies(project) === true;
    // Under the lock the review waits a while for the image check, then lets the
    // sandbox review the pinned head (CodeReviewService); without it the sandbox
    // reviews at once.
    if (!image && !locked) return { refusal: 'The sandbox image is unavailable.', fallback: true };

    const provider = turnProviderOf(session.model ?? '');
    const accountFor = (kind: 'claude' | 'codex') =>
      resolveTurnAccount(
        deps.store,
        { userId: caller.userId, projectDefault: caller.projectDefault },
        kind,
        sessionId,
        session.model ?? undefined,
      );
    // OpenCode has no gateway of its own for a reviewer; its sessions are
    // reviewed through Codex, or through Claude when the person has no Codex.
    let backend: 'claude' | 'codex' = provider === 'claude' ? 'claude' : 'codex';
    let account = await accountFor(backend);
    if (account.refusal !== undefined && provider === 'opencode') {
      const claude = await accountFor('claude');
      if (claude.refusal === undefined) {
        backend = 'claude';
        account = claude;
      }
    }
    if (account.refusal !== undefined && provider !== 'opencode')
      return { refusal: account.refusal };
    const connectorPort = Number(
      (inspect.env ?? [])
        .find((entry) => entry.startsWith('VERITY_CLAUDE_CONNECTOR_PORT='))
        ?.slice('VERITY_CLAUDE_CONNECTOR_PORT='.length),
    );
    // What keeps this Server from reviewing here, decided only after the branch is
    // known: a branch that waits for a person is refused before any fallback.
    const unavailable =
      account.refusal !== undefined
        ? // An OpenCode session without a Codex account of its own to review on.
          account.refusal
        : !Number.isInteger(connectorPort) || connectorPort < 1
          ? 'The sandbox has no egress connector.'
          : undefined;
    const connectionId = 'connectionId' in account ? account.connectionId : undefined;
    const placeholder = (base: string) =>
      connectionId === undefined ? base : connectionPlaceholder(base, connectionId);
    const reviewerEnv =
      unavailable !== undefined
        ? []
        : backend === 'claude'
          ? [`VERITY_REVIEW_CLAUDE_TOKEN=${placeholder(CLAUDE_EGRESS_PLACEHOLDER)}`]
          : [
              `VERITY_REVIEW_CODEX_CONFIG=${codexGatewayConfig(connectorPort)}`,
              // The session's own Codex account, as its turns name it to the gateway.
              `VERITY_REVIEW_CODEX_PLACEHOLDER=${placeholder(CODEX_EGRESS_PLACEHOLDER)}`,
            ];

    const binding = projectSocketBindingName(caller);
    const sockets = (['claude', 'codex'] as const).flatMap((kind) => {
      const directory = join(deps.dataVolume.root, 'relay', kind, binding);
      if (!existsSync(join(directory, `${kind}.sock`))) return [];
      const subpath = volumeSubpath(deps.dataVolume.root, directory);
      const source: ReviewMountSource | undefined =
        subpath === undefined
          ? undefined
          : { kind: 'volume', volume: deps.dataVolume.name, subpath };
      return source ? [{ kind, source }] : [];
    });
    const relayActive = deps.relayActive(caller);
    const relayHost = projectRelayContainerName(caller);
    // The review's relay runs the way the project relay does: with its runtime,
    // which may open the gateway sockets, and its identity, which holds their group.
    const relayContainer = relayActive
      ? await deps.docker.inspectContainer(relayHost).catch(() => undefined)
      : undefined;
    const relay =
      relayContainer?.running && relayContainer.user?.endsWith(`:${String(deps.relayGid)}`)
        ? {
            user: relayContainer.user,
            ...(relayContainer.runtime ? { runtime: relayContainer.runtime } : {}),
          }
        : undefined;
    const gateway =
      relay && sockets.some(({ kind }) => kind === backend)
        ? { relayHost, relay, sockets }
        : undefined;
    // A running relay without the reviewer's gateway will not grow one; a relay
    // that is down will come back.
    // A running relay outside the socket group could not reach the gateway either.
    const missing =
      unavailable ??
      ((relay && gateway === undefined) || (relayContainer?.running && !relay)
        ? 'This server has no gateway for the reviewer in this sandbox.'
        : undefined);

    const repository = async () => {
      const found = await deps.repositoryFor(project);
      if (!found) throw new Error('the code host connection is unavailable');
      return found.operations;
    };
    return {
      worktree: session.worktree,
      withQueryGit: (operation) => {
        assertQuerySandboxAllowed();
        return withSleepingSessionGit(
          {
            docker: deps.docker,
            templateContainer: sandbox.containerName,
            admitImage: deps.admitImage,
            projectId: project.id,
            hostRoot,
            dockerBaseUrl: deps.dockerBaseUrl,
            dataVolume: deps.dataVolume,
          },
          operation,
        );
      },
      base: {
        image: image ?? '',
        ...(inspect.runtime ? { runtime: inspect.runtime } : {}),
        ...(inspect.securityOpt ? { securityOpt: inspect.securityOpt } : {}),
        ...(inspect.ulimits ? { ulimits: inspect.ulimits } : {}),
        ...(inspect.memoryBytes ? { memoryBytes: inspect.memoryBytes } : {}),
        ...(inspect.memorySwapBytes !== undefined
          ? { memorySwapBytes: inspect.memorySwapBytes }
          : {}),
        ...(inspect.nanoCpus ? { nanoCpus: inspect.nanoCpus } : {}),
        ...(inspect.pidsLimit ? { pidsLimit: inspect.pidsLimit } : {}),
      },
      clone: { kind: 'volume', volume: deps.dataVolume.name, subpath: cloneSubpath },
      containerWorktree,
      seedHostDir: deps.agentSeedHostDir,
      repositoryId: defaultRepositoryId(project.id),
      locked,
      defaultBranch: async () => (await repository()).defaultBranch(),
      branchHead: async (branch) => (await repository()).branchHead(branch),
      sandboxContainer: sandbox.containerName,
      gateway,
      backend,
      reviewerEnv,
      ...(missing === undefined ? {} : { unavailable: missing }),
      ...(image ? {} : { transient: 'The sandbox image cannot be checked' }),
    };
  };
}
