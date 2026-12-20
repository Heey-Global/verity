import { useAssistantSessionId } from '../lib/verityConversation';
import { contextOverviewClient } from '../lib/sharedTaskContext';
import { beginClientActivity } from '../lib/sessionSwitchTiming';
import { createCoverageRechecks } from '../lib/coverageRechecks';
import { subscribeLiveRefresh } from '../lib/liveConnection';
import {
  type VerityClient,
  SessionListModel,
  SERVER_ATTENTION_TOPIC,
  type SessionListState,
  subscribePullRequestStatusMutations,
  subscribeSessionAutomationMutations,
  subscribeSessionStatusMutations,
  subscribeSettledPermissions,
} from '@verity/mobile';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getVerityBaseUrl } from '../lib/client';
import { liveConnectionFor, useLiveHints } from '../lib/liveConnection';
import {
  onOverviewFollowsChanged,
  overviewFollows,
  useOverviewSelection,
  useOverviewTopics,
} from '../lib/overviewTopics';

export interface UseSessionList extends SessionListState {
  /** Force an immediate reload (e.g. pull-to-refresh / retry button). `silent`
   * skips the loading flip for a refresh the operator did not ask for — a list
   * that is already on screen must not blink back to its spinner. */
  refresh: (opts?: { silent?: boolean }) => Promise<void>;
  /** Set a session's display name (or clear it with `null`). Optimistic. */
  rename: (sessionId: string, name: string | null) => void;
  /** Mark or unmark a session as a favorite (synced across devices). Optimistic. */
  setFavorite: (sessionId: string, favorite: boolean) => void;
  /** Save a project-local order, with serialized optimistic updates. */
  reorder: (projectId: string | null, ids: string[]) => Promise<void>;
  /** Permanently delete a session (removes its history + worktree). Optimistic.
   * Named `remove` rather than `delete` so consumers can destructure it (`delete`
   * is a reserved word and would be a syntax error in a destructuring binding). */
  remove: (sessionId: string, opts?: { force?: boolean; wiki?: boolean }) => Promise<void>;
}

/**
 * React binding for the headless {@link SessionListModel}: instantiates the model
 * for a client, mirrors its state into React via `onChange`, and drives its
 * polling lifecycle with `start()`/`stop()`. All orchestration (loading/error,
 * race guard, polling) lives in the model — this hook is just the glue.
 */
