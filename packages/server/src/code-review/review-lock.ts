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

/** A pull request head the app shows, with whether dependency automation opened it. */
export interface DisplayedHead {
  branch: string;
  head: string;
  /** Only these are asked whether automation alone moved their branch. */
  automation: boolean;
}

/** Remembers the code host's verdict on automation-only heads. */
export interface AutomationVerdicts {
  get(key: string): boolean | undefined;
  set(key: string, value: boolean): void;
}

const AUTOMATION_VERDICT_LIMIT = 2_000;
/** A head automation alone moved stays so; "no" may be a failed read, so it is asked again. */
const AUTOMATION_NO_TTL_MS = 10 * 60_000;

/** A bounded cache of automation verdicts, oldest dropped first. */
export function automationVerdictCache(now: () => number = Date.now): AutomationVerdicts {
  const verdicts = new Map<string, { value: boolean; at: number }>();
  return {
    get(key) {
      const entry = verdicts.get(key);
      if (entry === undefined) return undefined;
      if (!entry.value && now() - entry.at >= AUTOMATION_NO_TTL_MS) {
        verdicts.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      verdicts.delete(key);
      verdicts.set(key, { value, at: now() });
      for (const oldest of verdicts.keys()) {
        if (verdicts.size <= AUTOMATION_VERDICT_LIMIT) break;
        verdicts.delete(oldest);
      }
    },
  };
}

/**
 * The displayed heads Verity would refuse to merge for lack of a receipt, by
 * the same checks as the merge itself (`unreviewedHeads`, then
 * `automationClearsHead`), so the app never offers a merge the Server refuses.
 * Only the project's own repository is locked; `undefined` means the lock does
 * not apply, so the app shows no review state at all.
 */
export async function headsWithoutReceipt(
  lock: ReviewLock | undefined,
  store: { codeReviews: Pick<EventStore['codeReviews'], 'clearedHeads'> },
  backend: Pick<ProjectPullRequestBackend, 'automationOnlyHead'> | undefined,
  project: ProjectRecord,
  heads: readonly DisplayedHead[],
  verdicts: AutomationVerdicts,
): Promise<ReadonlySet<string> | undefined> {
  if (lock === undefined || !lock.applies(project)) return undefined;
  let open: Set<string>;
  try {
    open = new Set(
      await unreviewedHeads(
        lock,
        store,
        project,
        heads.map((entry) => entry.head),
      ),
    );
  } catch {
    // Unreadable receipts: show the list as before; the merge route still decides.
    return undefined;
  }
  await Promise.all(
    heads
      .filter((entry) => entry.automation && open.has(entry.head))
      .map(async (entry) => {
        const key = `${project.id}\0${entry.branch}\0${entry.head}`;
        let cleared = verdicts.get(key);
        if (cleared === undefined) {
          cleared = await automationClearsHead(backend, project, entry.branch, entry.head);
          verdicts.set(key, cleared);
        }
        if (cleared) open.delete(entry.head);
      }),
  );
  return open;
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

/**
 * The statuses with `reviewHead` set for each open pull request of the project's
 * own repository, by the merge route's check (`unreviewedHeads`), so the app shows
 * "Review missing" exactly where Verity would refuse the merge. Session branches are
 * the agent's, so dependency automation does not clear them here. Statuses of other
 * repositories, without a head, or where the lock does not apply stay as they were;
 * so does every status when the receipts cannot be read.
 */
export async function withReviewHeads<
  S extends {
    phase: string;
    headSha?: string | undefined;
    repository?: { isDefault: boolean } | undefined;
  },
>(
  lock: ReviewLock | undefined,
  store: { codeReviews: Pick<EventStore['codeReviews'], 'clearedHeads'> },
  project: ProjectRecord | undefined,
  statuses: readonly S[],
): Promise<S[]> {
  if (lock === undefined || project === undefined || !lock.applies(project)) return [...statuses];
  const locked = (status: S): status is S & { headSha: string } =>
    status.phase === 'open' &&
    status.headSha !== undefined &&
    status.repository?.isDefault !== false;
  const heads = [...new Set(statuses.filter(locked).map((status) => status.headSha))];
  if (heads.length === 0) return [...statuses];
  let missing: ReadonlySet<string>;
  try {
    missing = new Set(await unreviewedHeads(lock, store, project, heads));
  } catch {
    return [...statuses];
  }
  return statuses.map((status) =>
    locked(status)
      ? { ...status, reviewHead: missing.has(status.headSha) ? 'missing' : 'cleared' }
      : status,
  );
}
