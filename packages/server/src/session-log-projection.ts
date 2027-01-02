import type { SequencedEvent, SessionEventStats, SessionProjectionFacts } from '@verity/store';
import { openQuestionFromLog, type OpenQuestion } from './open-question.js';
import {
  currentTurnPermissionRequests,
  requestInitiatorFromProjection,
  type PendingPermissionRequest,
} from './session-inbox-facts.js';
import {
  deriveSessionStatusFromProjection,
  permissionEventAwaitsInput,
  sessionHasOpenTasks,
  type SessionStatus,
} from './status.js';

/**
 * What a session summary takes from one state of the session's log, and from
 * nothing else. Conductor state, caches and the viewer are applied on top of it
 * at every read, so a projection can be reused for as long as the log is
 * unchanged without freezing anything live.
 */
export interface SessionLogProjection {
  /** `deriveSessionStatusFromProjection`, before the conductor's busy state. */
  readonly status: SessionStatus;
  readonly awaitsPermission: boolean;
  readonly openTasks: boolean;
  /** What the last turn asked, before the conductor decides whether it waits. */
  readonly question: OpenQuestion | undefined;
  readonly requestInitiator: string | undefined;
  /** Every permission the current turn raised; the conductor picks the open ones. */
  readonly permissionRequests: ReadonlyMap<string, PendingPermissionRequest>;
}

export function projectSessionLog(
  logged: readonly SequencedEvent[],
  facts: Pick<SessionProjectionFacts, 'lastEventSeq'>,
): SessionLogProjection {
  const events = logged.map(({ event }) => event);
  // Unread counts include only agent text; the seq still identifies a nonempty log.
  const status = deriveSessionStatusFromProjection(events, facts.lastEventSeq === 0 ? 0 : 1);
  return {
    status,
    awaitsPermission: permissionEventAwaitsInput(events),
    openTasks: sessionHasOpenTasks(events),
    question: openQuestionFromLog(logged, status),
    requestInitiator: requestInitiatorFromProjection(events),
    permissionRequests: currentTurnPermissionRequests(events),
  };
}

/** The log facts a summary reads, without the event tail it was derived from. */
export type SummaryLogFacts = Omit<SessionProjectionFacts, 'events' | 'eventsTruncated'>;

interface CachedLog {
  revision: string;
  lastEventSeq: number;
  lastActivityAt: number | null;
  facts: SummaryLogFacts;
  projection: SessionLogProjection;
  usedAt: number;
}

/**
 * Permission requests are the one part of an entry that can be large: each
 * carries up to `PERMISSION_INPUT_MAX_BYTES` of tool input, and an idle session
 * keeps its last turn's requests. The cache as a whole holds at most this many,
 * about 2 MiB of input; a single projection with more than
 * {@link MAX_SESSION_PERMISSION_REQUESTS} is not kept at all and is simply read again.
 */
const MAX_CACHED_PERMISSION_REQUESTS = 512;
const MAX_SESSION_PERMISSION_REQUESTS = 64;

/** Apart from permission requests an entry holds a handful of small derived
 *  values; this bound keeps sessions that no longer exist from accumulating. */
export const LOG_PROJECTION_CACHE_MAX_SESSIONS = 2_048;

/**
 * How long an entry nobody read may hold its place in a full cache. The list
 * reads every session in the same order on each poll, so evicting the least
 * recently used entry to admit a new one would evict exactly the entry the next
 * poll needs, and a full cache would miss on every session. A full cache
 * therefore turns new entries away and only gives up entries that have not been
 * read for this long, such as those of deleted sessions.
 */
const IDLE_ENTRY_MS = 5 * 60_000;

/**
 * Projections of unchanged session logs, so the overview reads and derives only
 * the logs that moved since it last looked.
 *
 * `GET /sessions` summarizes every session on each read, and the live hub reads
 * it again after every session invalidation. Most of those logs have not changed
 * in between, yet each read fetched and parsed their projection tails, and for a
 * tail that does not reach its turn's opening prompt, the whole projected log.
 *
 * The key is the log's `session_event_stats` revision and last seq, exactly as
 * for the activity route's cache: the trigger advances the revision on every
 * insert, update and delete of an event, including ones below the last seq, and
 * the seq separates a deleted and recreated session whose revision starts over.
 * The newest event's time is part of it too: when the event table is emptied
 * with its identity restarted, as test fixtures do between cases, revision and
 * seq both start over and a reused session id could otherwise match.
 * Only log-derived values are kept, never the event tail. Besides permission
 * requests (budgeted below) an entry holds small values: the newest rate-limit
 * state per provider window, the token totals and at most one choices block.
 * When the cache is full it keeps what it holds; see {@link IDLE_ENTRY_MS}.
 */
export class SessionLogProjectionCache {
  private readonly entries = new Map<string, CachedLog>();
  private permissionRequests = 0;

  constructor(
    private readonly maxSessions: number,
    private readonly now: () => number = Date.now,
  ) {}

  private delete(sessionId: string): void {
    const cached = this.entries.get(sessionId);
    if (cached === undefined) return;
    this.permissionRequests -= cached.projection.permissionRequests.size;
    this.entries.delete(sessionId);
  }

  get(
    sessionId: string,
    stats: Pick<SessionEventStats, 'revision' | 'lastEventSeq' | 'lastActivityAt'> | undefined,
  ): { facts: SummaryLogFacts; projection: SessionLogProjection } | undefined {
    const cached = this.entries.get(sessionId);
    if (cached === undefined) return undefined;
    if (
      stats === undefined ||
      cached.revision !== stats.revision ||
      cached.lastEventSeq !== stats.lastEventSeq ||
      cached.lastActivityAt !== stats.lastActivityAt
    ) {
      this.delete(sessionId);
      return undefined;
    }
    cached.usedAt = this.now();
    this.entries.delete(sessionId);
    this.entries.set(sessionId, cached);
    return cached;
  }

  set(sessionId: string, facts: SessionProjectionFacts, projection: SessionLogProjection): void {
    this.delete(sessionId);
    // A session without a log has no revision to recognise it by.
    if (facts.revision === '') return;
    if (projection.permissionRequests.size > MAX_SESSION_PERMISSION_REQUESTS) return;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- destructure-omit
    const { events, eventsTruncated, ...summaryFacts } = facts;
    this.entries.set(sessionId, {
      revision: facts.revision,
      lastEventSeq: facts.lastEventSeq,
      lastActivityAt: facts.lastActivityAt,
      facts: summaryFacts,
      projection,
      usedAt: this.now(),
    });
    this.permissionRequests += projection.permissionRequests.size;
    // Entries are kept in order of last use, so the first one is the idlest.
    while (
      this.entries.size > this.maxSessions ||
      this.permissionRequests > MAX_CACHED_PERMISSION_REQUESTS
    ) {
      const [oldest, entry] = this.entries.entries().next().value!;
      // Turn the newcomer away rather than evict an entry still in use.
      this.delete(
        oldest === sessionId || this.now() - entry.usedAt < IDLE_ENTRY_MS ? sessionId : oldest,
      );
      if (!this.entries.has(sessionId)) break;
    }
  }

  /** How many permission requests the cache holds, for tests. */
  get heldPermissionRequests(): number {
    return this.permissionRequests;
  }
}
