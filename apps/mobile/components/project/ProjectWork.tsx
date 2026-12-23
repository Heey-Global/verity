import {
  VerityApiError,
  alsoWaiting,
  inboxDismissedKeys,
  inboxItems,
  markerAttention,
  projectDisplayName,
  recentSessions,
  sessionWorkSections,
  retainWorkMembers,
  WORK_PROBLEM_LABELS,
  type SessionWorkEntry,
  modelDisplayName,
  sessionAgentMark,
  sessionBadge,
  sessionLabel,
  sessionTile,
  showsSessionLabel,
  workOrder,
  type InboxAction,
  type InboxItem,
  type ProjectRecord,
  type SessionStatus,
  type SessionSummary,
  type SessionAgentMark,
  type SessionTile,
  type VerityClient,
  projectTitle,
} from '@verity/mobile';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { Alert, Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AgentTileMark } from '../AgentMark';
import { FeedCard, InboxHiddenFold, useInboxFeed, type InboxFeed } from '../inbox/InboxFeed';
import { isActive } from '../../lib/sessionActivity';
import { AnswerButtons, AnswerSheet } from './AnswerSheet';
import { SessionMarkerColumn, sessionMarkers, sessionMarkersLabel } from '../SessionMarkerColumn';
import { SwipeableSessionRow } from '../SessionRowActions';
import { SessionSettingsDialog } from '../SessionSettingsDialog';
import { projectAccess, sessionProjectAccess } from '../../lib/projectAccess';
import { useIsAdministrator } from '../../lib/useIsAdministrator';
import type { IconName } from '../Icon';
import { deleteSessionRequest } from '../../lib/deleteSessionRequest';
import {
  Button,
  FilterChips,
  Group,
  IconButton,
  Row,
  SectionHeader,
  StatusTag,
  Text,
  TileMark,
  useConfirm,
} from '../ui';
import type { Leading, TileMarkGlyph, TileMarkTone } from '../ui';
import type { StatusIntent } from '../ui/Status';
import { useSessionPreviews } from '../../lib/sessionPreviews';
import { useUnread } from '../../hooks/useUnread';

export type WorkFilter = 'now' | 'all' | 'favorites';

const EMPTY: Record<Exclude<WorkFilter, 'now'>, string> = {
  all: 'No sessions in this project yet.',
  favorites:
    Platform.OS === 'web'
      ? 'No favorites. Right-click a session to add one.'
      : 'No favorites. Swipe right on a session to add one.',
};

// Only the states a bare row cannot show carry a tag (showsSessionLabel): running
// has the working dot, done and idle are the absence of one. Done is not green
// here, as it never was in the session list.
const TAG_INTENT: Partial<Record<SessionStatus, StatusIntent>> = {
  awaiting_input: 'needsSetup',
  crashed: 'needsSetup',
  awaiting_dependency: 'optional',
};

const TONE_INTENT: Record<InboxItem['tone'], StatusIntent> = {
  attention: 'needsSetup',
  action: 'action',
  success: 'ready',
  neutral: 'optional',
};

const FLAG_TAG = WORK_PROBLEM_LABELS;

/** The tile corner of a "Needs you" entry, in the tone of the tag it carries. */
const WAITING_TONE: Record<StatusIntent, TileMarkTone> = {
  action: 'action',
  ready: 'success',
  needsSetup: 'attention',
  transient: 'action',
  optional: 'muted',
  unknown: 'muted',
};

/** Answers a row can give in place. A permission is never a row: it is drawn as
 *  its card, which has room for the request to read before allowing it. */
const IN_PLACE: ReadonlySet<InboxAction['kind']> = new Set([
  'answer',
  'merge',
  'resume',
  'repair_project',
  'qa_decision',
]);

export { isActive };

/** A project's own item is about its sandbox; its settings explain and repair it. */
function openSandbox(projectId: string) {
  router.push({ pathname: '/project/[id]/settings/sandbox', params: { id: projectId } });
}

export type NeedsYouEntry = SessionWorkEntry;
export const nowSections = sessionWorkSections;

/**
 * Which sessions the All and favorites filters keep. All leaves out the sessions
 * QA works its cases in; a session the user made a favorite stays one.
 */
export function workFilter(
  session: SessionSummary,
  filter: Exclude<WorkFilter, 'now'>,
  hidden?: ReadonlySet<string>,
): boolean {
  if (filter === 'favorites') return session.favorite === true;
  return hidden?.has(session.sessionId) !== true;
}

