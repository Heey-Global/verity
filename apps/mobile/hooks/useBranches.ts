import { liveConnectionFor, subscribeLiveRefresh } from '../lib/liveConnection';
import {
  VerityApiError,
  type VerityClient,
  type BranchList,
  type OverviewStore,
  type BranchSwitchRequest,
  type SessionPullRequestStatus,
  publishPullRequestStatusMutation,
  sameSnapshotValue,
  withPullRequest,
} from '@verity/mobile';
import { useFocusEffect } from 'expo-router';
import { AppState } from 'react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  branchesSnapshotWriter,
  cachedBranches,
  invalidateBranches,
  rememberBranches,
  takePrefetchedBranches,
} from '../lib/branchesPrefetch';
import { getVerityBaseUrl } from '../lib/client';
import { hasLocalSaveChanges } from '../lib/localSaveVisibility';
import { useOverviewSelection, useOverviewTopics } from '../lib/overviewTopics';

/** How often one branch a session row names may read the branch lists. */
const ANNOUNCED_BRANCH_READ_MS = 30_000;

export type BranchPullRequest = NonNullable<BranchList['pullRequest']> & {
  repository?: SessionPullRequestStatus['repository'];
};

export interface UseBranches {
  /** The branch currently checked out in the session's worktree (undefined until loaded). */
  current: string | undefined;
  /** Local branches the worktree can switch to (those not checked out elsewhere). */
  switchable: string[];
  /** Pushed branches (open PRs / `origin/*`) the worktree can PREVIEW live (#122) —
   * including ones checked out in another worktree. Empty if the server is older. */
  previewable: string[];
  /** Whether `current` has commits no other pushed branch has; undefined from an
   * older server, on a detached worktree or without a remote. */
  ownCommits: boolean | undefined;
  /** The open PR number for the current branch (#125), or null when there's none /
   * GitHub isn't configured (or the server is older). The header shows `PR #N` only
   * when this is a number — independent of the branch-derived issue chip. */
  currentPr: number | null;
  pullRequest: NonNullable<BranchList['pullRequest']> | null;
  pullRequests: BranchPullRequest[];
  /** False until the session's pull requests were read: an empty list then says nothing. */
  pullRequestsKnown: boolean;
  /** The project repo's GitHub `owner`/`repo` (#161), from the server's `origin`-remote
   * parse — used to build tappable Issue/PR chip URLs. Both undefined when the server
   * is older OR there's no GitHub remote, in which case the chips stay non-tappable. */
  owner: string | undefined;
  repo: string | undefined;
  /** The web host for those chips when it is not GitHub (a Forgejo project). */
  codeHost: BranchList['codeHost'];
  /** The issue the session is linked to; null for none. Undefined until the
   * list loaded, and from an older server, which leaves the chip to the branch. */
  issue: BranchList['issue'];
  /** True while the initial (or a forced) load is in flight. */
  loading: boolean;
  /** True when the transcript exists but the session workspace was cleaned up. */
  workspaceMissing: boolean;
  /** The last fetch error's message, if the branch list failed to load. */
  error: string | undefined;
  /** Re-fetch the current + switchable + previewable branches. */
  refresh: () => void;
  /**
   * Switch the worktree's branch (keeping the chat). On success refreshes the
   * list and resolves `{ ok: true }`. A server error resolves `{ ok: false, … }`
   * (it never throws) so the UI can react: `dirty` is true on the 409 "uncommitted
   * changes" case, signalling the commit/stash retry prompt.
   */
  switchTo: (
    opts: BranchSwitchRequest,
  ) => Promise<{ ok: true } | { ok: false; dirty: boolean; message: string }>;
  mergePullRequest: (
    number: number,
    repositoryId?: string,
    expectedHeadSha?: string,
  ) => Promise<
    | { ok: true }
    | {
        ok: false;
        message: string;
        permissionDenied?: boolean;
        retryable?: boolean;
        /** Verity's review lock refused the head: the app shows it as Review missing. */
        reviewMissing?: boolean;
      }
  >;
  /** The base branch this session can be merged into WITHOUT GitHub, or undefined
   * when the project has a repository (merging goes through its PR) or the server is
   * older. Drives the local merge bar. */
  localMergeBase: string | undefined;
  localMergeHasChanges: boolean;
  /** Ask the agent to commit this session's work, then add it to the local project. */
  saveToProject: () => Promise<{ ok: true } | { ok: false; message: string }>;
}

