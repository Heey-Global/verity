import { isAbsolute, relative, sep } from 'node:path';
import { isLocalProject, type EventStore, type ProjectRecord } from '@verity/store';
import type { DockerClient } from '../docker.js';
import type { EmbeddedServerConfig } from '../embedded-types.js';
import { projectClonePath } from '../provisioner.js';
import type { ProjectPullRequestBackend } from '../project-pull-requests.js';

/** A path below the data volume as a subpath of it, or nothing when it escapes. */
export function volumeSubpath(root: string, path: string): string | undefined {
  const subpath = relative(root, path);
  return subpath === '' || subpath === '..' || subpath.startsWith(`..${sep}`) || isAbsolute(subpath)
    ? undefined
    : subpath;
}

/** The receipts' id of a project's own repository, as the review records it. */
export const defaultRepositoryId = (projectId: string) => `default:${projectId}`;

export const REVIEW_LOCK_MERGE_REFUSAL =
  'The pull request head has no passed Verity review. Ask the agent to run `verity review run` for it.';

/**
 * The Server's review lock (docs/code-review-receipts.md). Where the Server
 * reviews a project's code itself, only a head with a cleared receipt — passed,
 * or overridden by a person — leaves the sandbox or is merged by Verity. Where
 * it cannot, the sandbox's own review stays in charge and nothing is locked.
 */
export interface ReviewLock {
  /** Whether the Server reviews this project's own repository itself. */
  applies(project: ProjectRecord): boolean;
  /**
   * Lets a head pass that this Server found it can never review — no reviewer
   * account, no egress connector — so the sandbox's own review stands for it.
   * Kept in memory: after a restart the next review attempt records it again.
   */
  exempt(projectId: string, head: string): void;
  exempted(projectId: string, head: string): boolean;
}

/** The heads among `heads` the lock holds back in the project's own repository. */
export async function unreviewedHeads(
  lock: ReviewLock | undefined,
  store: { codeReviews: Pick<EventStore['codeReviews'], 'clearedHeads'> },
  project: ProjectRecord,
  heads: readonly string[],
): Promise<string[]> {
  if (lock === undefined || !lock.applies(project)) return [];
  const open = heads.filter((head) => !lock.exempted(project.id, head));
  if (open.length === 0) return [];
  const cleared = await store.codeReviews.clearedHeads(
    project.id,
    defaultRepositoryId(project.id),
    open,
  );
  return open.filter((head) => !cleared.has(head));
}

/**
 * Whether a head the lock holds back may merge anyway because only listed
 * dependency automation ever moved its branch (code-review/automation-merge).
 * Any failure to tell keeps the lock.
 */
export async function automationClearsHead(
  backend: Pick<ProjectPullRequestBackend, 'automationOnlyHead'> | undefined,
  project: ProjectRecord,
  branch: string,
  head: string,
): Promise<boolean> {
  if (backend?.automationOnlyHead === undefined) return false;
  return backend.automationOnlyHead(project, branch, head).catch(() => false);
}

/** How long an exemption lasts, and how many the Server keeps at most. */
const EXEMPTION_TTL_MS = 24 * 60 * 60_000;
const EXEMPTION_LIMIT = 10_000;

/**
 * The lock of a Server that runs reviews: project relays (whose gateways the
 * reviewer uses), the data volume and a Docker client able to run the review
 * containers. Without them every review falls back to the sandbox, so nothing
 * is locked.
 */
export function createServerReviewLock(
  config: Pick<
    EmbeddedServerConfig,
    'projectRelayImage' | 'hostCloneRoot' | 'dataVolume' | 'dataVolumeRoot'
  >,
  docker:
    | Pick<DockerClient, 'waitContainer' | 'containerLogs' | 'ensureVolume' | 'removeVolume'>
    | undefined,
  now: () => number = Date.now,
): ReviewLock | undefined {
  const { hostCloneRoot, dataVolume, dataVolumeRoot } = config;
  if (
    (config.projectRelayImage ?? '').trim().length === 0 ||
    !hostCloneRoot ||
    !dataVolume ||
    !dataVolumeRoot ||
    !docker?.waitContainer ||
    !docker.containerLogs ||
    !docker.ensureVolume ||
    !docker.removeVolume
  )
    return undefined;
  // Insertion order is expiry order: every entry lives equally long.
  const exemptions = new Map<string, number>();
  const key = (projectId: string, head: string) => `${projectId}\0${head}`;
  return {
    applies: (project) =>
      !isLocalProject(project) &&
      volumeSubpath(dataVolumeRoot, projectClonePath(hostCloneRoot, project)) !== undefined,
    exempt(projectId, head) {
      const id = key(projectId, head);
      exemptions.delete(id);
      exemptions.set(id, now() + EXEMPTION_TTL_MS);
      for (const [oldest, expires] of exemptions) {
        if (exemptions.size <= EXEMPTION_LIMIT && expires > now()) break;
        exemptions.delete(oldest);
      }
    },
    exempted(projectId, head) {
      const expires = exemptions.get(key(projectId, head));
      return expires !== undefined && expires > now();
    },
  };
}