// The tile's phase glyph: git symbols for code, so a pull request's verdict is
// always a mark on a PR glyph and never a bare check or cross.
const TILE_ICON: Record<SessionTile['glyph'], IconName> = {
  pull_request: 'git-pull-request',
  merged: 'git-merge',
  automation: 'repeat',
  session: 'message-square',
};

const TILE_INTENT: Record<SessionTile['tone'], StatusIntent | undefined> = {
  progress: 'transient',
  ready: 'ready',
  problem: 'needsSetup',
  quiet: undefined,
};

const RESULT_MARK: Record<
  NonNullable<SessionTile['result']>,
  { tone: TileMarkTone; glyph: TileMarkGlyph }
> = {
  running: { tone: 'action', glyph: 'loader' },
  passed: { tone: 'success', glyph: 'check' },
  failed: { tone: 'attention', glyph: 'x' },
  conflict: { tone: 'attention', glyph: '!' },
  checking: { tone: 'muted', glyph: 'more-horizontal' },
};

/** The line under a session's name: its pull request and what it wants, else its model. */
function workSubtitle(session: SessionSummary, unread: boolean): string | undefined {
  const parts: string[] = [];
  const pr = session.pullRequest;
  if (pr) {
    parts.push(`PR #${String(pr.number)}`);
    if (pr.phase === 'merged') parts.push('merged');
    else if (pr.phase === 'closed') parts.push('closed');
  }
  if (session.status === 'running' || session.backgroundWorking === true)
    parts.push('Agent working');
  else if (session.status === 'awaiting_dependency') parts.push('Waiting on another session');
  // The same PR signals the session list marks (CI failed, ready to merge, …).
  for (const flag of markerAttention({
    status: session.status,
    pr: session.pr ?? session.pullRequest,
    attention: session.attention,
  }))
    if (flag.kind !== 'unread') parts.push(flag.label);
  if (unread) parts.push('Unread');
  if (parts.length > 0) return parts.join(' · ');
  return session.model ? modelDisplayName(session.model) : undefined;
}

/** The item carries its own answers or input, beyond a way into the session. */
function decidedInPlace(item: InboxItem): boolean {
  return (
    (item.kind === 'permission' && item.message !== undefined) ||
    item.lines !== undefined ||
    item.actions.some((action) => action.kind !== 'open_session')
  );
}

/** What an item asks, under its session's name: the question, else what happened. */
function itemSubtitle(item: InboxItem, label: string): string | undefined {
  return item.title === label ? item.message : item.title;
}

/**
 * A project's sessions, filtered and ordered by what they need.
 *
 * Now shows live decisions, work in progress and unread results in separate
 * sections. Home reuses this list, adding project context to the same rows. A section
 * with nothing in it is left out. All lists every session in {@link workOrder};
 * the star keeps the favorites.
 *
 * Home, a project's page and a project card all draw this list with the same
 * mechanics; Home only feeds it every project's items (and adds meetings). An
 * item dismissed in one waits, restorable, in the fold under Now of every list
 * that holds it.
 *
 * Each row leads with its {@link sessionTile}: the pull request's phase and
 * verdict, else automation, else a neutral tile, with the agent's state (working,
 * new answer, waiting) as the tile's top mark; in "Needs you" that corner takes
 * the tone of what it waits for, and a permission card leads with the same tile. The trailing column keeps the star, automation and
 * link markers. A row opens its session; swipe actions
 * and the browser context menu offer favorite, session settings (rename, move,
 * linked sessions) and delete.
 */