export function useSessionList(client: VerityClient): UseSessionList {
  // The same copy of the sessions as the project page and its settings
  // (ADR 0033): Home lists each session as it holds it.
  // The model publishes session changes through onChange. Subscribing React to
  // the store's version as well would also redraw Home for every project event.
  const [store] = useOverviewSelection(getVerityBaseUrl(), (overview) => overview);
  const storeRef = useRef(store);
  storeRef.current = store;
  // `onChange` is the React setter, wrapped so it resolves lazily (it's declared
  // below). This relies on the model emitting a FRESH state object on every change
  // so loading and time-dependent fields propagate even when sessions are unchanged.
  const model = useMemo(
    () =>
      new SessionListModel({
        client: contextOverviewClient(client),
        pollIntervalMs: 0,
        store: () => storeRef.current,
        followsLive: (projectId) => {
          const baseUrl = getVerityBaseUrl();
          return (
            baseUrl !== null && liveConnectionFor(baseUrl).followsTopic(`project:${projectId}`)
          );
        },
        onChange: (s) => {
          const finish = beginClientActivity('session-list-publish');
          try {
            setState(s);
          } finally {
            finish();
          }
        },
      }),
    [client],
  );

  // Seed the shape from the model (single source of truth), but force loading:
  // start() runs immediately in the effect, so we show the spinner from frame one
  // rather than flashing the empty state.
  const [state, setState] = useState<SessionListState>(() => ({ ...model.state, loading: true }));

  useEffect(() => {
    setState({ ...model.state, loading: true });
  }, [model]);

  // Set while Home is focused; it gates reads nobody asked for.
  const focused = useRef(false);
  const previousStore = useRef(store);
  useEffect(() => {
    // A replaced store (another account, or back to an earlier one) does not
    // hold the list's last read: the list shows that read until it has read
    // into this store.
    if (store !== previousStore.current) {
      previousStore.current = store;
      if (focused.current) void model.refresh({ silent: true });
    }
    model.storeChanged();
    let sessions = store.sessions();
    return store.subscribe(() => {
      const next = store.sessions();
      if (next === sessions) return;
      sessions = next;
      model.storeChanged();
    });
  }, [model, store]);

  // The list refetches when the server says a session changed; its own poll is
  // only the safety net. Hints for a model that is not running are ignored.
  const onHints = useCallback(
    (hints: Parameters<typeof model.applyHints>[0]) => {
      model.applyHints(hints);
    },
    [model],
  );
  useLiveHints(getVerityBaseUrl(), onHints);
  // Answered requests and questions leave every view at once, even while Home
  // is not on screen (ADR 0033). A session without a project — Verity Control
  // outside advanced mode — announces its changes only on its own topic.
  const projectIds = useMemo(
    () => state.sessions.flatMap((session) => (session.projectId ? [session.projectId] : [])),
    [state.sessions],
  );
  const projectlessIds = useMemo(
    () => state.sessions.flatMap((session) => (session.projectId ? [] : [session.sessionId])),
    [state.sessions],
  );
  useOverviewTopics(
    getVerityBaseUrl(),
    projectIds,
    (event) => model.applyDomainEvent(event),
    () => model.applyHints([]),
    projectlessIds,
  );
  // The server's own conditions reach an administrator as they change (ADR
  // 0033). For anyone else the server ends the topic, as the list read
  // reports them none.
  useEffect(() => {
    const baseUrl = getVerityBaseUrl();
    if (baseUrl === null) return undefined;
    return liveConnectionFor(baseUrl).subscribeTopic(SERVER_ATTENTION_TOPIC, {
      event: (event) => {
        if (event.t === 'server.attention') model.applyServerAttention(event.attention, event.rev);
      },
      resync: () => model.applyHints([]),
    });
  }, [model]);
  // A session listed without a project changes no topic; the list's coverage
  // is asked again whenever the list changes.
  const coverageRechecks = useMemo(createCoverageRechecks, []);
  useEffect(
    () =>
      subscribeLiveRefresh(
        client,
        () => model.applyHints([]),
        (path) => path.split('?')[0] === '/sessions' || path === '/provider-limits',
        [],
        // Every listed session's row, requests, questions and pull request
        // arrive on its project's topic (ADR 0033), or on its own topic for a
        // session without a project, and sessions entering or leaving the list
        // follow hints. A topic past the limit is not followed: the list keeps
        // watching then, and the server keeps rebuilding the list for it.
        {
          coverageChanged: coverageRechecks.register,
          covered: (path, connection) =>
            path === '/sessions' &&
            connection.topicsSupported &&
            model.state.sessions.every((session) => {
              if (session.projectId) return connection.followsTopic(`project:${session.projectId}`);
              // An open session screen follows this topic too, but only the
              // overview's own subscription feeds the list.
              const topic = `session:${session.sessionId}`;
              const baseUrl = getVerityBaseUrl();
              return (
                connection.followsTopic(topic) &&
                baseUrl !== null &&
                overviewFollows(baseUrl, topic)
              );
            }),
        },
      ),
    [client, model, coverageRechecks],
  );
  useEffect(() => coverageRechecks.run(), [coverageRechecks, state.sessions]);
  // The overview taking or releasing a session's topic changes coverage too,
  // while the connection may keep following it for an open session screen.
  useEffect(() => onOverviewFollowsChanged(() => coverageRechecks.run()), [coverageRechecks]);

  // Focus only gates background requests; React state would redraw the entire
  // overview and embedded transcript during each navigation transition.
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      if (AppState.currentState === 'active') model.start();
      const appState = AppState.addEventListener('change', (nextState) => {
        if (nextState === 'active') model.start();
        else model.stop();
      });
      return () => {
        focused.current = false;
        appState.remove();
        model.stop();
      };
    }, [model]),
  );

  useEffect(
    () =>
      subscribeSettledPermissions((sessionId, toolUseId) => {
        model.settlePermission(sessionId, toolUseId);
        if (focused.current) void model.refresh({ silent: true });
      }),
    [model],
  );

  useEffect(
    () =>
      subscribeSessionStatusMutations((sessionId, status) => {
        model.applySessionStatus(sessionId, status);
      }),
    [model],
  );

  useEffect(
    () =>
      subscribeSessionAutomationMutations((sessionId, automation) => {
        model.applySessionAutomation(
          sessionId,
          automation === null ? undefined : { status: automation.status },
        );
      }),
    [model],
  );

  useEffect(
    () =>
      subscribePullRequestStatusMutations(({ sessionId, pr, number }) => {
        if (pr !== undefined) model.applyPullRequestStatus(sessionId, pr, number);
        if (focused.current) void model.refresh({ silent: true });
      }),
    [model],
  );

  const refresh = useCallback(
    (opts?: { silent?: boolean }) => {
      return model.refresh(opts);
    },
    [model],
  );

  const rename = useCallback(
    (sessionId: string, name: string | null) => {
      void model.rename(sessionId, name);
    },
    [model],
  );

  const setFavorite = useCallback(
    (sessionId: string, favorite: boolean) => {
      void model.setFavorite(sessionId, favorite);
    },
    [model],
  );

  const remove = useCallback(
    (sessionId: string, opts: { force?: boolean; wiki?: boolean } = {}) => {
      return model.delete(sessionId, opts);
    },
    [model],
  );

  const reorder = useCallback(
    (projectId: string | null, ids: string[]) => model.reorder(projectId, ids),
    [model],
  );
  const assistantId = useAssistantSessionId();
  const sessions = useMemo(
    () =>
      assistantId
        ? state.sessions.filter((session) => session.sessionId !== assistantId)
        : state.sessions,
    [assistantId, state.sessions],
  );
  return { ...state, sessions, refresh, rename, setFavorite, remove, reorder };
}
