import type { SessionRecord } from '@verity/store';
import type { PullRequestStatus } from './forge-provider.js';

interface Entry {
  status: PullRequestStatus | null;
  visibleStatus: PullRequestStatus | null;
  /** When the read finished; moved back by an invalidation to read again soon. */
  at: number;
  /** When `visibleStatus` was observed; an invalidation leaves it. */
  observedAt: number;
  quietReads: number;
  failures: number;
  /** When this head commit was first seen open without any checks. */
  noChecksSince?: number;
}

/** How long an open PR without checks keeps the fast cadence: long enough for CI to
 * register its first check after a push. A repository without CI never leaves that
 * state, so polling it at the fast cadence forever would only spend API quota. */
const NO_CHECKS_GRACE_MS = 5 * 60_000;

function waitingForChecks(entry: Entry): boolean {
  return (
    entry.status?.phase === 'open' &&
    entry.status.checks.total === 0 &&
    (entry.noChecksSince === undefined || entry.at - entry.noChecksSince < NO_CHECKS_GRACE_MS)
  );
}

function noChecksSince(
  previous: Entry | undefined,
  status: PullRequestStatus | null,
  at: number,
): number | undefined {
  if (status?.phase !== 'open' || status.checks.total !== 0) return undefined;
  const sameHead =
    previous?.noChecksSince !== undefined && previous.status?.headSha === status.headSha;
  return sameHead ? previous.noChecksSince : at;
}

interface ReadOptions {
  background?: boolean;
  priority?: boolean;
  /** No activity for days and nobody has it open: background reads space
   * out to {@link DORMANT_READ_MS}. */
  dormant?: boolean;
  /** Someone opened the session: read the forge now unless a read finished
   * within {@link FRESH_MIN_MS}. Reads already on their way are shared, a
   * failing forge keeps its backoff, and a merged PR, which no longer changes,
   * keeps its slow cadence. */
  fresh?: boolean;
  load?: () => Promise<PullRequestStatus | null>;
}

/** The shortest spacing of reads asked for fresh, so devices opening the same
 * session at once, or one reopening it, cost one forge read. */
export const FRESH_MIN_MS = 2_000;

/** How long a refresh may be out while the last observation is shown as it
 * is. A read that never settles must not keep offering Merge. */
export const PENDING_READ_MAX_MS = 30_000;

/** The oldest observation shown as it is while a refresh is out, however
 * recently that refresh began. */
export const PENDING_STATUS_MAX_AGE_MS = 10 * 60_000;

function foregroundInterval(entry: Entry): number {
  const { status } = entry;
  if (status === null) return 5_000;
  if (status.phase !== 'open') return 300_000;
  if (status.pipeline === 'running' || status.pipeline === 'pending') return 15_000;
  if (waitingForChecks(entry)) return 15_000;
  // Green but GitHub is still computing mergeability: the merge button waits on it.
  // Same cadence as running CI — GitHub can leave it null for minutes, and every
  // viewed session would otherwise hit the API at the clients' 5s poll rate.
  if (status.phase === 'open' && status.pipeline === 'success' && status.mergeable === null)
    return 15_000;
  if (status.phase === 'open') return 30_000;
  return 300_000;
}

/** How seldom the sweep reads a dormant session (see `pr-dormancy.ts`),
 * unless CI is running there. */
export const DORMANT_READ_MS = 30 * 60_000;

/** How seldom the sweep reads a merged pull request once every run on its
 * merge commit has finished, green or not. It no longer changes on its own: new
 * commits or a new pull request on the branch come from the session's activity,
 * which forgets the observation and reads it again at once. A failed run counts
 * as finished too: on a default branch release and deployment workflows fail
 * regularly, and the merged session cannot act on them, so about half of all
 * merged sessions were re-read every five minutes for as long as they existed.
 * Re-reading cost two GitHub requests each (the head lookup and the merge
 * commit's workflow runs). A closed pull request can be reopened on the forge
 * without any session activity, so it keeps the shorter cadence, as does a merge
 * with runs still pending or with no run registered yet: a failure is reported
 * as soon as one run fails, while others may still run. Workflows that register
 * only after every listed run has finished, a re-run on the merge commit, and a
 * new pull request someone opens on the forge for the branch without any
 * session activity, are seen up to this long late in the overview. */
export const SETTLED_MERGED_READ_MS = 30 * 60_000;

