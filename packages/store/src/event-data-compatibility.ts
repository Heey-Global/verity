import { ProjectCompatibility } from './project-compatibility.js';
import type { AgentEvent, BoundedHistoryResult } from '@verity/events';
import type { EventHistoryStore, SequencedEvent } from './event-history.js';
import type { EventSnapshotStore } from './event-snapshots.js';
import type { AttachmentStore, AttachmentBlob } from './attachments.js';
import type { SessionEventStats } from './session-projection.js';

/** Legacy event data entry points remain overridable prototype methods. */
export abstract class EventDataCompatibility extends ProjectCompatibility {
  protected abstract readonly eventHistory: Pick<
    EventHistoryStore,
    | 'getSessionEventStats'
    | 'hasCompactionAfter'
    | 'latestEventSeq'
    | 'getEvents'
    | 'getBoundedHistory'
    | 'getEventsBeforeSeq'
    | 'latestPromptInitiator'
    | 'promptInitiatorAt'
    | 'getEventsAfter'
  >;
  protected abstract readonly eventSnapshots: Pick<
    EventSnapshotStore,
    'getLatestDevServersEvent' | 'getMcpAppEvent'
  >;
  protected abstract readonly attachments: Pick<
    AttachmentStore,
    'putTextBlob' | 'putAttachment' | 'getAttachment' | 'sessionHasAttachment'
  >;

  /** Constant-size log marker; a never-written session has no stats row. */
  async getSessionEventStats(sessionId: string): Promise<SessionEventStats | undefined> {
    return this.eventHistory.getSessionEventStats(sessionId);
  }

  async hasCompactionAfter(sessionId: string, afterSeq: number): Promise<boolean> {
    return this.eventHistory.hasCompactionAfter(sessionId, afterSeq);
  }

  async latestEventSeq(sessionId: string): Promise<number> {
    return this.eventHistory.latestEventSeq(sessionId);
  }

  /**
   * Store a UTF-8 text blob content-addressed by the SHA-256 of its bytes, reusing
   * the `attachments` table (a generic content-addressed blob store). Idempotent —
   * identical text dedupes to one row. Returns the hash — the `id` a `tool_result`'s
   * `outputRef` references and a consumer fetches by. Stored as `application/json`
   * because the externalized body is the JSON serialization of the tool output.
   */
  async putTextBlob(jsonText: string): Promise<string> {
    return this.attachments.putTextBlob(jsonText);
  }

  async putAttachment(
    mediaType: string,
    base64Data: string,
    mockupSessionId?: string,
  ): Promise<string> {
    return this.attachments.putAttachment(mediaType, base64Data, mockupSessionId);
  }

  /** Read a stored blob; an optional byte ceiling filters it before transfer. */
  async getAttachment(hash: string, maxBytes?: number): Promise<AttachmentBlob | undefined> {
    return this.attachments.getAttachment(hash, maxBytes);
  }

  /** Whether a prompt in this session references the content-addressed attachment. */
  async sessionHasAttachment(sessionId: string, hash: string): Promise<boolean> {
    return this.attachments.sessionHasAttachment(sessionId, hash);
  }

  /** Restore listener discovery's baseline without reading the session's transcript. */
  async getLatestDevServersEvent(
    sessionId: string,
  ): Promise<Extract<AgentEvent, { t: 'dev_servers_changed' }> | undefined> {
    return this.eventSnapshots.getLatestDevServersEvent(sessionId);
  }

  /** Fetch one app snapshot without hydrating the surrounding transcript. */
  async getMcpAppEvent(
    sessionId: string,
    appId: string,
  ): Promise<Extract<AgentEvent, { t: 'mcp_app' }> | undefined> {
    return this.eventSnapshots.getMcpAppEvent(sessionId, appId);
  }

  /** Read a session's full event log in append order. Validates each payload. */
  async getEvents(sessionId: string): Promise<AgentEvent[]> {
    return this.eventHistory.getEvents(sessionId);
  }

  /** Return a contiguous suffix of complete events within the negotiated wire
   * budget. An oversized boundary event remains the next event to request. */
  async getBoundedHistory(
    sessionId: string,
    beforeSeq?: number,
    snapshotSeq?: number,
    eventOffset?: number,
  ): Promise<BoundedHistoryResult> {
    return this.eventHistory.getBoundedHistory(sessionId, beforeSeq, snapshotSeq, eventOffset);
  }

  /**
   * Read a backward page of history: the newest `limit` events with `seq <
   * beforeSeq`, returned in ascending `seq` order (ready to prepend to the
   * transcript). Omit `beforeSeq` (or pass a value past the head) for the most
   * recent page. Lets a long session open with only its tail and fetch older
   * turns on scroll-up, instead of replaying the whole log. `hasMore` tells the
   * caller whether still-older events exist before the page.
   */
  async getEventsBeforeSeq(
    sessionId: string,
    limit: number,
    beforeSeq?: number,
  ): Promise<{ events: SequencedEvent[]; hasMore: boolean }> {
    return this.eventHistory.getEventsBeforeSeq(sessionId, limit, beforeSeq);
  }

  /** The user behind the session's most recent prompt that names one, or `undefined`
   *  when no prompt in the session has an initiator. */
  async latestPromptInitiator(sessionId: string): Promise<{ userId: string } | undefined> {
    return this.eventHistory.latestPromptInitiator(sessionId);
  }

  /** The user a specific prompt event was sent by, or `undefined` when that
   *  event is not a prompt or names no initiator. Recovery uses it to resume a
   *  turn under the identity it started with rather than the latest one. */
  async promptInitiatorAt(sessionId: string, seq: number): Promise<{ userId: string } | undefined> {
    return this.eventHistory.promptInitiatorAt(sessionId, seq);
  }

  /**
   * Read events with `seq > afterSeq` (the bigserial id) in order, each tagged
   * with its `seq`. `afterSeq = 0` returns the full log. The cursor lets a WS
   * client page a backlog and resume after a reconnect without re-sending it.
   */
  async getEventsAfter(
    sessionId: string,
    afterSeq: number,
    limit?: number,
  ): Promise<SequencedEvent[]> {
    return this.eventHistory.getEventsAfter(sessionId, afterSeq, limit);
  }
}
