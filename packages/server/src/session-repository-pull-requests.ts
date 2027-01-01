import { projectForRepository, type ProjectRecord, type SessionRecord } from '@verity/store';
import type { ForgeStatusReadOptions } from './forge-status-cache.js';
import type { GitBranchService } from './branches.js';
import type { PullRequestStatus } from './forge-provider.js';
import type { ServerDeps } from './server-deps.js';

type ResolvedPullRequest = {
  status: PullRequestStatus & {
    repository: {
      id: string;
      name: string;
      owner: string;
      repo: string;
      isDefault: boolean;
      codeHost?: { provider: 'github' | 'forgejo'; baseUrl: string };
    };
  };
  head: string | undefined;
  recorded: boolean;
  observedOpen: boolean;
  defaultBranch: string | null;
  worktree: string;
  project: ProjectRecord;
};

async function untilAborted<T>(read: Promise<T>, signal: AbortSignal): Promise<T> {
  let rejectRead: (reason: unknown) => void = () => {};
  const onAbort = () => rejectRead(signal.reason);
  const interrupted = new Promise<never>((_, reject) => {
    rejectRead = reject;
  });
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) onAbort();
  try {
    return await Promise.race([read, interrupted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function createSessionRepositoryPullRequests(
  { eventStore, projectPullRequests }: Pick<ServerDeps, 'eventStore' | 'projectPullRequests'>,
  branchesForSession: (session: SessionRecord) => Promise<GitBranchService | undefined>,
) {
  const unavailable = (row: ResolvedPullRequest): ResolvedPullRequest => ({
    ...row,
    status: { ...row.status, pipeline: 'unknown', mergeable: null, observationFailed: true },
  });
  /** A kept row whose branch meanwhile names a newer open pull request: the older one
   * ended, and keeping it as "open, unknown" would hide the one that replaced it. */
  const superseded = (row: ResolvedPullRequest, current: Iterable<PullRequestStatus>) =>
    row.status.phase === 'open' &&
    row.head !== undefined &&
    [...current].some(
      (status) =>
        status.phase === 'open' && status.headRef === row.head && status.number > row.status.number,
    );
  const previous = new Map<string, ResolvedPullRequest[]>();
  /** Repositories whose last read missed a branch or a recorded pull request:
   * a failed branch leaves no row to keep, so the next background read reads
   * every branch again. */
  const incomplete = new Set<string>();
  const resolve = async (
    session: SessionRecord,
    legacy: PullRequestStatus | null | undefined,
    signal: AbortSignal,
    repositoryId?: string,
    pullRequestNumber?: number,
    background = false,
  ) => {
    if (!session.projectId || !projectPullRequests) return undefined;
    const project = await untilAborted(eventStore.getProject(session.projectId), signal);
    if (!project || project.kind === 'control_plane') return undefined;
    const [repositories, workspaces] = await untilAborted(
      Promise.all([
        eventStore.listProjectRepositories(project.id),
        eventStore.listSessionRepositoryWorkspaces(session.sessionId),
      ]),
      signal,
    );
    let branchService: ReturnType<typeof branchesForSession> | undefined;
    const results = await Promise.all(
      repositories
        .filter((repo) => repositoryId === undefined || repo.id === repositoryId)
        .map(async (repository) => {
          const key = JSON.stringify([session.sessionId, repository.id]);
          const readRepository = async () => {
            if (repository.kind !== 'github' && repository.kind !== 'forgejo') return [];
            const workspace = workspaces.find((row) => row.repositoryId === repository.id);
            const worktree = repository.isDefault ? session.worktree : workspace?.worktree;
            if (!worktree) return [];
            const target = projectForRepository(project, repository);
            const recorded = new Map<number, string>();
            for (const pr of workspace?.pullRequests ?? []) {
              if (
                typeof pr !== 'object' ||
                pr === null ||
                !('head' in pr) ||
                typeof pr.head !== 'string' ||
                !('number' in pr) ||
                typeof pr.number !== 'number'
              )
                continue;
              recorded.set(pr.number, pr.head);
            }
            const connection =
              repository.kind === 'forgejo' && repository.forgeConnectionId
                ? await eventStore.forgeConnections.get(repository.forgeConnectionId)
                : undefined;
            const identity = {
              id: repository.id,
              name: repository.name,
              owner: repository.owner,
              repo: repository.repo,
              isDefault: repository.isDefault,
              ...(repository.kind === 'github'
                ? { codeHost: { provider: 'github' as const, baseUrl: 'https://github.com' } }
                : connection
                  ? { codeHost: { provider: 'forgejo' as const, baseUrl: connection.baseUrl } }
                  : {}),
            };
            const base = projectPullRequests.defaultBranch
              ? await projectPullRequests.defaultBranch(target).catch(() => null)
              : (repository.defaultBranch ?? 'main');
            const readStatus = (head: string, number?: number) =>
              projectPullRequests.status(target, head, number, { background });
            const statuses = new Map<number, { status: PullRequestStatus; head?: string }>();
            const failed = new Set<number>();
            let discoveryFailed = false;
            for (const [number, head] of recorded) {
              if (signal?.aborted) break;
              if (pullRequestNumber !== undefined && number !== pullRequestNumber) continue;
              try {
                const status = await readStatus(head, number);
                if (status?.number === number) statuses.set(number, { status, head });
              } catch (err) {
                if (repositoryId !== undefined) throw err;
                failed.add(number);
              }
            }
            if (pullRequestNumber === undefined || !recorded.has(pullRequestNumber)) {
              try {
                if (base === null) throw new Error('Repository base branch unavailable');
                const branches = await (branchService ??= branchesForSession(session));
                const heads = await branches?.sessionBranches(worktree, true);
                if (!heads) throw new Error('Repository branch metadata unavailable');
                // The sweep asked the forge about every branch, and most have
                // no pull request. One listing of the open ones, shared by the
                // repository's sessions, leaves the others unread; `null`
                // (unlisted or incomplete) reads every branch as before.
                // Recorded pull requests were read by number above, and a
                // branch whose pull request was open at the last read is read
                // once more, so the sweep sees it merged or closed, as is one whose
                // status could not be read then. One opened
                // and closed between two listings without reported activity
                // is seen only by a viewer's read.
                // The first background read of a repository reads every branch:
                // without an earlier read there is no row to keep for a pull
                // request merged since, nor a branch known to have had one.
                const open =
                  background &&
                  pullRequestNumber === undefined &&
                  previous.has(key) &&
                  !incomplete.has(key) &&
                  projectPullRequests.openBranches
                    ? await projectPullRequests.openBranches(target).catch(() => null)
                    : null;
                const wasOpen = new Set(
                  (previous.get(key) ?? []).flatMap((row) =>
                    (row.status.phase === 'open' || row.status.observationFailed) && row.head
                      ? [row.head]
                      : [],
                  ),
                );
                let branchReadFailure: { error: unknown } | undefined;
                const unread = new Set<string>();
                for (const head of new Set(heads)) {
                  if (signal?.aborted) break;
                  if (!head || head === base) continue;
                  if (open && !open.has(head) && !wasOpen.has(head)) {
                    unread.add(head);
                    continue;
                  }
                  try {
                    const status = await readStatus(head, pullRequestNumber);
                    if (status && !statuses.has(status.number))
                      statuses.set(status.number, { status, head });
                    if (status && status.number === pullRequestNumber) break;
                  } catch (error) {
                    branchReadFailure ??= { error };
                    discoveryFailed = true;
                  }
                }
                const attach = await (async () => {
                  // The session's own status already found this open pull request:
                  // on one of these branches, whose read here can still answer with
                  // the merged one before it, or at a detached HEAD, see below.
                  const wanted =
                    pullRequestNumber ??
                    (repository.isDefault && legacy?.phase === 'open' ? legacy.number : undefined);
                  if (wanted === undefined || statuses.has(wanted) || signal.aborted) return;
                  const known = pullRequestNumber === undefined ? legacy : undefined;
                  if (known?.headRef !== undefined && known.headRef !== base) {
                    if (heads.includes(known.headRef))
                      return { status: known, head: known.headRef };
                  } else if (known) return;
                  // After a merge the worktree is detached and its branch deleted. Work
                  // pushed from there has no attached branch, and the inferred name alone
                  // proves nothing: a preview of someone else's pull request looks the
                  // same. The session must have a recorded pull request of that branch,
                  // and the open one must be at exactly the checked-out commit.
                  const head = known?.headRef ?? (await branches?.current(worktree));
                  if (!head || head === base || heads.includes(head)) return;
                  if (![...recorded.values()].includes(head)) return;
                  const revision = await branches?.detachedRevision?.(worktree);
                  if (revision === undefined) return;
                  const status = known ?? (await readStatus(head, wanted));
                  return status?.number === wanted &&
                    status.phase === 'open' &&
                    status.headSha === revision
                    ? { status, head }
                    : undefined;
                })().catch((error: unknown) => {
                  branchReadFailure ??= { error };
                  return undefined;
                });
                if (attach) statuses.set(attach.status.number, attach);
                // A merged or closed pull request on a branch left unread keeps
                // the row the last read showed, as reading it would have.
                for (const row of previous.get(key) ?? []) {
                  if (row.head === undefined || !unread.has(row.head)) continue;
                  if (row.status.phase === 'open' || statuses.has(row.status.number)) continue;
                  statuses.set(row.status.number, { status: row.status, head: row.head });
                }
                if (
                  repositoryId !== undefined &&
                  branchReadFailure &&
                  (pullRequestNumber === undefined || !statuses.has(pullRequestNumber))
                )
                  throw branchReadFailure.error;
              } catch (err) {
                if (repositoryId !== undefined) throw err;
                discoveryFailed = true;
              }
            }
            if (repository.isDefault && legacy !== undefined) {
              if (legacy && !statuses.has(legacy.number))
                statuses.set(legacy.number, {
                  status:
                    projectPullRequests.defaultBranch && legacy.phase === 'open'
                      ? { ...legacy, mergeable: null, pipeline: 'unknown', observationFailed: true }
                      : legacy,
                });
              for (const [number, { status }] of statuses) {
                if (status.phase === 'open' || number === legacy?.number) continue;
                // Legacy visibility can hide the old terminal row when editing resumes.
                // Keep independently recorded PRs unless their own status was hidden.
                if (
                  (await eventStore.getSessionPrVisibility(session.sessionId, worktree, status.url))
                    ?.hidden
                )
                  statuses.delete(number);
              }
            }
            const observedOpen = new Set(
              (previous.get(key) ?? [])
                .filter((row) => row.observedOpen)
                .map((row) => row.status.url),
            );
            if (repositoryId === undefined && statuses.size > 0 && !signal.aborted)
              try {
                for (const url of await eventStore.sessionPullRequests.listOpenObservations(
                  session.sessionId,
                  repository.id,
                ))
                  observedOpen.add(url);
                const candidates = [...statuses.values()].filter(
                  ({ status }) =>
                    !status.observationFailed &&
                    !recorded.has(status.number) &&
                    !observedOpen.has(status.url),
                );
                if (candidates.length > 0) {
                  const branches = await (branchService ??= branchesForSession(session));
                  const revisions = candidates.some(({ head }) => head !== undefined)
                    ? await branches?.branchRevisions?.(worktree)
                    : undefined;
                  const revision = candidates.some(
                    ({ head, status }) => head === undefined && status.phase === 'open',
                  )
                    ? await branches?.headRevision?.(worktree)
                    : undefined;
                  const associated = candidates.filter(({ head, status }) => {
                    if (status.headSha === undefined) return false;
                    if (head === undefined)
                      return status.phase === 'open' && status.headSha === revision;
                    const observedAt = revisions?.get(head)?.get(status.headSha);
                    return (
                      observedAt !== undefined &&
                      (status.phase === 'open' || observedAt < Date.parse(status.completedAt ?? ''))
                    );
                  });
                  const newlyOpened = associated
                    .filter(({ status }) => status.phase === 'open')
                    .map(({ status }) => status.url);
                  for (const { status } of associated) {
                    if (status.phase !== 'open') observedOpen.add(status.url);
                  }
                  if (newlyOpened.length > 0) {
                    await eventStore.sessionPullRequests.recordOpenObservations(
                      session.sessionId,
                      repository.id,
                      newlyOpened,
                    );
                    for (const url of newlyOpened) observedOpen.add(url);
                  }
                }
              } catch {
                // Attribution can be retried without losing the freshly fetched PR status.
              }
            const rows: ResolvedPullRequest[] = [...statuses.values()].map(({ status, head }) => ({
              status: { ...status, repository: identity },
              head,
              recorded: recorded.has(status.number),
              observedOpen: observedOpen.has(status.url),
              defaultBranch: base,
              worktree,
              project: target,
            }));
            if (repositoryId === undefined && !signal?.aborted) {
              const current = [...statuses.values()].map(({ status, head }) =>
                head === undefined ? status : { ...status, headRef: head },
              );
              for (const row of previous.get(key) ?? []) {
                const number = row.status.number;
                if (superseded(row, current)) continue;
                if (
                  !statuses.has(number) &&
                  (failed.has(number) || (discoveryFailed && !recorded.has(number)))
                )
                  rows.push(unavailable(row));
              }
              previous.set(key, rows);
              if (previous.size > 512) previous.delete(previous.keys().next().value!);
              if (discoveryFailed || failed.size > 0) incomplete.add(key);
              else incomplete.delete(key);
              for (const stale of incomplete) if (!previous.has(stale)) incomplete.delete(stale);
            }
            return rows;
          };
          try {
            return await untilAborted(readRepository(), signal);
          } catch (err) {
            if (repositoryId !== undefined) throw err;
            incomplete.add(key);
            const current = repository.isDefault && legacy ? [legacy] : [];
            return (previous.get(key) ?? [])
              .filter((row) => !superseded(row, current))
              .map(unavailable);
          }
        }),
    );
    return results.flat();
  };
  const read = async (
    session: SessionRecord,
    legacy?: PullRequestStatus | null,
    signal?: AbortSignal,
    repositoryId?: string,
    pullRequestNumber?: number,
    /** The server's own sweep, which accepts older observations. */
    options: ForgeStatusReadOptions = {},
  ) => {
    const deadline = new AbortController();
    const readSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    readSignal.throwIfAborted();
    const timer = setTimeout(
      () => deadline.abort(new Error('Repository pull request lookup timed out')),
      15_000,
    );
    try {
      return await resolve(
        session,
        legacy,
        readSignal,
        repositoryId,
        pullRequestNumber,
        options.background === true,
      );
    } finally {
      clearTimeout(timer);
    }
  };
  return Object.assign(read, {
    /** Whether the last read missed a branch of one of the session's repositories: an
     * empty list then does not mean that there is no pull request. */
    isIncomplete: (sessionId: string): boolean =>
      [...incomplete].some((key) => (JSON.parse(key) as string[])[0] === sessionId),
  });
}

// A branch name can be reused. A completed PR discovered only by branch
// name is not enough to display it in the session's PR bar.
export function sessionPullRequestBarStatuses(
  rows: ResolvedPullRequest[],
): (ResolvedPullRequest['status'] & { headRef?: string })[] {
  return rows
    .filter(
      ({ status, recorded, observedOpen }) => status.phase === 'open' || recorded || observedOpen,
    )
    .map(({ status, head }) => (head === undefined ? status : { ...status, headRef: head }));
}