function settledMerge(status: PullRequestStatus): boolean {
  const { checks, pipeline } = status;
  if (status.phase !== 'merged') return false;
  if (pipeline === 'success') return true;
  // A failure is reported as soon as one run fails; only once none is pending
  // is it the merge commit's final result.
  return (
    pipeline === 'failure' &&
    checks.total > 0 &&
    checks.pending === 0 &&
    checks.completed === checks.total
  );
}

function interval(entry: Entry, background: boolean, dormant = false): number {
  const base = activeInterval(entry, background);
  const running = entry.status?.pipeline === 'running' || entry.status?.pipeline === 'pending';
  // A failing forge keeps its own, shorter backoff: the next read is a retry.
  return background && dormant && !running && entry.failures === 0
    ? Math.max(base, DORMANT_READ_MS)
    : base;
}

function activeInterval(entry: Entry, background: boolean): number {
  if (entry.failures > 0) return Math.min(300_000, 30_000 * 2 ** (entry.failures - 1));
  if (entry.status !== null && entry.status.phase !== 'open')
    return background && settledMerge(entry.status) ? SETTLED_MERGED_READ_MS : 300_000;
  if (!background) return foregroundInterval(entry);
  if (entry.status === null) return Math.min(300_000, 30_000 * 2 ** (entry.quietReads - 1));
  if (entry.status.pipeline === 'running' || entry.status.pipeline === 'pending') return 30_000;
  if (waitingForChecks(entry)) return 30_000;
  return entry.status.phase === 'open' ? 120_000 : 300_000;
}

export function unavailablePullRequestStatus(status: PullRequestStatus): PullRequestStatus {
  const result = {
    ...status,
    pipeline: 'unknown' as const,
    mergeable: null,
    observationFailed: true,
  };
  delete result.mergeState;
  result.checks = { completed: 0, total: 0, successful: 0, failed: 0, pending: 0 };
  return result;
}

/** Share complete PR reads before git across the overview, branch strip and both
 * background monitors. Only one expensive read runs at a time across sessions. */