type PullRequestStatus = Pick<
  NonNullable<BranchList['pullRequest']>,
  | 'phase'
  | 'pipeline'
  | 'checks'
  | 'mergeable'
  | 'viewerCanMerge'
  | 'mergeState'
  | 'headSha'
  | 'updatedAt'
  | 'completedAt'
>;

/** The row with `status` in place of its own: an optional field the status
 * leaves out is unknown now, not the row's older value. */
function withStatus<Row extends PullRequestStatus>(row: Row, status: PullRequestStatus): Row {
  const {
    viewerCanMerge: _viewerCanMerge,
    mergeState: _mergeState,
    headSha: _headSha,
    updatedAt: _updatedAt,
    completedAt: _completedAt,
    ...rest
  } = row;
  return { ...rest, ...status } as Row;
}

/** The status fields of a pull request a repository row takes over; what
 * names the pull request or its repository stays the row's. */
function pullRequestStatus(pr: NonNullable<BranchList['pullRequest']>): PullRequestStatus {
  return {
    phase: pr.phase,
    pipeline: pr.pipeline,
    checks: pr.checks,
    mergeable: pr.mergeable,
    ...(pr.viewerCanMerge === undefined ? {} : { viewerCanMerge: pr.viewerCanMerge }),
    ...(pr.mergeState === undefined ? {} : { mergeState: pr.mergeState }),
    ...(pr.headSha === undefined ? {} : { headSha: pr.headSha }),
    ...(pr.completedAt === undefined ? {} : { completedAt: pr.completedAt }),
    ...(pr.updatedAt === undefined ? {} : { updatedAt: pr.updatedAt }),
  };
}

/** Whether `row` is an unconfirmed leftover of the branch `primary` is now open
 * on: a merged pull request's branch can open the next one before the rows are
 * read again, and the old row, last seen open, would hide the new one. */
function isSuperseded(
  row: SessionPullRequestStatus,
  primary: NonNullable<BranchList['pullRequest']>,
): boolean {
  return (
    row.repository.isDefault &&
    row.phase === 'open' &&
    row.pipeline === 'unknown' &&
    primary.phase === 'open' &&
    primary.headRef !== undefined &&
    row.headRef === primary.headRef &&
    row.number < primary.number
  );
}

/**
 * Branch switcher binding (#91): fetches a session worktree's current +
 * switchable branches on mount and exposes a `switchTo` that maps the server's
 * dirty-worktree 409 into a non-throwing result the sheet can branch on. A small
 * glue hook (no headless model) in the spirit of {@link useSession} /
 * {@link useSessionList}.
 */