export function ProjectWork({
  client,
  projectId,
  sessions: serverSessions,
  feed,
  leadingRows = [],
  qaSessions,
  hiddenSessions,
  initialFilter = 'now',
  layoutRevision = 0,
  overview = false,
  projects = [],
  viewer,
  onSectionsChange,
  onOpenSession,
  onNewSession,
  selectedSessionId,
  onChanged,
}: {
  client: VerityClient;
  /** The project a new session starts in; none for sessions outside a project. */
  projectId?: string | undefined;
  sessions: readonly SessionSummary[];
  selectedSessionId?: string | null | undefined;
  /** The page's inbox feed: what waits on the operator and how to answer it.
   *  Without one, the list keeps its own from the sessions, so every list —
   *  Home, a project's page, a project card — answers, dismisses and restores
   *  the same way. */
  feed?: InboxFeed | undefined;
  /** Rows the page adds at the top of "Needs you", such as severe findings. */
  leadingRows?: readonly ReactElement[];
  /** Sessions QA started or sent repairs to: marked "From QA". */
  qaSessions?: ReadonlySet<string> | undefined;
  /** Sessions QA works its cases in: reached through the case on the QA page,
   *  listed here only while they wait for the user. */
  hiddenSessions?: ReadonlySet<string> | undefined;
  initialFilter?: WorkFilter;
  /** Home reuses the same list without the project-only toolbar. */
  overview?: boolean;
  projects?: readonly ProjectRecord[];
  /** The person's rights in `projectId`, for a list of one project's sessions;
   *  a session of a project in `projects` follows that project's rights. */
  viewer?: ProjectRecord['viewer'];
  onSectionsChange?: (counts: { needs: number; active: number; results: number }) => void;
  /** Explicit refreshes reset order; live reloads update group membership. */
  layoutRevision?: number | undefined;
  /** `mockups` opens the session with its mockup review in front. */
  onOpenSession: (sessionId: string, options?: { mockups?: boolean }) => void;
  /** Starts a session in `projectId` in place, as the wide layout's pane does;
   *  without it the plus navigates to the `/new` route. */
  onNewSession?: ((projectId: string) => void) | undefined;
  /** After a rename, favorite, move, link or delete of `sessionId`, so the page
   *  and its host (the wide layout's list and session pane) catch up. */
  onChanged: (sessionId: string, deleted: boolean) => void;
}) {
  // Keep confirmed removals hidden across stale parent refreshes while the
  // server stops the session and cleans up its worktree.
  const [removedIds, setRemovedIds] = useState<ReadonlySet<string>>(() => new Set());
  const sessions = useMemo(
    () => serverSessions.filter((session) => !removedIds.has(session.sessionId)),
    [serverSessions, removedIds],
  );
  const [filter, setFilter] = useState<WorkFilter>(initialFilter);
  // The key, not the item: the sheet follows the live feed, so a question
  // answered elsewhere while it is open closes it instead of offering stale
  // answers to a session that no longer waits.
  const [answeringKey, setAnsweringKey] = useState<string | null>(null);
  const { unread: unreadIds, markSeen } = useUnread(client, sessions);
  const ordered = useMemo(
    () =>
      workOrder(
        sessions,
        new Map(
          sessions.flatMap((session) =>
            !unreadIds.has(session.sessionId) && session.eventCount !== undefined
              ? [[session.sessionId, session.eventCount] as const]
              : [],
          ),
        ),
      ),
    [sessions, unreadIds],
  );
  const previews = useSessionPreviews();
  // A list given no feed keeps one of its own over its sessions. Built either
  // way (hooks cannot be conditional) and left empty when the page has a feed.
  const ownsFeed = feed === undefined;
  // The host reloads the answered or dismissed session, as after any edit here.
  const ownSaved = useCallback(
    (item: InboxItem) => {
      if (item.sessionId !== undefined) onChanged(item.sessionId, false);
    },
    [onChanged],
  );
  const ownAll = useMemo(
    () => (ownsFeed ? inboxItems({ sessions, projects: [], now: Date.now() }) : []),
    [ownsFeed, sessions],
  );
  const ownHidden = useMemo(
    () => (ownsFeed ? inboxDismissedKeys({ sessions, projects: [] }) : new Set<string>()),
    [ownsFeed, sessions],
  );
  const ownFeed = useInboxFeed({
    client,
    all: ownAll,
    serverHidden: ownHidden,
    onOpenSession,
    onRepairProject: openSandbox,
    onSaved: ownSaved,
  });
  const inbox = feed ?? ownFeed;
  const items = inbox.items;
  const answering =
    answeringKey === null ? null : (items?.find((item) => item.key === answeringKey) ?? null);
  useEffect(() => {
    if (answeringKey !== null && answering === null) setAnsweringKey(null);
  }, [answeringKey, answering]);
  const freshNow = useMemo(() => {
    const sections = nowSections(sessions, items ?? [], unreadIds, ordered);
    if (!hiddenSessions?.size) return sections;
    // A QA case's session shows up here only when it waits for the user.
    const shown = (session: SessionSummary) => !hiddenSessions.has(session.sessionId);
    return {
      ...sections,
      active: sections.active.filter(shown),
      results: sections.results.filter(shown),
    };
  }, [sessions, items, unreadIds, ordered, hiddenSessions]);
  // The visible item of each session, so All tags it the way Now does.
  const itemFor = useMemo(() => {
    const map = new Map<string, InboxItem>();
    for (const item of items ?? [])
      if (item.sessionId !== undefined && !map.has(item.sessionId)) map.set(item.sessionId, item);
    return map;
  }, [items]);
  const freshListed = useMemo(
    () =>
      filter === 'now'
        ? []
        : ordered.filter((session) => workFilter(session, filter, hiddenSessions)),
    [filter, ordered, hiddenSessions],
  );
  // Store identity and placement only: every row still reads live status/actions.
  const [layout, setLayout] = useState(() => ({
    filter,
    layoutRevision,
    projectId,
    source: sessions,
    nowSource: freshNow,
    ids: freshListed.map((s) => s.sessionId),
    needs: freshNow.needsYou.flatMap((e) => (e.kind === 'session' ? [e.session.sessionId] : [])),
    active: freshNow.active.map((s) => s.sessionId),
    results: freshNow.results.map((s) => s.sessionId),
  }));
  const reset =
    layout.filter !== filter ||
    layout.layoutRevision !== layoutRevision ||
    layout.projectId !== projectId;
  const live = new Map(sessions.map((s) => [s.sessionId, s]));
  // Decisions and activity follow live facts; reading alone keeps a result in place.
  const needs = retainWorkMembers(
    reset ? [] : layout.needs,
    freshNow.needsYou.flatMap((e) => (e.kind === 'session' ? [e.session.sessionId] : [])),
  );
  const active = retainWorkMembers(
    reset ? [] : layout.active,
    freshNow.active.map((s) => s.sessionId),
  );
  const previousProjects = new Map(layout.source.map((s) => [s.sessionId, s.projectId]));
  const retainedResults = reset
    ? []
    : layout.results.filter((id) => {
        const session = live.get(id);
        return (
          session !== undefined &&
          session.projectId === previousProjects.get(id) &&
          !needs.includes(id) &&
          !active.includes(id)
        );
      });
  const results = retainWorkMembers(reset ? [] : layout.results, [
    ...new Set([...freshNow.results.map((s) => s.sessionId), ...retainedResults]),
  ]);
  // All keeps its visit order even after a row finishes or is read.
  const retain = (previous: string[], candidates: string[]) => {
    const kept = reset ? [] : previous.filter((id) => live.has(id));
    return [...kept, ...candidates.filter((id) => !kept.includes(id))];
  };
  const ids = retain(
    filter === 'favorites'
      ? layout.ids.filter((id) => live.get(id)?.favorite === true)
      : layout.ids.filter((id) => hiddenSessions?.has(id) !== true),
    freshListed.map((s) => s.sessionId),
  );
  if (reset || layout.source !== sessions || layout.nowSource !== freshNow) {
    setLayout({
      filter,
      layoutRevision,
      projectId,
      source: sessions,
      nowSource: freshNow,
      ids,
      needs,
      active,
      results,
    });
  }
  const currentNeeds = new Map(
    freshNow.needsYou.flatMap((e) =>
      e.kind === 'session' ? [[e.session.sessionId, e] as const] : [],
    ),
  );
  const now = {
    needsYou: [
      ...freshNow.needsYou.filter((e) => e.kind === 'project'),
      ...needs.map((id) => currentNeeds.get(id)!),
    ],
    active: active.map((id) => live.get(id)!),
    results: results.map((id) => live.get(id)!),
  };
  const listed = ids.map((id) => live.get(id)!);
  // Home only: the latest sessions none of the sections above holds, so one that
  // finished and was read stays reachable without opening its project.
  const recent = overview
    ? recentSessions(
        sessions,
        new Set([
          ...now.needsYou.flatMap((e) => (e.kind === 'session' ? [e.session.sessionId] : [])),
          ...now.active.map((s) => s.sessionId),
          ...now.results.map((s) => s.sessionId),
        ]),
      )
    : [];
  const needsCount = leadingRows.length + now.needsYou.length;
  const nowCount = needsCount + now.active.length + now.results.length;
  useEffect(() => {
    onSectionsChange?.({
      needs: needsCount,
      active: now.active.length,
      results: freshNow.results.length,
    });
  }, [onSectionsChange, needsCount, now.active.length, freshNow.results.length]);
  const filters: readonly { value: WorkFilter; label: string; icon?: 'star' }[] = [
    { value: 'now', label: nowCount > 0 ? `Now · ${String(nowCount)}` : 'Now' },
    { value: 'all', label: 'All' },
    { value: 'favorites', label: 'Favorites', icon: 'star' },
  ];
  const [settings, setSettings] = useState<{
    session: SessionSummary;
    // Moving reaches other projects, which this page does not hold.
    projects: ProjectRecord[];
  }>();

  // A session follows its project's rights; this page's own project is
  // `viewer`. Outside any project it is an administrator's (ADR 0023 §1).
  const administrator = useIsAdministrator();
  const accessOf = (session: SessionSummary, list: readonly ProjectRecord[] = projects) => {
    const find = (from: readonly ProjectRecord[]) =>
      from.find((project) => project.id === session.projectId);
    const listed = find(list) ?? find(projects);
    if (listed === undefined && projectId !== undefined && session.projectId === projectId)
      return projectAccess(viewer);
    return sessionProjectAccess(listed, administrator);
  };
  const settingsAccess = settings
    ? accessOf(settings.session, settings.projects)
    : projectAccess(viewer);
  const failed = (title: string) => (caught: unknown) =>
    Alert.alert(title, caught instanceof Error ? caught.message : 'Please try again.');
  const openSettings = (session: SessionSummary) => {
    void client
      .listProjects()
      .catch(() => [] as ProjectRecord[])
      .then((projects) => setSettings({ session, projects }));
  };
  // The settings need Execute in the session's project, deleting needs Manage
  // (ADR 0023 §1); a star is the person's own. The row leaves out what the
  // server would refuse.
  const rowActions = (session: SessionSummary) => {
    const access = accessOf(session);
    return {
      // Starring needs only read access, which a session outside a project
      // gives an administrator alone.
      onToggleFavorite:
        session.projectId != null || administrator !== false
          ? () => toggleFavorite(session)
          : undefined,
      onEdit: access.execute ? () => openSettings(session) : undefined,
      onDelete: access.manage ? () => confirmRemove(session) : undefined,
    };
  };
  const toggleFavorite = (session: SessionSummary) =>
    void client
      .setSessionFavorite(session.sessionId, session.favorite !== true)
      .then(() => onChanged(session.sessionId, false), failed('Could not update favorite'));
  const [confirm, confirmSheet] = useConfirm();
  const remove = (session: SessionSummary, force = false, wiki = false) => {
    setRemovedIds((previous) => new Set(previous).add(session.sessionId));
    setSettings(undefined);
    void client
      .deleteSession(session.sessionId, {
        ...(force ? { force } : {}),
        ...(wiki ? { wiki } : {}),
      })
      .then(
        () => onChanged(session.sessionId, true),
        (caught) => {
          setRemovedIds((previous) => {
            const next = new Set(previous);
            next.delete(session.sessionId);
            return next;
          });
          if (caught instanceof VerityApiError && caught.status === 409 && !force) {
            Alert.alert(
              'Session is still running',
              `Verity could not stop "${sessionLabel(session)}" automatically. Delete it anyway? This permanently removes its history and worktree.`,
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Delete anyway',
                  style: 'destructive',
                  onPress: () => remove(session, true, wiki),
                },
              ],
            );
            return;
          }
          failed('Could not delete session')(caught);
        },
      );
  };
  const confirmRemove = (session: SessionSummary, afterSheet = false) =>
    confirm(
      deleteSessionRequest(
        {
          label: sessionLabel(session),
          projectId: session.projectId ?? null,
          automation: Boolean(session.automation),
        },
        ({ wiki }) => remove(session, false, wiki),
        afterSheet,
      ),
    );

  /**
   * A session's tile, the same in every section: the pull request's phase and
   * verdict, with the agent's state on the top corner. In "Needs you" the top
   * corner carries what the entry waits for, in the tone of its tag, so every
   * entry there leads the same way (docs/design-system.md § 5.2).
   */
  const tileLeading = (
    session: SessionSummary,
    tile: SessionTile,
    agent: SessionAgentMark | undefined,
    waitingIntent?: StatusIntent,
  ): Leading => {
    const result = tile.result !== undefined ? RESULT_MARK[tile.result] : undefined;
    const tileIntent = TILE_INTENT[tile.tone];
    // An agent asking keeps its "?" everywhere; otherwise a waiting entry's
    // corner takes its tag's tone, which outranks working or unread.
    const shownAgent = waitingIntent === undefined || agent === 'question' ? agent : undefined;
    const top =
      shownAgent !== undefined ? (
        <AgentTileMark mark={shownAgent} testID={`work-agent-${session.sessionId}`} />
      ) : waitingIntent !== undefined ? (
        <View testID={`work-waiting-${session.sessionId}`}>
          <TileMark tone={WAITING_TONE[waitingIntent]} />
        </View>
      ) : undefined;
    return {
      icon: TILE_ICON[tile.glyph],
      ...(tileIntent !== undefined ? { intent: tileIntent } : { quiet: true }),
      marks: {
        top,
        bottom:
          result !== undefined ? (
            <View
              testID={`work-result-${session.sessionId}`}
              accessibilityRole="image"
              accessibilityLabel={tile.label}
            >
              <TileMark tone={result.tone} glyph={result.glyph} />
            </View>
          ) : undefined,
      },
    };
  };
  const tileOf = (session: SessionSummary) =>
    sessionTile({ ...session, pr: session.pr ?? session.pullRequest });
  // Active work owns the status mark until the agent finishes.
  const activityOf = (session: SessionSummary) => {
    const working = isActive(session);
    return { working, unread: !working && unreadIds.has(session.sessionId) };
  };
  const agentOf = (session: SessionSummary) =>
    sessionAgentMark({ status: session.status, ...activityOf(session) });

  const sessionRow = (
    session: SessionSummary,
    waiting?: {
      tag: string;
      intent: StatusIntent;
      subtitle?: string | undefined;
      item?: InboxItem;
      /** Drawn in "Needs you": the tile's corner in the tag's tone, the
       *  item's question as subtitle, its answers, and the chevron. */
      needs?: boolean;
    },
  ) => {
    const needs = waiting?.needs === true;
    const label = sessionLabel(session);
    const { working, unread } = activityOf(session);
    const context = overview ? projects.find((p) => p.id === session.projectId) : undefined;
    const subtitle = waiting?.subtitle ?? workSubtitle(session, unread);
    const marked =
      qaSessions?.has(session.sessionId) === true
        ? subtitle
          ? `From QA · ${subtitle}`
          : 'From QA'
        : subtitle;
    const displaySubtitle = context ? `${projectDisplayName(context)} · ${marked ?? ''}` : marked;
    const item = waiting?.item;
    const tile = tileOf(session);
    const agent = sessionAgentMark({ status: session.status, working, unread });
    const statusTag =
      waiting !== undefined
        ? { label: waiting.tag, intent: waiting.intent }
        : showsSessionLabel(session.status) && TAG_INTENT[session.status] !== undefined
          ? { label: sessionBadge(session.status).label, intent: TAG_INTENT[session.status]! }
          : undefined;
    const markers = sessionMarkers({
      favorite: session.favorite === true,
      linked: session.linked,
      automation: session.automation?.status,
      shared: previews.urls.has(session.sessionId)
        ? previews.online.has(session.sessionId)
          ? 'online'
          : 'local'
        : undefined,
    });
    const spoken = [
      label,
      context ? projectDisplayName(context) : null,
      waiting?.subtitle,
      // From the same mark the tile draws, so the screen and VoiceOver never
      // disagree; waiting is spoken by the tag that names what it waits for.
      agent === 'working' ? 'working' : agent === 'unread' ? 'new answer' : null,
      unread && agent !== 'unread' ? 'unread messages' : null,
      // The row speaks one label, so the subtitle's PR verdict is not read on its
      // own; the tile says it instead, unless the tag already does.
      !needs &&
      (tile.glyph === 'pull_request' || tile.glyph === 'merged') &&
      tile.label.toLowerCase() !== statusTag?.label.toLowerCase()
        ? tile.label
        : null,
      statusTag?.label,
      markers.length > 0 ? sessionMarkersLabel(markers) : null,
    ]
      .filter((part): part is string => typeof part === 'string' && part !== '')
      .join(', ');
    return (
      <SwipeableSessionRow
        key={session.sessionId}
        favorite={session.favorite === true}
        label={label}
        {...rowActions(session)}
      >
        <Row
          title={label}
          active={session.sessionId === selectedSessionId}
          // Merged and quiet: the work is done and the row only waits to be
          // deleted, so it recedes the way it sinks to the bottom of the list. A
          // star keeps it with the favorites, at full strength.
          settled={
            tile.glyph === 'merged' &&
            agent === undefined &&
            statusTag === undefined &&
            session.favorite !== true
          }
          subtitle={displaySubtitle}
          leading={tileLeading(session, tile, agent, needs ? waiting?.intent : undefined)}
          // In "Needs you" the tag leads the subtitle, so the title keeps the
          // width the chevron leaves instead of wrapping beside the tag.
          tag={
            needs && statusTag !== undefined ? (
              <View style={styles.trailing}>
                <StatusTag intent={statusTag.intent} label={statusTag.label} />
                {unread ? (
                  <View accessibilityRole="image" accessibilityLabel="Unread messages">
                    <TileMark tone="action" />
                  </View>
                ) : null}
              </View>
            ) : undefined
          }
          action={
            item?.dismiss !== undefined ? (
              <IconButton
                icon="x"
                accessibilityLabel="Dismiss"
                onPress={() => inbox.dismiss(item)}
              />
            ) : undefined
          }
          trailing={
            (!needs && statusTag !== undefined) || markers.length > 0 ? (
              <View style={styles.trailing}>
                {!needs && statusTag !== undefined ? (
                  <StatusTag intent={statusTag.intent} label={statusTag.label} />
                ) : null}
                <SessionMarkerColumn
                  markers={markers}
                  previewUrl={previews.urls.get(session.sessionId) ?? null}
                />
              </View>
            ) : undefined
          }
          navigates={needs}
          answers={needs && item !== undefined ? answersFor(item) : undefined}
          onPress={() => {
            markSeen(session.sessionId, session.eventCount, session.eventCountVersion);
            onOpenSession(session.sessionId);
          }}
          accessibilityLabel={spoken}
          accessibilityHint={
            Platform.OS === 'web'
              ? 'Opens the session. Right-click for favorite, edit and delete actions.'
              : 'Opens the session. Swipe right to favorite, or left to edit or delete.'
          }
        />
      </SwipeableSessionRow>
    );
  };
  const answersOf = (item: InboxItem) => item.actions.filter((action) => IN_PLACE.has(action.kind));
  const send = (item: InboxItem, action: InboxAction) => {
    // `perform` reports failures as outcomes; anything it throws is
    // unexpected, but the operator still has to learn it was not sent.
    inbox.run(item, action).catch(() => {
      Alert.alert('Not sent', 'Something went wrong. Open the session and try again.');
    });
  };
  const answersFor = (item: InboxItem) => {
    const answers = answersOf(item);
    const links = item.actions.filter(
      (action) => action.kind === 'open_session' || action.kind === 'review_mockups',
    );
    if (answers.length === 0 && links.length === 0) return undefined;
    // Only this item's answers wait; the other rows stay answerable.
    const locked = inbox.pending.has(item.key);
    return (
      <View style={styles.answers}>
        <AnswerButtons
          answers={answers}
          pending={inbox.pending.get(item.key) ?? false}
          disabled={locked}
          onMore={() => setAnsweringKey(item.key)}
          onAnswer={(action) => send(item, action)}
        />
        {links.map((action) => (
          <Button
            key={`${action.kind}:${action.label}`}
            label={action.label}
            variant="secondary"
            size="small"
            onPress={() => send(item, action)}
          />
        ))}
      </View>
    );
  };
  const needsYouRow = (entry: NeedsYouEntry): ReactElement => {
    if (entry.kind === 'project') {
      const { item } = entry;
      // Across projects the row is named by its project; on the project's own
      // page by what is wrong with it.
      const open = overview
        ? item.actions.find((action) => action.kind === 'open_project')
        : undefined;
      return (
        <Row
          key={item.key}
          title={overview ? item.title : item.context}
          subtitle={
            overview ? [item.context, item.message].filter(Boolean).join(' · ') : item.message
          }
          leading={{ icon: 'server', intent: 'needsSetup' }}
          tag={<StatusTag intent={TONE_INTENT[item.tone]} label={item.tag} />}
          // Where the item can say more: its project when it leads there (from
          // Home), else the sandbox settings, which explain it even when no
          // answer can be given here, such as a stalled update.
          navigates
          onPress={() =>
            open !== undefined && !open.sandbox
              ? send(item, open)
              : openSandbox(item.projectId ?? projectId ?? '')
          }
          answers={answersFor(item)}
          action={
            item.dismiss !== undefined ? (
              <IconButton
                icon="x"
                accessibilityLabel="Dismiss"
                onPress={() => inbox.dismiss(item)}
              />
            ) : undefined
          }
        />
      );
    }
    const { session, item, flag } = entry;
    if (item !== undefined) {
      // One session, one entry: the most pressing item leads and the others are
      // named on it. Each comes forward in turn once the one before is answered,
      // and the session itself shows them all.
      const also = entry.additionalItems ?? [];
      // A permission decided here is decided on what the tool will receive,
      // which a row has no room for; it is drawn as its card, with the request
      // one tap away. One only reviewed in its session (a command, a secret run)
      // shows nothing a row cannot, so it stays a row like every other entry.
      if (item.kind === 'permission' && decidedInPlace(item))
        return (
          <FeedCard
            key={session.sessionId}
            feed={inbox}
            item={item}
            selected={session.sessionId === selectedSessionId}
            unread={unreadIds.has(session.sessionId)}
            also={also}
            leading={tileLeading(
              session,
              tileOf(session),
              agentOf(session),
              TONE_INTENT[item.tone],
            )}
          />
        );
      const subtitle = itemSubtitle(item, sessionLabel(session));
      return sessionRow(session, {
        tag: item.tag,
        intent: TONE_INTENT[item.tone],
        subtitle:
          also.length > 0
            ? [subtitle, alsoWaiting(also)].filter((part) => part !== undefined).join(' · ')
            : subtitle,
        item,
        needs: true,
      });
    }
    if (flag === undefined) return sessionRow(session);
    // The tag names the problem; the line under the name says where it is.
    const pr = session.pullRequest;
    return sessionRow(session, {
      tag: FLAG_TAG[flag!.kind]!,
      intent: 'needsSetup',
      subtitle: pr ? `PR #${String(pr.number)} · ${pr.title}` : flag!.label,
      needs: true,
    });
  };

  return (
    <View style={styles.root} testID="project-work">
      {!overview ? (
        <View style={styles.toolbar}>
          <View style={styles.flex}>
            <FilterChips
              options={filters}
              value={filter}
              onChange={setFilter}
              accessibilityLabel="Filter sessions"
              compact
            />
          </View>
          {projectAccess(viewer).execute ? (
            <IconButton
              icon="plus"
              accessibilityLabel="New session"
              onPress={() =>
                projectId && onNewSession
                  ? onNewSession(projectId)
                  : router.push(projectId ? { pathname: '/new', params: { projectId } } : '/new')
              }
            />
          ) : null}
        </View>
      ) : null}
      {filter === 'now' ? (
        <>
          {needsCount > 0 ? (
            <View style={styles.section} testID="work-needs-you">
              <SectionHeader title={`Needs you · ${String(needsCount)}`} flush />
              <Group>
                {leadingRows}
                {now.needsYou.map(needsYouRow)}
              </Group>
            </View>
          ) : null}
          {now.active.length > 0 ? (
            <View style={styles.section} testID="work-active">
              <SectionHeader title={`In progress · ${String(now.active.length)}`} flush />
              <Group>{now.active.map((session) => sessionRow(session))}</Group>
            </View>
          ) : null}
          {now.results.length > 0 ? (
            <View style={styles.section} testID="work-results">
              <SectionHeader title={`Results · ${String(now.results.length)}`} flush />
              <Group>{now.results.map((session) => sessionRow(session))}</Group>
            </View>
          ) : null}
          {recent.length > 0 ? (
            <View style={styles.section} testID="work-recent">
              <SectionHeader title="Recent" flush />
              <Group>{recent.map((session) => sessionRow(session))}</Group>
            </View>
          ) : null}
        </>
      ) : listed.length === 0 ? (
        <Text variant="body" tone="muted" style={styles.empty}>
          {EMPTY[filter]}
        </Text>
      ) : (
        <Group>
          {listed.map((session) => {
            const item = itemFor.get(session.sessionId);
            return item !== undefined
              ? sessionRow(session, {
                  tag: item.tag,
                  intent: TONE_INTENT[item.tone],
                })
              : sessionRow(session);
          })}
        </Group>
      )}
      {/* Under every filter, so a dismissed item can always be restored. */}
      <InboxHiddenFold feed={inbox} />
      <AnswerSheet
        item={answering}
        answers={answering !== null ? answersOf(answering) : []}
        onAnswer={(action) => {
          const item = answering!;
          setAnsweringKey(null);
          send(item, action);
        }}
        onOpenSession={
          answering?.sessionId !== undefined
            ? () => {
                const id = answering.sessionId!;
                setAnsweringKey(null);
                onOpenSession(id);
              }
            : undefined
        }
        onClose={() => setAnsweringKey(null)}
      />
      {settings ? (
        <SessionSettingsDialog
          key={settings.session.sessionId}
          sessionId={settings.session.sessionId}
          sessionName={settings.session.name ?? null}
          displayName={sessionLabel(settings.session)}
          projectId={settings.session.projectId ?? null}
          projectName={
            projectTitle(
              settings.projects.find((project) => project.id === settings.session.projectId),
            ) ?? 'No project'
          }
          canMove={
            administrator !== false &&
            settings.session.status !== 'running' &&
            settings.projects.some(
              (project) => project.id === settings.session.projectId && project.kind === 'local',
            )
          }
          moveDisabledReason={
            administrator === false
              ? 'Administrators move sessions between projects.'
              : settings.session.status === 'running'
                ? 'Finish the current turn before changing projects.'
                : 'Moving is available for normal sessions in local projects.'
          }
          canDelete={settingsAccess.manage}
          client={client}
          projects={settings.projects
            .filter((project) => project.kind === 'local')
            .map((project) => ({ id: project.id, name: projectTitle(project) }))}
          onClose={() => setSettings(undefined)}
          onDelete={() => {
            // One sheet at a time: the confirmation replaces the settings.
            const { session } = settings;
            setSettings(undefined);
            confirmRemove(session, true);
          }}
          onChanged={() => onChanged(settings.session.sessionId, false)}
        />
      ) : null}
      {confirmSheet}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { gap: theme.spacing.md },
  flex: { flex: 1 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  section: { gap: theme.spacing.sm },
  empty: { paddingVertical: theme.spacing.md },
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  trailing: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
}));