export function createSessionPrCache(options: {
  load(session: SessionRecord): Promise<PullRequestStatus | null>;
  now?: (() => number) | undefined;
  /** Presentation only; automation continues to receive the original forge status. */
  present?: (
    session: SessionRecord,
    status: PullRequestStatus | null,
  ) => Promise<PullRequestStatus | null>;
  /** Publish accepted changes from foreground and background discovery alike. */
  onChange?: (session: SessionRecord, status: PullRequestStatus | null) => void;
}) {
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry>();
  interface PendingRead {
    disowned: boolean;
    priority: boolean;
    /** When the read was asked for, queued or running. */
    since: number;
    /** Once it left the queue, which runs one read at a time: when the forge
     * had last answered any read. Waiting until then was waiting on the queue. */
    answerBeforeStart?: number;
    promise: Promise<PullRequestStatus | null>;
    run(): Promise<void>;
    resolve(status: PullRequestStatus | null): void;
  }
  const pending = new Map<string, PendingRead>();
  /** When the forge last answered a read of the worktree, kept or replaced. */
  const answered = new Map<string, number>();
  /** When the forge last answered any read: a read still queued behind others
   * waits on the queue, not on a forge that is not answering. */
  let lastAnswer = -Infinity;
  const queued: PendingRead[] = [];
  let active = false;
  const startNext = (): void => {
    if (active || queued.length === 0) return;
    const priorityIndex = queued.findIndex((read) => read.priority);
    const read = queued.splice(priorityIndex < 0 ? 0 : priorityIndex, 1)[0]!;
    active = true;
    void read
      .run()
      .catch(() => read.resolve(null))
      .finally(() => {
        active = false;
        startNext();
      });
  };

  const isDue = (session: SessionRecord, background = false, dormant = false): boolean => {
    const entry = entries.get(session.worktree);
    return entry === undefined || now() - entry.at >= interval(entry, background, dormant);
  };
  const get = (session: SessionRecord, readOptions: ReadOptions = {}) => {
    const key = session.worktree;
    const running = pending.get(key);
    if (running !== undefined && !running.disowned) {
      if (readOptions.priority) running.priority = true;
      return running.promise;
    }
    const previous = entries.get(key);
    const due =
      readOptions.fresh === true &&
      (previous === undefined || (previous.failures === 0 && previous.status?.phase !== 'merged'))
        ? previous === undefined || now() - previous.at >= FRESH_MIN_MS
        : isDue(session, readOptions.background, readOptions.dormant);
    if (!due) return Promise.resolve(previous?.status ?? null);
    let resolve!: (status: PullRequestStatus | null) => void;
    const token: PendingRead = {
      disowned: false,
      priority: readOptions.priority === true,
      // A read invalidated while still out is replaced, not settled: the
      // forge has not answered since the first of them was asked.
      since: running?.disowned === true ? running.since : now(),
      promise: new Promise((done) => {
        resolve = done;
      }),
      resolve: (status) => resolve(status),
      run: async () => {},
    };
    token.run = async () => {
      token.answerBeforeStart = lastAnswer;
      // Invalidation can happen while this read waits behind another session.
      if (token.disowned) {
        resolve(null);
        if (pending.get(key) === token) pending.delete(key);
        return;
      }
      let status: PullRequestStatus | null;
      let failures = 0;
      try {
        status = await (readOptions.load?.() ?? options.load(session));
        if (status?.observationFailed === true) {
          status = unavailablePullRequestStatus(status);
          failures = Math.min(5, (previous?.failures ?? 0) + 1);
        } else {
          // Only a status is an answer; an error says nothing about health.
          answered.delete(key);
          answered.set(key, now());
          lastAnswer = now();
          while (answered.size > 4096) answered.delete(answered.keys().next().value!);
        }
      } catch {
        status = previous?.status ? unavailablePullRequestStatus(previous.status) : null;
        failures = Math.min(5, (previous?.failures ?? 0) + 1);
      }
      if (!token.disowned) {
        const visibleStatus = options.present
          ? await options
              .present(session, status)
              .catch(() =>
                previous?.visibleStatus === null &&
                previous.status?.url === status?.url &&
                status?.phase !== 'open'
                  ? null
                  : status,
              )
          : status;
        if (token.disowned) {
          resolve(null);
          if (pending.get(key) === token) pending.delete(key);
          return;
        }
        const at = now();
        const since = noChecksSince(previous, status, at);
        entries.set(key, {
          status,
          visibleStatus,
          at,
          // A failed read observed nothing; its masked status keeps the age.
          observedAt: failures > 0 ? (previous?.observedAt ?? at) : at,
          quietReads: status === null ? Math.min(5, (previous?.quietReads ?? 0) + 1) : 0,
          failures,
          ...(since === undefined ? {} : { noChecksSince: since }),
        });
        if (
          previous === undefined ||
          JSON.stringify(previous.visibleStatus) !== JSON.stringify(visibleStatus)
        )
          options.onChange?.(session, visibleStatus);
      }
      if (pending.get(key) === token) pending.delete(key);
      resolve(token.disowned ? null : status);
    };
    pending.set(key, token);
    queued.push(token);
    // Coalesce all consumers that arrive in this tick before choosing a read.
    void Promise.resolve().then(startNext);
    return token.promise;
  };
  const invalidate = (worktree: string, retainStatus = false): boolean => {
    const entry = entries.get(worktree);
    // Tool activity must not turn a failing API into an unbounded retry loop.
    if (retainStatus && entry && entry.failures > 0 && now() - entry.at < interval(entry, false))
      return false;
    if (retainStatus && entry) entries.set(worktree, { ...entry, at: -Infinity });
    else entries.delete(worktree);
    const running = pending.get(worktree);
    if (running !== undefined) running.disowned = true;
    return true;
  };
  const prune = (live: ReadonlySet<string>): void => {
    for (const key of new Set([...entries.keys(), ...pending.keys(), ...answered.keys()])) {
      if (live.has(key)) continue;
      invalidate(key);
      answered.delete(key);
    }
  };
  /** Cached presentation snapshot; get() retains the raw status for automation. */
  const peek = (worktree: string): PullRequestStatus | null | undefined =>
    entries.get(worktree)?.visibleStatus;
  /** How long ago the status {@link peek} returns was observed. */
  const age = (worktree: string): number | undefined => {
    const entry = entries.get(worktree);
    return entry === undefined ? undefined : now() - entry.observedAt;
  };
  /** How long the forge has left the read now out for `worktree` without an
   * answer: since that read, or one it replaced, was asked, or since the
   * forge last answered one of them if that was later. Activity replacing
   * reads faster than the forge answers must not make a healthy forge look
   * hung, nor a hung one look fresh. */
  const pendingFor = (worktree: string): number | undefined => {
    const running = pending.get(worktree);
    if (running === undefined) return undefined;
    return (
      now() -
      Math.max(
        running.since,
        answered.get(worktree) ?? -Infinity,
        // Queued: it waits on the queue while the forge answers others.
        // Started: it waits on the forge since the answer that let it start.
        running.answerBeforeStart ?? lastAnswer,
      )
    );
  };
  return { get, peek, age, pendingFor, isDue, invalidate, prune };
}