export function useBranches(client: VerityClient, sessionId: string, enabled = true): UseBranches {
  const cached = cachedBranches(client, sessionId);
  // The overview's copy of the session (ADR 0033): its pull request status
  // follows events from the server's sweep, other devices and other views.
  const baseUrl = getVerityBaseUrl();
  // Only the fields this hook shows render the session screen again.
  const [store, heldPullRequest] = useOverviewSelection(
    baseUrl,
    (overview) => overview.session(sessionId)?.pullRequest,
  );
  const [, heldProjectId] = useOverviewSelection(
    baseUrl,
    (overview) => overview.session(sessionId)?.projectId,
  );
  const storeRef = useRef(store);
  storeRef.current = store;
  /** The store that took this hook's last read; its status is at least as new. */
  const [readStore, setReadStore] = useState<OverviewStore | undefined>(undefined);
  /** The store a catch-up read was asked for (see `unheard` below). */
  const caughtUp = useRef<OverviewStore | undefined>(undefined);
  const [identity, setIdentity] = useState({ client, sessionId });
  const [current, setCurrent] = useState<string | undefined>(cached?.current);
  const [switchable, setSwitchable] = useState<string[]>(cached?.switchable ?? []);
  const [previewable, setPreviewable] = useState<string[]>(cached?.previewable ?? []);
  const [ownCommits, setOwnCommits] = useState(cached?.ownCommits);
  const [currentPr, setCurrentPr] = useState<number | null>(cached?.currentPr ?? null);
  const [pullRequest, setPullRequest] = useState<NonNullable<BranchList['pullRequest']> | null>(
    cached?.pullRequest ?? null,
  );
  const [repositoryPullRequests, setRepositoryPullRequests] = useState(cached?.pullRequests);
  const [owner, setOwner] = useState<string | undefined>(cached?.owner);
  const [repo, setRepo] = useState<string | undefined>(cached?.repo);
  const [codeHost, setCodeHost] = useState<BranchList['codeHost']>(cached?.codeHost);
  const [issue, setIssue] = useState<BranchList['issue']>(cached?.issue);
  const [localMergeBase, setLocalMergeBase] = useState<string | undefined>(
    cached?.localMerge?.base,
  );
  const [localMergeHasChanges, setLocalMergeHasChanges] = useState(
    hasLocalSaveChanges(cached?.localMerge),
  );
  const [loading, setLoading] = useState(cached === undefined);
  const [workspaceMissing, setWorkspaceMissing] = useState(cached?.workspaceMissing === true);
  const [error, setError] = useState<string | undefined>(undefined);

  // Race/unmount guard (mirrors SessionListModel): only the LATEST load writes
  // state, and nothing writes after unmount — so a slow fetch (or one for a
  // previous sessionId) can't clobber the current state or setState-after-unmount.
  const mounted = useRef(true);
  const reqId = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // All triggers share the request. Explicit refreshes queue one fresh read so
  // a response started before a mutation cannot become its final projection.
  const pending = useRef<{
    client: VerityClient;
    sessionId: string;
    promise: Promise<void>;
    followup: boolean;
    silent: boolean;
    /** The next read asks for a fresh pull request status. */
    fresh: boolean;
    controller: AbortController;
  } | null>(null);

  // A reused split-view pane must never show the previous session's PR, even for
  // one frame before focus effects run.
  if (identity.client !== client || identity.sessionId !== sessionId) {
    setIdentity({ client, sessionId });
    setReadStore(undefined);
    caughtUp.current = undefined;
    reqId.current += 1;
    if (pending.current) {
      pending.current.followup = false;
      pending.current.controller.abort();
    }
    pending.current = null;
    setCurrent(cached?.current);
    setSwitchable(cached?.switchable ?? []);
    setPreviewable(cached?.previewable ?? []);
    setOwnCommits(cached?.ownCommits);
    setCurrentPr(cached?.currentPr ?? null);
    setPullRequest(cached?.pullRequest ?? null);
    setRepositoryPullRequests(cached?.pullRequests);
    setOwner(cached?.owner);
    setRepo(cached?.repo);
    setCodeHost(cached?.codeHost);
    setIssue(cached?.issue);
    setLocalMergeBase(cached?.localMerge?.base);
    setLocalMergeHasChanges(hasLocalSaveChanges(cached?.localMerge));
    setLoading(cached === undefined);
    setWorkspaceMissing(cached?.workspaceMissing === true);
    setError(undefined);
  }

  const load = useCallback(
    // `fresh`: the operator opened, returned to or acted on the session, so
    // the server reads its pull request from the forge now rather than from
    // its cache. Hints and catch-up reads take the cached status.
    (opts: { silent?: boolean; force?: boolean; fresh?: boolean } = {}) => {
      const existing = pending.current;
      if (existing?.client === client && existing.sessionId === sessionId) {
        if (opts.force !== false) {
          existing.followup = true;
          existing.silent = existing.silent && opts.silent === true;
          existing.fresh = existing.fresh || opts.fresh === true;
        }
        return existing.promise;
      }
      const request = {
        client,
        sessionId,
        promise: Promise.resolve(),
        followup: false,
        silent: opts.silent === true,
        fresh: opts.fresh === true,
        controller: new AbortController(),
      };
      pending.current = request;
      request.promise = (async () => {
        do {
          request.followup = false;
          const id = ++reqId.current;
          const fresh = (): boolean =>
            mounted.current && id === reqId.current && !request.controller.signal.aborted;
          if (!request.silent) setLoading(true);
          // Events that arrive while the read is out are applied again on top.
          const target = storeRef.current;
          const storeRead = target.beginRead();
          try {
            const publishSnapshot = branchesSnapshotWriter(client, sessionId);
            const prefetched = takePrefetchedBranches(client, sessionId, request.controller.signal);
            const readFresh = request.fresh;
            request.fresh = false;
            const res = await (prefetched ??
              client.getBranches(sessionId, request.controller.signal, readFresh));
            if (fresh()) {
              const pullRequests =
                res.pullRequests === null
                  ? (cachedBranches(client, sessionId)?.pullRequests ?? null)
                  : res.pullRequests;
              publishSnapshot(res);
              const listed = target.session(sessionId);
              let applied = false;
              if (listed !== undefined && res.pullRequest !== undefined) {
                if (prefetched === undefined) {
                  applied = target.applySessions(
                    storeRead,
                    [withPullRequest(listed, res.pullRequest)],
                    { covers: (session) => session.sessionId === sessionId },
                  );
                } else {
                  // A prefetch was asked before this read began: an event
                  // since may be newer, or the store may have missed one.
                  // Where both agree the store speaks; otherwise a read of
                  // its own decides, and until then the prefetch is shown.
                  applied = sameSnapshotValue(listed.pullRequest ?? null, res.pullRequest);
                  if (!applied) request.followup = true;
                }
              }
              setReadStore(applied ? target : undefined);
              setCurrent(res.current);
              setSwitchable(res.switchable);
              setPreviewable(res.previewable ?? []);
              setOwnCommits(res.ownCommits);
              setCurrentPr(res.currentPr ?? null);
              setPullRequest(res.pullRequest ?? null);
              // `null`: the rows were not read in time. Their last state is
              // shown as unknown until the list is read again, except the
              // default repository's row of the pull request this read names:
              // it takes that status, which the server masks once its refresh
              // has been out too long. Masking that row too left a lone
              // Refresh where Home offered Merge.
              const primary = res.pullRequest;
              setRepositoryPullRequests(
                res.pullRequests === null
                  ? (pullRequests?.map((row) =>
                      primary && row.repository.isDefault && row.number === primary.number
                        ? withStatus(row, pullRequestStatus(primary))
                        : row.phase === 'open'
                          ? { ...row, mergeable: null, pipeline: 'unknown' as const }
                          : row,
                    ) ?? null)
                  : pullRequests,
              );
              setOwner(res.owner);
              setRepo(res.repo);
              setCodeHost(res.codeHost);
              setIssue(res.issue);
              setLocalMergeBase(res.localMerge?.base);
              setLocalMergeHasChanges(hasLocalSaveChanges(res.localMerge));
              setWorkspaceMissing(res.workspaceMissing === true);
              setError(undefined);
            }
          } catch (err) {
            if (fresh()) setError(err instanceof Error ? err.message : String(err));
          } finally {
            // Ends a read that failed or was superseded; after `applySessions`
            // it changes nothing.
            target.endRead(storeRead);
            if (fresh()) setLoading(false);
          }
        } while (request.followup && mounted.current && pending.current === request);
      })().finally(() => {
        if (pending.current === request) pending.current = null;
      });
      return request.promise;
    },
    [client, sessionId],
  );

  useEffect(
    () => () => {
      pending.current?.controller.abort();
      pending.current = null;
    },
    [client, sessionId],
  );

  // Fetch on focus — opening the session OR returning to it — and pause between
  // visits so a session left in the background (another one opened on top) fires no
  // requests. This immediate load also covers the initial mount (the screen is
  // focused then), replacing a plain mount effect.
  const [focused, setFocused] = useState(false);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const visible = useRef(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      visible.current = appActive;
      if (appActive && enabled) void load({ silent: true, fresh: true });
      return () => {
        setFocused(false);
        visible.current = false;
        reqId.current += 1;
        if (pending.current) {
          pending.current.followup = false;
          pending.current.controller.abort();
        }
        pending.current = null;
      };
    }, [appActive, load, enabled]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      const active = nextState === 'active';
      setAppActive(active);
      if (!active) {
        visible.current = false;
        reqId.current += 1; // stale in-flight response must not write in background
        if (pending.current) {
          pending.current.followup = false;
          pending.current.controller.abort();
        }
        pending.current = null;
      }
      // Changing appActive reruns the focus effect (immediate load) and recreates
      // the polling interval; native timers are not guaranteed to resume themselves.
    });
    return () => subscription.remove();
  }, []);

  const observeBranchUpdates = !workspaceMissing || repositoryPullRequests !== undefined;
  useEffect(() => {
    if (!focused || !appActive || !enabled || !observeBranchUpdates) return undefined;
    const path = `/sessions/${encodeURIComponent(sessionId)}/branches`;
    // A prefetch from another client does not register this client's read observation.
    // Live hints queue a fresh read behind any request already in flight.
    return subscribeLiveRefresh(
      client,
      () => load({ silent: true }),
      (resourcePath) => resourcePath.split('?')[0] === path,
      [{ path }],
      // The session topic announces the branch and every change of the list.
      { covered: (_path, connection) => connection.followsTopic(`session:${sessionId}`) },
    );
  }, [client, sessionId, load, focused, appActive, observeBranchUpdates, enabled]);

  // The session topic (ADR 0033). Following it tells the server the session is
  // open, so it reads the branch every few seconds and sees a checkout in the
  // terminal; the session row it publishes then names the branch. A row whose
  // branch differs from the one shown reads the switcher's lists again, the
  // same branch at most every {@link ANNOUNCED_BRANCH_READ_MS}: rows arrive
  // with every status change, and a label the row spells differently (a
  // previewed branch) must not read each time, while a read that failed is
  // still tried again.
  const currentRef = useRef(current);
  currentRef.current = current;
  const announcedBranch = useRef<{ branch: string; at: number } | undefined>(undefined);
  useEffect(() => {
    if (!focused || !appActive || !enabled || baseUrl === null) return undefined;
    announcedBranch.current = undefined;
    return liveConnectionFor(baseUrl).subscribeTopic(`session:${sessionId}`, {
      event: (event) => {
        if (!('sessionId' in event) || event.sessionId !== sessionId) return;
        // Local commits, another repository's pull request, a merge or push:
        // the list is read again, and answers `304` when nothing it shows moved.
        if (event.t === 'branches.changed') {
          void load({ silent: true });
          return;
        }
        if (event.t !== 'session.summary') return;
        const branch = event.patch.branch;
        if (typeof branch !== 'string' || branch === '') return;
        if (branch === currentRef.current) return;
        const last = announcedBranch.current;
        const now = Date.now();
        if (last?.branch === branch && now - last.at < ANNOUNCED_BRANCH_READ_MS) return;
        announcedBranch.current = { branch, at: now };
        void load({ silent: true });
      },
      // Missed rows: read unless a read already runs (the one focus started).
      resync: () => void load({ silent: true, force: false }),
    });
  }, [baseUrl, sessionId, load, focused, appActive, enabled]);

  const refresh = useCallback(() => {
    // Focus always revalidates, so hidden refresh requests need no network work.
    if (enabled && visible.current) void load({ fresh: true });
  }, [load, enabled]);

  const switchTo = useCallback<UseBranches['switchTo']>(
    async (opts) => {
      try {
        await client.switchBranch(sessionId, opts);
        invalidateBranches(client, sessionId);
        reqId.current += 1;
        await load({ fresh: true });
        return { ok: true };
      } catch (err) {
        if (err instanceof VerityApiError) {
          // The dirty-worktree case (409 + "uncommitted") is recoverable: the UI
          // offers commit/stash. Everything else is a plain error to surface.
          const dirty = err.status === 409 && /uncommitted/i.test(err.message);
          return { ok: false, dirty, message: err.message };
        }
        return {
          ok: false,
          dirty: false,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
    [client, sessionId, load],
  );

  const mergePullRequest = useCallback<UseBranches['mergePullRequest']>(
    async (number, repositoryId, expectedHeadSha) => {
      let answered = false;
      try {
        await (repositoryId === undefined && expectedHeadSha === undefined
          ? client.mergePullRequest(sessionId, number)
          : client.mergePullRequest(sessionId, number, expectedHeadSha, repositoryId));
        answered = true;
        const snapshot = cachedBranches(client, sessionId);
        const isDefault =
          repositoryId === undefined ||
          snapshot?.pullRequests?.some(
            (pr) => pr.repository.id === repositoryId && pr.repository.isDefault,
          );
        const merged = {
          phase: 'merged',
          mergeable: false,
          mergeState: undefined,
          completedAt: new Date().toISOString(),
        } as const;
        const updateList = (list: SessionPullRequestStatus[] | null | undefined) =>
          list?.map((pr) =>
            pr.number === number &&
            (repositoryId === undefined
              ? pr.repository.isDefault
              : pr.repository.id === repositoryId)
              ? { ...pr, ...merged }
              : pr,
          );
        invalidateBranches(client, sessionId);
        reqId.current += 1;
        if (snapshot !== undefined) {
          rememberBranches(client, sessionId, {
            ...snapshot,
            pullRequest:
              isDefault && snapshot.pullRequest?.number === number
                ? { ...snapshot.pullRequest, ...merged }
                : snapshot.pullRequest,
            pullRequests: updateList(snapshot.pullRequests),
          });
        }
        setRepositoryPullRequests(updateList);
        if (isDefault) {
          setPullRequest((current) =>
            current?.number === number ? { ...current, ...merged } : current,
          );
          // The chip shows the store's copy; it is merged for every view now.
          const target = storeRef.current;
          const listed = target.session(sessionId);
          if (listed?.pullRequest?.number === number)
            target.applySessions(
              target.beginRead(),
              [withPullRequest(listed, { ...listed.pullRequest, ...merged })],
              { covers: (session) => session.sessionId === sessionId },
            );
          publishPullRequestStatusMutation({
            sessionId,
            number,
            pr: { phase: 'merged', pipeline: 'success', mergeable: false },
          });
        } else {
          publishPullRequestStatusMutation({ sessionId });
        }
        await load({ fresh: true });
        return { ok: true };
      } catch (err) {
        // No answer from Core (connection dropped, app sent to the background) or a
        // relay's 502/504: the merge may or may not have happened, so this is not a
        // refusal. Re-read the status and offer Refresh instead of the diagnostics.
        // An error after Core confirmed the merge is not in question and keeps its message.
        const unconfirmed =
          !answered &&
          (!(err instanceof VerityApiError) || err.status === 502 || err.status === 504);
        if (unconfirmed) {
          publishPullRequestStatusMutation({ sessionId });
          void load();
          return {
            ok: false,
            retryable: true,
            message: 'Connection lost before the merge was confirmed. Refresh to check.',
          };
        }
        if (!(err instanceof VerityApiError))
          return { ok: false, message: err instanceof Error ? err.message : String(err) };
        const retryable =
          err.code === 'merge_status_pending' || err.code === 'merge_status_unavailable';
        if (err.status === 409 || retryable) {
          publishPullRequestStatusMutation({ sessionId });
          void load();
        }
        return {
          ok: false,
          permissionDenied: err.code === 'merge_permission_denied',
          ...(retryable ? { retryable: true } : {}),
          ...(err.code === 'merge_review_missing' ? { reviewMissing: true } : {}),
          message: err.message,
        };
      }
    },
    [client, sessionId, load],
  );

  const saveToProject = useCallback<UseBranches['saveToProject']>(async () => {
    try {
      await client.saveSessionToProject(sessionId);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }, [client, sessionId]);

  // The project topic carries the session's pull request status. A view that
  // already follows it (Home) shares the subscription.
  useOverviewTopics(
    baseUrl,
    focused && enabled && heldProjectId ? [heldProjectId] : [],
    () => undefined,
    () => {
      if (visible.current) void load({ silent: true });
    },
  );
  // The store's status of the same pull request is at least as new as this
  // hook's read. Another pull request there (one opened or replaced since)
  // needs the branch read, which carries its number and repository rows.
  // Another store (an account change) never took this read.
  const heldPr = readStore === store ? heldPullRequest : undefined;
  // A session the store lists only after this hook's read (opened by a link
  // before Home loaded, or another account's store): one more read puts the
  // status there, and the store's events then show.
  const unheard = heldPullRequest !== undefined && readStore !== store;
  useEffect(() => {
    if (!unheard || !visible.current || !enabled || caughtUp.current === store) return;
    caughtUp.current = store;
    // A read already out takes care of it.
    void load({ silent: true, force: false });
  }, [unheard, store, load, enabled]);
  const otherPr =
    heldPr !== undefined && (heldPr?.number ?? null) !== (pullRequest?.number ?? null);
  // Once per pull request the store names, however often its status changes.
  const heldNumber = heldPr === undefined ? undefined : (heldPr?.number ?? null);
  useEffect(() => {
    if (otherPr && visible.current && enabled) void load({ silent: true });
  }, [otherPr, heldNumber, load, enabled]);
  const shownPr = heldPr !== undefined && !otherPr ? heldPr : pullRequest;
  const shownRows = useMemo(
    () =>
      shownPr === null || repositoryPullRequests == null
        ? repositoryPullRequests
        : repositoryPullRequests
            .filter((row) => !isSuperseded(row, shownPr))
            .map((row) => {
              if (!row.repository.isDefault || row.number !== shownPr.number) return row;
              // The read's own status only adds the end of a row last read open; it can
              // be older than a row already read as finished.
              return shownPr === pullRequest && (row.phase !== 'open' || shownPr.phase === 'open')
                ? row
                : withStatus(row, pullRequestStatus(shownPr));
            }),
    [shownPr, pullRequest, repositoryPullRequests],
  );

  return {
    current,
    switchable,
    previewable,
    ownCommits,
    currentPr,
    pullRequest: shownPr,
    pullRequests:
      shownPr !== null &&
      (shownRows === undefined ||
        (shownPr.phase === 'open' &&
          !shownRows?.some((row) => row.repository.isDefault && row.number === shownPr.number)))
        ? [shownPr, ...(shownRows ?? [])]
        : (shownRows ?? []),
    pullRequestsKnown: repositoryPullRequests != null,
    owner,
    repo,
    codeHost,
    issue,
    loading,
    workspaceMissing,
    error,
    refresh,
    switchTo,
    mergePullRequest,
    localMergeBase,
    localMergeHasChanges,
    saveToProject,
  };
}
