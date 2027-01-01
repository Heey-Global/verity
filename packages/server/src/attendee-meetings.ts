import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { PreviewConnector, hashPreviewPin } from '@verity/preview-tunnel';
import type { EventStore, LiveMeetingSyncRecord } from '@verity/store';
import { z } from 'zod';
import {
  PreviewShareRemovalQueuedError,
  type PreviewEdgeControl,
  type PreviewEdgeBinding,
  type PreviewCreateDiagnostic,
} from './preview-share-manager.js';
import {
  ATTENDEE_WEBHOOK_PATH,
  AttendeeClient,
  type AttendeeUtterance,
  AttendeeRequestRejected,
  normalizeAttendeeTranscript,
  verifyAttendeeSignature,
} from './attendee-client.js';
import {
  attendeeBotSchema,
  joinProgress,
  providerCode,
  type OnlineJoinStatus,
} from './attendee-join-status.js';
import { ATTENDEE_AUDIO_PATH, AttendeeAudioReceiver } from './attendee-audio.js';
import { uplinkStartFailure, type MeetingStartDiagnostic } from './attendee-start-failure.js';
import { meetingCallKey, meetingPlatform, type MeetingPlatform } from './calendar-meeting-links.js';

/** Safe startup guidance that the API may expose without internal error details. */
export class OnlineMeetingStartError extends Error {}
export class UnassignedMeetingNotFoundError extends Error {
  constructor() {
    super('This meeting is no longer waiting to be assigned.');
  }
}

export interface AttendeeConfig {
  apiKey: string;
  webhookSecret: string;
}
/** The meeting as this owner keeps it. `sessionId` stays null while the meeting is
 * unassigned: Verity joined before anyone chose a project, so nothing is published to a
 * session, and assigning it later publishes the complete transcript at once. */
type OwnedMeeting = Omit<LiveMeetingSyncRecord, 'sessionId'> & { sessionId: string | null };
export interface UnassignedOnlineMeeting {
  id: string;
  title: string | null;
  startedAt: number;
  endedAt: number | null;
  state: LiveMeetingSyncRecord['state'];
  captureStatus: string;
  people: number;
}
interface OnlineMeeting {
  meeting: OwnedMeeting;
  botId?: string;
  binding?: Omit<PreviewEdgeBinding, 'expiresAt'> & { expiresAt: string };
  pin: string;
  audio?: {
    binding?: NonNullable<OnlineMeeting['binding']>;
    token: string;
    segments: AttendeeUtterance[];
    receivedAudio?: boolean;
    finalized?: boolean;
    target?: string;
    gap: boolean;
    disabled?: boolean;
  };
  credentials: AttendeeConfig;
  identities: Record<string, number>;
  phase: 'preparing' | 'running' | 'stopping' | 'ended' | 'interrupted';
  stopRequested: boolean;
  listenForVerity: boolean;
  pendingRequests?: Record<string, string>;
  processedRequests?: Record<string, boolean>;
  timeOriginMs?: number;
  speakerNameOverrides?: Record<string, string>;
  botCreateAttempted?: boolean;
  /** Set by discard: the provider is stopped and the state deleted once it has ended. */
  discarded?: boolean;
  /** The call the bot joined, so a second join of the same call can find it. */
  meetingUrl?: string;
  error?: string;
  /** Last provider bot state, kept only to log its transitions. */
  botState?: string;
  /** How far the bot got into the call; absent until the provider was first asked. */
  joinStatus?: OnlineJoinStatus;
  /** Provider failure code (for example `login_required`) when joining failed. */
  joinReason?: string | null;
  /** When the bot was first seen inside the call. */
  joinedAt?: number;
}

/** What the app shows while Verity is getting into an online meeting. */
export interface OnlineMeetingStatus {
  status: OnlineJoinStatus;
  reason: string | null;
  platform: MeetingPlatform | null;
}
/** Operational log for the meeting data path. Never receives tokens or meeting content. */
export interface AttendeeMeetingsLog {
  info(entry: Record<string, unknown>, message: string): void;
  warn(entry: Record<string, unknown>, message: string): void;
}
const SNAPSHOT_LOG_INTERVAL_MS = 60_000;
/** Collects the segments of several speakers before they are published together. */
const HEARD_PUBLISH_DELAY_MS = 1_000;
/** How long an ending meeting may hold the queue it shares with all other meetings. */
const DRAIN_IN_QUEUE_MS = 3_000;
function failureFields(error: unknown) {
  return {
    error: error instanceof Error ? error.name : 'unknown',
    ...(error instanceof AttendeeRequestRejected ? { status: error.status } : {}),
  };
}
function assigned(meeting: OwnedMeeting): LiveMeetingSyncRecord | undefined {
  return meeting.sessionId === null ? undefined : { ...meeting, sessionId: meeting.sessionId };
}
interface AudioConnection {
  receiver: AttendeeAudioReceiver;
  connector: PreviewConnector;
  botId: string | undefined;
  segments: AttendeeUtterance[];
  gap: boolean;
  disconnected?: boolean;
  drained?: Promise<void>;
}

const terminal = new Set(['ended', 'fatal_error']);
const webhookSchema = z.object({
  idempotency_key: z.string().uuid(),
  bot_id: z.string().min(1).max(256),
  bot_metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  trigger: z.enum(['transcript.update', 'bot.state_change', 'participant_events.join_leave']),
  data: z.unknown(),
});

/** The enum fields of a `bot.state_change` payload; anything else stays out of the log. */
function stateChangeFields(data: unknown) {
  const fields = z
    .object({
      new_state: z.unknown(),
      old_state: z.unknown(),
      event_type: z.unknown(),
      event_sub_type: z.unknown(),
    })
    .partial()
    .safeParse(data);
  if (!fields.success) return {};
  return {
    newState: providerCode(fields.data.new_state),
    oldState: providerCode(fields.data.old_state),
    eventType: providerCode(fields.data.event_type),
    eventSubType: providerCode(fields.data.event_sub_type),
  };
}

function onlineStatus(state: OnlineMeeting): OnlineMeetingStatus {
  return {
    status: state.joinStatus ?? (state.phase === 'ended' ? 'ended' : 'joining'),
    reason: state.joinReason ?? null,
    platform: meetingPlatform(state.meetingUrl),
  };
}

/** The app only issues commands; this owner survives app closure and Core restart. */
export class AttendeeMeetings {
  private receiver: Server | undefined;
  private targetOrigin = '';
  private timer: NodeJS.Timeout | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private participantTail: Promise<unknown> = Promise.resolve();
  private closed = false;
  private sharingGeneration = 0;
  private unsubscribeSharing: (() => void) | undefined;
  private polling: Promise<void> | undefined;
  private readonly researchJobs = new Map<string, Promise<void>>();
  private readonly audioConnections = new Map<string, AudioConnection>();
  private readonly connectors = new Map<string, PreviewConnector>();
  private readonly heardTimers = new Map<string, NodeJS.Timeout>();
  private readonly snapshotLogs = new Map<string, { utterances: number; at: number }>();
  /** Last logged reconciliation failure per meeting, so a stuck meeting warns once per kind. */
  private readonly failureLogs = new Map<string, string>();
  constructor(
    private readonly options: {
      store: EventStore;
      edge?: PreviewEdgeControl;
      ingest: (meeting: LiveMeetingSyncRecord) => Promise<void>;
      spoken?: (
        meeting: LiveMeetingSyncRecord,
        utterance: string,
        requestId: string,
      ) => Promise<void>;
      checkAudioTranscription?: () => Promise<string | void>;
      transcribeAudio?: (
        wav: Buffer,
        signal: AbortSignal,
        expectedTarget?: string,
      ) => Promise<string>;
      client?: (key: string) => AttendeeClient;
      log?: AttendeeMeetingsLog;
    },
  ) {
    this.unsubscribeSharing = options.edge?.onSharingDisabled?.(() => {
      this.sharingGeneration += 1;
      for (const connection of this.audioConnections.values()) {
        connection.gap = true;
        connection.disconnected = true;
        connection.connector.close();
        void connection.receiver.close().catch(() => undefined);
      }
      for (const connector of this.connectors.values()) connector.close();
      this.connectors.clear();
      // Provider recovery must not reopen a webhook after local authority loss.
      void this.serial(async () => {
        for (const row of await this.records()) {
          const state = row.state;
          if (state.audio && !state.audio.disabled) {
            try {
              await this.audioSnapshot(state, true);
              state.audio.gap = true;
              state.audio.disabled = true;
              state.audio.token = '';
              await this.save(state);
              await this.releaseAudio(state);
              await this.save(state);
            } catch {
              // Keep the durable binding and any uncommitted segments for reconciliation.
            }
          }
          if (!state.binding) {
            if (state.audio) await this.save(state);
            continue;
          }
          const shareId = state.binding.shareId;
          try {
            await this.revokeShare(shareId);
          } catch {
            // Retain the handle when durable revocation cannot be confirmed.
            continue;
          }
          delete state.binding;
          await this.save(state);
        }
      }).catch(() => undefined);
    });
  }

  private async revokeShare(shareId: string): Promise<void> {
    if (!this.options.edge) throw new Error('Uplink cleanup is unavailable');
    try {
      await this.options.edge.remove(shareId);
    } catch (error) {
      // Provider completion can proceed once revocation survives a restart.
      if (!(error instanceof PreviewShareRemovalQueuedError)) throw error;
    }
  }

  private client(key: string) {
    return this.options.client?.(key) ?? new AttendeeClient(key);
  }
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const result = this.tail.then(run);
    this.tail = result.catch(() => undefined);
    return result;
  }
  private async records() {
    return (await this.options.store.listAttendeeState<OnlineMeeting>()).filter((row) =>
      row.id.startsWith('meeting:'),
    );
  }
  private async save(state: OnlineMeeting) {
    await this.options.store.putAttendeeState(`meeting:${state.meeting.id}`, state);
  }
  private async publish(state: OnlineMeeting) {
    state.meeting.revision += 1;
    await this.save(state);
    const meeting = assigned(state.meeting);
    if (meeting) await this.options.ingest(meeting);
  }
  async config() {
    const config = await this.options.store.getAttendeeState<AttendeeConfig>('config');
    return { configured: Boolean(config?.apiKey && config.webhookSecret) };
  }
  async configure(config: AttendeeConfig | null) {
    if (config) await this.options.store.putAttendeeState('config', config);
    else await this.options.store.deleteAttendeeState('config');
    return this.config();
  }
  async test() {
    const config = await this.options.store.getAttendeeState<AttendeeConfig>('config');
    if (!config) throw new Error('Configure Attendee first.');
    await this.client(config.apiKey).request('bots');
    return { connected: true };
  }

  async open(): Promise<void> {
    this.receiver = createServer((request, response) => {
      // Outcome only: the payload carries transcript text and the URL carries the share PIN.
      const answer = (status: number, outcome: string, entry: Record<string, unknown> = {}) => {
        response.writeHead(status).end();
        // Info, not warn: the public share lets anyone probe this receiver.
        this.options.log?.info({ status, outcome, ...entry }, 'Attendee webhook answered');
      };
      void (async () => {
        if (request.method !== 'POST' || request.url !== ATTENDEE_WEBHOOK_PATH) {
          answer(404, 'unknown_path');
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of request as AsyncIterable<unknown>) {
          if (!Buffer.isBuffer(chunk)) throw new Error('Invalid request body');
          bytes += chunk.length;
          if (bytes > 1_000_000) {
            answer(413, 'too_large');
            return;
          }
          chunks.push(Buffer.from(chunk));
        }
        const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const event = webhookSchema.parse(payload);
        const state = (await this.records()).find(
          (row) =>
            row.state.botId === event.bot_id ||
            (!row.state.botId && event.bot_metadata?.verityMeetingId === row.state.meeting.id),
        )?.state;
        const signature = request.headers['x-webhook-signature'];
        const rejected = !state
          ? 'unknown_meeting'
          : state.phase === 'ended'
            ? 'meeting_ended'
            : typeof signature !== 'string'
              ? 'signature_missing'
              : !verifyAttendeeSignature(payload, signature, state.credentials.webhookSecret)
                ? 'signature_invalid'
                : undefined;
        const entry = { trigger: event.trigger, ...(state ? { meetingId: state.meeting.id } : {}) };
        if (rejected) {
          answer(401, rejected, entry);
          return;
        }
        // Delivery acknowledgment is independent of provider/model calls. The durable
        // marker is a wake-up hint; full snapshots supply idempotent transcript recovery.
        if (event.trigger === 'participant_events.join_leave' && state) {
          const participant = z
            .object({
              participant_uuid: z.string().min(1).max(256),
              participant_name: z.string().min(1).max(256),
            })
            .safeParse(event.data);
          if (participant.success) {
            const { participant_uuid: uuid, participant_name: name } = participant.data;
            await this.serializeParticipants(async () => {
              const id = state.meeting.id;
              const current = await this.options.store.getAttendeeState<OnlineMeeting>(
                `meeting:${id}`,
              );
              if (
                !current?.audio ||
                current.audio.disabled ||
                current.discarded ||
                current.meeting.state === 'ended' ||
                (current.botId && current.botId !== event.bot_id)
              )
                return;
              await this.options.store.putAttendeeState(
                this.participantKey(id, event.bot_id, `participant:${uuid}`),
                { name },
              );
              if (!current.botId && current.botCreateAttempted)
                await this.options.store.putAttendeeState(`event:${event.bot_id}`, event);
            });
          }
        } else await this.options.store.putAttendeeState(`event:${event.bot_id}`, event);
        // Only a signed delivery describes the bot; probes never reach the log with content.
        answer(202, 'accepted', {
          ...entry,
          botId: event.bot_id,
          ...(event.trigger === 'bot.state_change' ? stateChangeFields(event.data) : {}),
        });
      })().catch((error: unknown) => {
        if (!response.headersSent) answer(400, 'invalid', failureFields(error));
      });
    });
    this.receiver.requestTimeout = 10_000;
    await new Promise<void>((resolve, reject) => {
      this.receiver!.once('error', reject);
      this.receiver!.listen(0, '127.0.0.1', resolve);
    });
    const address = this.receiver.address();
    if (!address || typeof address === 'string')
      throw new Error('Could not start meeting receiver');
    this.targetOrigin = `http://127.0.0.1:${address.port}`;
    this.timer = setInterval(() => {
      this.poll();
    }, 10_000);
    this.timer.unref();
    this.poll();
  }
  async close() {
    this.closed = true;
    this.unsubscribeSharing?.();
    clearInterval(this.timer);
    for (const timer of this.heardTimers.values()) clearTimeout(timer);
    this.heardTimers.clear();
    await this.polling;
    await this.tail;
    await Promise.all(this.researchJobs.values());
    for (const connector of this.connectors.values()) connector.close();
    this.connectors.clear();
    for (const [id, connection] of this.audioConnections) {
      await connection.receiver.close();
      try {
        const state = await this.options.store.getAttendeeState<OnlineMeeting>(`meeting:${id}`);
        if (state && !state.discarded) await this.persistAudio(state);
      } catch (error) {
        this.options.log?.warn(
          { meetingId: id, ...failureFields(error) },
          'Could not save final audio on shutdown',
        );
      } finally {
        await this.closeAudio(id);
      }
    }
    const receiver = this.receiver;
    if (receiver) {
      receiver.closeAllConnections();
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
    // Persisted bots continue; shutdown must not masquerade as an explicit End.
  }
  private async connect(state: OnlineMeeting) {
    if (!state.binding || this.connectors.has(state.meeting.id)) return;
    if (this.options.edge?.isAvailable?.() === false)
      throw new Error('Online sharing authority lost before connection');
    const generation = this.sharingGeneration;
    const connector = new PreviewConnector({
      shareId: state.binding.shareId,
      edgeUrl: state.binding.edgeUrl,
      connectorToken: state.binding.connectorToken,
      targetOrigin: this.targetOrigin,
      maxBodyBytes: 1_000_000,
      requestTimeoutMs: 8_000,
      onDiagnostic: (diagnostic) => {
        try {
          const entry = {
            meetingId: state.meeting.id,
            shareId: state.binding?.shareId,
            ...diagnostic,
          };
          if (diagnostic.event === 'connect.failed' || diagnostic.event === 'heartbeat.timeout')
            this.options.log?.warn(entry, 'Online meeting connector transport');
          else this.options.log?.info(entry, 'Online meeting connector transport');
        } catch {
          /* Diagnostics must not affect the connection. */
        }
      },
    });
    await connector.connect();
    if (generation !== this.sharingGeneration || this.options.edge?.isAvailable?.() === false) {
      connector.close();
      throw new Error('Online sharing authority lost during connection');
    }
    this.connectors.set(state.meeting.id, connector);
    void connector
      .waitForDisconnect()
      .then(() => {
        if (this.connectors.get(state.meeting.id) === connector)
          this.connectors.delete(state.meeting.id);
      })
      .catch(() => undefined);
  }

  private async connectAudio(state: OnlineMeeting): Promise<void> {
    const audio = state.audio;
    const binding = audio?.binding;
    const transcribe = this.options.transcribeAudio;
    const id = state.meeting.id;
    const existing = this.audioConnections.get(id);
    if (existing && !existing.disconnected) {
      if (state.botId) existing.botId = state.botId;
      return;
    }
    if (!audio || !binding || audio.disabled || !transcribe) return;
    if (Date.parse(binding.expiresAt) <= Date.now() || this.options.edge?.isAvailable?.() === false)
      throw new Error('Audio share unavailable');
    const generation = this.sharingGeneration;
    if (existing) {
      if (state.botId) existing.botId = state.botId;
      await existing.connector.connect();
      if (generation !== this.sharingGeneration || this.options.edge?.isAvailable?.() === false) {
        existing.connector.close();
        throw new Error('Online sharing authority lost during audio connection');
      }
      this.watchAudioConnector(id, existing);
      return;
    }
    let connection: AudioConnection | undefined;
    const speakerWork = new Map<string | undefined, Promise<void>>();
    const receiver = new AttendeeAudioReceiver({
      token: audio.token,
      botId: () => connection?.botId,
      onGap: () => {
        if (connection) connection.gap = true;
      },
      transcribe: async ({ wav, timestampMs, participantId, signal }) => {
        const previous = speakerWork.get(participantId);
        let finish = () => {};
        const finished = new Promise<void>((resolve) => {
          finish = resolve;
        });
        const ordered = Promise.resolve(previous).then(() => finished);
        speakerWork.set(participantId, ordered);
        try {
          const transcript = (await transcribe(wav, signal, audio.target)).trim();
          await previous;
          if (!transcript || !connection || signal.aborted) return;
          if (connection.segments.length >= 256) {
            connection.gap = true;
            return;
          }
          connection.segments.push({
            speaker_uuid: participantId ? `participant:${participantId}` : 'mixed',
            timestamp_ms: timestampMs,
            duration_ms: (wav.length - 44) / 32,
            transcription: { transcript },
          });
          this.publishHeardSoon(id);
        } finally {
          finish();
          await previous;
          if (speakerWork.get(participantId) === ordered) speakerWork.delete(participantId);
        }
      },
    });
    try {
      const port = await receiver.listen();
      const connector = new PreviewConnector({
        shareId: binding.shareId,
        edgeUrl: binding.edgeUrl,
        connectorToken: binding.connectorToken,
        targetOrigin: `http://127.0.0.1:${port}`,
      });
      connection = {
        receiver,
        connector,
        botId: state.botId,
        segments: [],
        gap: Boolean(state.botId),
      };
      await connector.connect();
      if (generation !== this.sharingGeneration || this.options.edge?.isAvailable?.() === false)
        throw new Error('Online sharing authority lost during audio connection');
      this.audioConnections.set(id, connection);
      this.watchAudioConnector(id, connection);
    } catch (error) {
      connection?.connector.close();
      await receiver.close();
      throw error;
    }
  }

  private publishHeardSoon(id: string) {
    if (this.closed || this.heardTimers.has(id)) return;
    const timer = setTimeout(() => {
      this.heardTimers.delete(id);
      void this.serial(() => this.publishHeard(id)).catch((error: unknown) => {
        // The segments stay queued; the next reconciliation publishes them.
        this.options.log?.warn(
          { meetingId: id, ...failureFields(error) },
          'Publishing heard speech failed',
        );
      });
    }, HEARD_PUBLISH_DELAY_MS);
    timer.unref();
    this.heardTimers.set(id, timer);
  }

  /** Publishes new speech without asking the provider, so text and live checks neither wait
   * for the next reconciliation nor stop while the provider's status API is unavailable. */
  private async publishHeard(id: string) {
    if (this.closed) return;
    const state = await this.options.store.getAttendeeState<OnlineMeeting>(`meeting:${id}`);
    if (!state?.audio || state.phase !== 'running' || state.stopRequested) return;
    if (state.discarded || state.audio.disabled || state.audio.finalized) return;
    const { sessionId } = state.meeting;
    if (sessionId !== null && !(await this.options.store.getSession(sessionId))) return;
    const snapshot = await this.audioSnapshot(state, false);
    const previous = JSON.stringify(state.meeting);
    this.applyTranscript(state, snapshot);
    if (previous !== JSON.stringify(state.meeting)) await this.publish(state);
    if (this.collectSpoken(state, snapshot, false)) {
      await this.save(state);
      this.schedulePendingRequests(state);
    }
  }

  private watchAudioConnector(id: string, connection: AudioConnection) {
    connection.disconnected = false;
    void connection.connector
      .waitForDisconnect()
      .then(() => {
        if (this.audioConnections.get(id) !== connection) return;
        connection.gap = true;
        connection.disconnected = true;
      })
      .catch(() => undefined);
  }

  private participantKey(meetingId: string, botId: string, speaker: string) {
    return `participant:${meetingId}:${createHash('sha256')
      .update(JSON.stringify([botId, speaker]))
      .digest('hex')}`;
  }

  private serializeParticipants(run: () => Promise<void>) {
    const work = this.participantTail.then(run);
    this.participantTail = work.catch(() => undefined);
    return work;
  }

  private clearParticipants(meetingId: string) {
    return this.serializeParticipants(async () => {
      const prefix = `participant:${meetingId}:`;
      for (const { id } of await this.options.store.listAttendeeState()) {
        if (id.startsWith(prefix)) await this.options.store.deleteAttendeeState(id);
      }
    });
  }

  private async closeAudio(id: string) {
    const connection = this.audioConnections.get(id);
    if (!connection) return;
    this.audioConnections.delete(id);
    connection.connector.close();
    await connection.receiver.close();
  }

  private async releaseAudio(state: OnlineMeeting) {
    const audio = state.audio;
    if (!audio) return;
    audio.disabled = true;
    audio.token = '';
    await this.closeAudio(state.meeting.id);
    if (audio.binding) {
      await this.revokeShare(audio.binding.shareId);
      delete audio.binding;
    }
  }

  private async persistAudio(state: OnlineMeeting, gap = false) {
    const audio = state.audio;
    const connection = this.audioConnections.get(state.meeting.id);
    if (!audio || !connection) return;
    const received = connection.segments.slice();
    const previousGap = audio.gap;
    const previousLength = audio.segments.length;
    const firstAudio = connection.receiver.hasAudio && !audio.receivedAudio;
    audio.gap ||= gap || connection.gap;
    if (!received.length && previousGap === audio.gap && !firstAudio) return;
    if (firstAudio) audio.receivedAudio = true;
    audio.segments.push(...received);
    try {
      await this.save(state);
    } catch (error) {
      audio.segments.length = previousLength;
      audio.gap = previousGap;
      if (firstAudio) delete audio.receivedAudio;
      throw error;
    }
    connection.segments.splice(0, received.length);
  }

  /** Waits briefly for the last transcriptions; a slow service must not hold up other meetings. */
  private async audioDrained(id: string): Promise<boolean> {
    const connection = this.audioConnections.get(id);
    if (!connection) return true;
    const drained = (connection.drained ??= connection.receiver.finish());
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), DRAIN_IN_QUEUE_MS);
    });
    const done = await Promise.race([drained.then(() => true), late]);
    clearTimeout(timer);
    if (!done) void drained.then(() => this.poll()).catch(() => undefined);
    return done;
  }

  private async audioSnapshot(state: OnlineMeeting, final: boolean, joined = false) {
    const audio = state.audio;
    if (!audio) return [];
    const connection = this.audioConnections.get(state.meeting.id);
    if (connection) {
      connection.botId = state.botId;
      connection.receiver.flushBoundAudio();
      if (final) await connection.receiver.finish();
      const missingAudio = !connection.receiver.connected && connection.receiver.streamClosed;
      await this.persistAudio(
        state,
        connection.gap ||
          (joined && missingAudio) ||
          (final &&
            !connection.receiver.hasAudio &&
            !audio.receivedAudio &&
            state.joinedAt !== undefined),
      );
    } else if (
      final &&
      !audio.finalized &&
      state.joinedAt !== undefined &&
      (!audio.receivedAudio || state.stopRequested)
    ) {
      audio.gap = true;
    }
    const names = new Map<string, string>();
    if (state.botId) {
      for (const speaker of new Set(audio.segments.map((segment) => segment.speaker_uuid))) {
        const participant = await this.options.store.getAttendeeState<{ name: string }>(
          this.participantKey(state.meeting.id, state.botId, speaker),
        );
        const name =
          participant?.name ??
          audio.segments.find((segment) => segment.speaker_uuid === speaker)?.speaker_name;
        if (name) names.set(speaker, name);
      }
    }
    return audio.segments.map((segment) => ({
      ...segment,
      speaker_name: names.get(segment.speaker_uuid),
    }));
  }

  /** Starts a bot for `sessionId`, or unassigned when `sessionId` is null. */
  async start(
    sessionId: string | null,
    meetingUrl: string,
    listenForVerity: boolean,
    title?: string,
    diagnostics?: { requestId: string; emit: (entry: MeetingStartDiagnostic) => void },
  ) {
    return this.serial(async () => {
      if (!this.options.edge || !this.targetOrigin)
        throw new OnlineMeetingStartError(
          'Online meetings require an available Uplink webhook connection. Check Uplink / Online Sharing and retry.',
        );
      if (sessionId !== null && !(await this.options.store.getSession(sessionId)))
        throw new Error('Session not found.');
      const credentials = await this.options.store.getAttendeeState<AttendeeConfig>('config');
      if (!credentials) throw new Error('Configure Attendee in Connected services first.');
      if (sessionId !== null && (await this.activeIn(sessionId)))
        throw new Error('An online meeting is already active in this session.');
      let audioTarget: string | void = undefined;
      if (this.options.transcribeAudio) {
        try {
          audioTarget = await this.options.checkAudioTranscription?.();
        } catch {
          throw new OnlineMeetingStartError(
            'Configure and unlock your external transcription service in Transcription settings before starting an online meeting.',
          );
        }
      }
      const id = randomUUID();
      const state: OnlineMeeting = {
        meeting: {
          id,
          sessionId,
          engine: 'attendee',
          title: title?.trim() || null,
          startedAt: Date.now(),
          endedAt: null,
          state: 'active',
          transcript: '',
          captureStatus: 'preparing',
          ownerTokenHash: createHash('sha256').update(randomUUID()).digest('hex'),
          revision: 0,
        },
        pin: String(randomInt(100_000, 1_000_000)),
        meetingUrl,
        credentials,
        identities: {},
        ...(this.options.transcribeAudio
          ? {
              audio: {
                token: randomBytes(32).toString('hex'),
                segments: [],
                gap: false,
                ...(audioTarget ? { target: audioTarget } : {}),
              },
            }
          : {}),
        phase: 'preparing',
        stopRequested: false,
        listenForVerity,
        pendingRequests: {},
        processedRequests: {},
      };
      await this.publish(state);
      const sharingGeneration = this.sharingGeneration;
      let phase: MeetingStartDiagnostic['phase'] = 'ensure_sharing';
      let code = 'pending';
      let shareCreateSent = false;
      const emit = (event: MeetingStartDiagnostic['event']) => {
        try {
          const entry = {
            ...(diagnostics?.requestId === undefined ? {} : { requestId: diagnostics.requestId }),
            meetingId: id,
            phase,
            code,
            shareCreateSent,
            bindingPresent: Boolean(state.binding),
            botCreateAttempted: Boolean(state.botCreateAttempted),
            event,
          } satisfies MeetingStartDiagnostic;
          if (diagnostics) diagnostics.emit(entry);
          // Calendar starts have no request diagnostic callback.
          else if (event === 'failed') this.options.log?.warn(entry, 'Online meeting start failed');
          else this.options.log?.info(entry, 'Online meeting start progress');
        } catch {
          /* Diagnostics must not affect meeting state. */
        }
      };
      const progress = (entry: PreviewCreateDiagnostic) => {
        phase = entry.phase;
        code = entry.code;
        shareCreateSent = entry.shareCreateSent;
        emit('progress');
      };
      try {
        emit('progress');
        const binding = await this.options.edge.create(
          {
            durationSeconds: 30 * 24 * 60 * 60,
            pinHash: hashPreviewPin(state.pin),
            webhook: { path: ATTENDEE_WEBHOOK_PATH },
          },
          progress,
        );
        state.binding = { ...binding, expiresAt: binding.expiresAt.toISOString() };
        await this.save(state);
        phase = 'connector_connect';
        code = 'pending';
        emit('progress');
        await this.connect(state);
        let audioUrl: URL | undefined;
        if (state.audio) {
          const audioPin = String(randomInt(100_000, 1_000_000));
          const audioBinding = await this.options.edge.create({
            durationSeconds: 8 * 60 * 60,
            pinHash: hashPreviewPin(audioPin),
          });
          state.audio.binding = {
            ...audioBinding,
            expiresAt: audioBinding.expiresAt.toISOString(),
          };
          await this.save(state);
          await this.connectAudio(state);
          audioUrl = new URL(ATTENDEE_AUDIO_PATH, audioBinding.publicOrigin);
          if (audioUrl.protocol !== 'https:') throw new Error('Invalid public audio origin');
          audioUrl.protocol = 'wss:';
          audioUrl.searchParams.set('pin', audioPin);
          audioUrl.searchParams.set('token', state.audio.token);
        }
        phase = 'connector_ready';
        code = 'ready';
        emit('progress');
        const webhookUrl = new URL(ATTENDEE_WEBHOOK_PATH, binding.publicOrigin);
        webhookUrl.searchParams.set('pin', state.pin);
        phase = 'provider_setup';
        code = 'pending';
        state.botCreateAttempted = true;
        await this.save(state);
        if (
          sharingGeneration !== this.sharingGeneration ||
          this.options.edge.isAvailable?.() === false
        ) {
          state.botCreateAttempted = false;
          throw new Error('Online sharing authority lost before bot creation');
        }
        const bot = z.object({ id: z.string() }).parse(
          await this.client(credentials.apiKey).request('bots', 'POST', {
            meeting_url: meetingUrl,
            bot_name: 'Verity — Meeting notes',
            deduplication_key: id,
            metadata: { verityMeetingId: id },
            ...(audioUrl
              ? {
                  transcription_settings: { enabled: false },
                  recording_settings: { format: 'none' },
                  websocket_settings: {
                    per_participant_audio: { url: audioUrl.toString(), sample_rate: 16000 },
                  },
                }
              : {}),
            webhooks: [
              {
                url: webhookUrl.toString(),
                triggers: audioUrl
                  ? ['bot.state_change', 'participant_events.join_leave']
                  : ['bot.state_change', 'transcript.update'],
              },
            ],
          }),
        );
        state.botId = bot.id;
        const audioConnection = this.audioConnections.get(id);
        if (audioConnection) {
          audioConnection.botId = bot.id;
          audioConnection.receiver.flushBoundAudio();
        }
        state.phase = 'running';
        await this.publish(state);
        return { meetingId: id };
      } catch (error) {
        const failedPhase = phase;
        const failedCode = code;
        if (code === 'pending' || code === 'ready') code = 'failed';
        emit('failed');
        if (error instanceof AttendeeRequestRejected) state.botCreateAttempted = false;
        if (state.audio && !state.botCreateAttempted) {
          await this.releaseAudio(state).catch(() => undefined);
        }
        if (!state.botCreateAttempted) {
          if (state.binding) {
            try {
              await this.revokeShare(state.binding.shareId);
              delete state.binding;
            } catch {
              // Keep preparation cleanup retryable when the durable queue fails.
            }
          }
          this.connectors.get(id)?.close();
          this.connectors.delete(id);
          state.phase = state.binding || state.audio?.binding ? 'stopping' : 'ended';
          state.meeting.state = 'ended';
          state.meeting.endedAt = Date.now();
          state.credentials = { apiKey: '', webhookSecret: '' };
          state.pin = '';
          await this.publish(state);
          throw new OnlineMeetingStartError(
            error instanceof AttendeeRequestRejected
              ? `Attendee rejected the meeting request (${error.status}). Check Connected services and the meeting link, then retry.`
              : uplinkStartFailure(failedPhase, failedCode),
            { cause: error },
          );
        }
        state.phase = 'interrupted';
        state.meeting.state = 'interrupted';
        state.error =
          'Online meeting start did not complete. Provider state will be reconciled; do not start another bot.';
        await this.publish(state);
        // Keep the saved binding: a timed-out bot creation may still deliver its ID.
        throw new OnlineMeetingStartError(state.error, { cause: error });
      }
    });
  }

  async edit(
    sessionId: string,
    id: string,
    edits: Pick<
      LiveMeetingSyncRecord,
      'title' | 'speakerNames' | 'speakerCorrections' | 'speakerMerges'
    >,
  ) {
    return this.serial(async () => {
      const state = await this.options.store.getAttendeeState<OnlineMeeting>(`meeting:${id}`);
      if (!state || state.meeting.sessionId !== sessionId)
        throw new Error('Online meeting not found.');
      if (edits.speakerNames) {
        state.speakerNameOverrides ??= {};
        for (const speaker of Object.keys(state.speakerNameOverrides)) {
          if (!(speaker in edits.speakerNames)) delete state.speakerNameOverrides[speaker];
        }
        for (const [speaker, name] of Object.entries(edits.speakerNames)) {
          if (name !== state.meeting.speakerNames?.[speaker]) {
            state.speakerNameOverrides[speaker] = name;
          }
        }
      }
      Object.assign(state.meeting, edits);
      await this.publish(state);
      return { accepted: true };
    });
  }
  async stop(sessionId: string, id: string) {
    return this.serial(async () => {
      const state = await this.options.store.getAttendeeState<OnlineMeeting>(`meeting:${id}`);
      if (!state || state.meeting.sessionId !== sessionId)
        throw new Error('Online meeting not found.');
      // Repeated End taps must not ask the provider again; reconciliation keeps retrying.
      if (state.phase === 'ended' || state.stopRequested) return { accepted: true };
      state.stopRequested = true;
      state.phase = 'stopping';
      await this.publish(state);
      await this.reconcileOne(state);
      return { accepted: true };
    });
  }

  /** Join progress of an online meeting in `sessionId`; undefined when it is not one. */
  async status(sessionId: string, id: string): Promise<OnlineMeetingStatus | undefined> {
    const state = await this.options.store.getAttendeeState<OnlineMeeting>(`meeting:${id}`);
    if (!state || state.meeting.sessionId !== sessionId) return undefined;
    return onlineStatus(state);
  }

  /** Join status of every running online meeting, for the floating meeting card. */
  async joinStatuses(): Promise<Map<string, OnlineJoinStatus>> {
    return new Map(
      (await this.records())
        .filter((row) => row.state.phase !== 'ended')
        .map((row) => [row.state.meeting.id, onlineStatus(row.state).status]),
    );
  }

  /** Unassigned meetings, newest first. Discarded ones are on their way out. */
  async unassigned(): Promise<UnassignedOnlineMeeting[]> {
    return (await this.records())
      .map((row) => row.state)
      .filter((state) => state.meeting.sessionId === null && !state.discarded)
      .map((state) => ({
        id: state.meeting.id,
        title: state.meeting.title ?? null,
        startedAt: state.meeting.startedAt,
        endedAt: state.meeting.endedAt,
        state: state.meeting.state,
        captureStatus: state.meeting.captureStatus,
        people: new Set(Object.values(state.identities)).size,
      }))
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  /** Attaches an unassigned meeting to a session and publishes everything said so far. */
  async assign(id: string, sessionId: string): Promise<{ meetingId: string }> {
    return this.serial(async () => {
      const state = await this.options.store.getAttendeeState<OnlineMeeting>(`meeting:${id}`);
      if (!state || state.meeting.sessionId !== null || state.discarded)
        throw new UnassignedMeetingNotFoundError();
      if (!(await this.options.store.getSession(sessionId))) throw new Error('Session not found.');
      if (state.phase !== 'ended' && (await this.activeIn(sessionId)))
        throw new Error('An online meeting is already active in this session.');
      state.meeting.sessionId = sessionId;
      await this.publish(state);
      this.schedulePendingRequests(state);
      return { meetingId: id };
    });
  }

  /** Stops the bot of an unassigned meeting and forgets what it heard. False when the
   * meeting is unknown or was assigned meanwhile: published meetings stay. */
  async discard(id: string): Promise<boolean> {
    return this.discardOwned(id, null);
  }

  /** Forgets the provider state of a finished meeting discarded from `sessionId`; the
   * published meeting itself is deleted by the caller. False when it is not ours. */
  async discardFinished(sessionId: string, id: string): Promise<boolean> {
    return this.discardOwned(id, sessionId);
  }

  private async discardOwned(id: string, sessionId: string | null): Promise<boolean> {
    return this.serial(async () => {
      const state = await this.options.store.getAttendeeState<OnlineMeeting>(`meeting:${id}`);
      if (!state || state.meeting.sessionId !== sessionId) return false;
      state.discarded = true;
      this.forget(state);
      await this.save(state);
      // A provider failure leaves the flag for the reconcile loop to finish.
      await this.finishDiscard(state).catch(() => undefined);
      return true;
    });
  }

  /** The meeting whose bot is in that call now, assigned or not. */
  async runningFor(meetingUrl: string): Promise<string | undefined> {
    const call = meetingCallKey(meetingUrl);
    return (await this.records()).find(
      (row) =>
        row.state.meetingUrl !== undefined &&
        meetingCallKey(row.state.meetingUrl) === call &&
        row.state.phase !== 'ended' &&
        !row.state.stopRequested &&
        !row.state.discarded,
    )?.state.meeting.id;
  }

  private async activeIn(sessionId: string): Promise<boolean> {
    return (await this.records()).some(
      (row) =>
        row.state.meeting.sessionId === sessionId &&
        row.state.phase !== 'ended' &&
        !row.state.discarded,
    );
  }

  /** Drops transcript and pending work so a discarded meeting keeps nothing it heard. */
  private forget(state: OnlineMeeting) {
    this.snapshotLogs.delete(state.meeting.id);
    this.failureLogs.delete(state.meeting.id);
    state.stopRequested = true;
    state.pendingRequests = {};
    state.meeting.transcript = '';
    if (state.audio) state.audio.segments = [];
    state.meeting.timedWords = [];
    state.meeting.speakerTurns = [];
  }

  /** Ends the provider side of a discarded meeting; deletes the state once it has ended.
   * A failure leaves the state for the reconcile loop to finish. */
  private async finishDiscard(state: OnlineMeeting) {
    if (state.audio && !state.audio.disabled) {
      // A failed revoke may be retried after the bot has received the leave request.
      await this.releaseAudio(state).catch((error: unknown) => {
        this.options.log?.warn(failureFields(error), 'Audio share revocation will be retried');
      });
      await this.save(state);
    }
    if (state.phase !== 'ended') await this.reconcileOne(state, true);
    if (state.phase !== 'ended') return;
    if (state.audio) await this.clearParticipants(state.meeting.id);
    await this.options.store.deleteAttendeeState(`meeting:${state.meeting.id}`);
    if (state.botId) await this.options.store.deleteAttendeeState(`event:${state.botId}`);
  }

  private poll() {
    if (this.closed || this.polling) return;
    this.polling = this.reconcile()
      .catch((error: unknown) => {
        this.options.log?.warn(failureFields(error), 'Online meeting reconciliation failed');
      })
      .finally(() => {
        this.polling = undefined;
      });
  }
  private async reconcile() {
    if (this.closed) return;
    for (const { id } of await this.records()) {
      await this.serial(async () => {
        if (this.closed) return;
        const state = await this.options.store.getAttendeeState<OnlineMeeting>(id);
        if (!state) return;
        try {
          const sessionId = state.meeting.sessionId;
          const deleted =
            state.discarded === true ||
            (sessionId !== null && !(await this.options.store.getSession(sessionId)));
          if (deleted) {
            this.forget(state);
            await this.save(state);
            await this.finishDiscard(state);
          } else {
            if (state.phase !== 'ended') await this.reconcileOne(state);
            this.failureLogs.delete(state.meeting.id);
            this.schedulePendingRequests(state);
          }
        } catch (error) {
          const failure = failureFields(error);
          const kind = JSON.stringify(failure);
          if (this.failureLogs.get(state.meeting.id) !== kind) {
            this.failureLogs.set(state.meeting.id, kind);
            this.options.log?.warn(
              { meetingId: state.meeting.id, phase: state.phase, ...failure },
              'Online meeting reconciliation failed',
            );
          }
          state.error = 'Meeting connection interrupted; retrying recovery.';
          await this.save(state);
        }
      });
    }
  }
  private schedulePendingRequests(state: OnlineMeeting) {
    // Requests wait until the meeting has a session to answer in.
    if (
      this.closed ||
      !this.options.spoken ||
      state.meeting.sessionId === null ||
      this.researchJobs.has(state.meeting.id)
    )
      return;
    const job = this.processPendingRequests(state)
      .catch(() => undefined)
      .finally(() => this.researchJobs.delete(state.meeting.id));
    this.researchJobs.set(state.meeting.id, job);
  }
  private async processPendingRequests(state: OnlineMeeting) {
    const meeting = assigned(state.meeting);
    if (!this.options.spoken || !meeting) return;
    for (const [identity, text] of Object.entries(state.pendingRequests ?? {})) {
      if (this.closed) return;
      await this.options.spoken(meeting, text, `meeting-${state.meeting.id}-${identity}`);
      // Classification must not hold the lifecycle queue or overwrite a newer stop/snapshot.
      await this.serial(async () => {
        const latest = await this.options.store.getAttendeeState<OnlineMeeting>(
          `meeting:${state.meeting.id}`,
        );
        if (
          !latest ||
          latest.discarded ||
          latest.meeting.sessionId === null ||
          !(await this.options.store.getSession(latest.meeting.sessionId))
        )
          return;
        latest.processedRequests ??= {};
        latest.processedRequests[identity] = true;
        delete latest.pendingRequests?.[identity];
        await this.save(latest);
      });
    }
  }
  /** Derives transcript, turns and names from everything heard so far. */
  private applyTranscript(state: OnlineMeeting, snapshot: AttendeeUtterance[]) {
    if (state.timeOriginMs === undefined && snapshot.length) {
      state.timeOriginMs = state.audio
        ? state.meeting.startedAt
        : snapshot.reduce((earliest, item) => Math.min(earliest, item.timestamp_ms), Infinity);
    }
    const normalized = normalizeAttendeeTranscript(snapshot, state.identities, state.timeOriginMs);
    if (state.audio?.gap)
      normalized.transcript = [
        normalized.transcript,
        '[Audio gap: some speech could not be transcribed.]',
      ]
        .filter(Boolean)
        .join('\n');
    Object.assign(state.meeting, normalized, {
      speakerNames: { ...normalized.speakerNames, ...state.speakerNameOverrides },
    });
  }

  /** Collects requests addressed to Verity; false when this meeting does not listen for them. */
  private collectSpoken(
    state: OnlineMeeting,
    snapshot: AttendeeUtterance[],
    final: boolean,
  ): boolean {
    if (!state.listenForVerity || !this.options.spoken) return false;
    state.pendingRequests ??= {};
    state.processedRequests ??= {};
    const current = new Set<string>();
    const context = state.audio
      ? [...snapshot].sort((a, b) => a.timestamp_ms - b.timestamp_ms)
      : snapshot;
    for (const [index, utterance] of context.entries()) {
      let text = utterance.transcription.transcript;
      if (!/\bverity\b/iu.test(text)) continue;
      if (state.audio && /\bverity[\s,.!?;:]*$/iu.test(text)) {
        const following = context
          .slice(index + 1)
          .find((other) => other.speaker_uuid === utterance.speaker_uuid);
        if (
          following &&
          following.timestamp_ms <= utterance.timestamp_ms + utterance.duration_ms + 2_000
        )
          text += ` ${following.transcription.transcript}`;
        else if (!final) continue;
      }
      const identity = createHash('sha256')
        .update(JSON.stringify([utterance.speaker_uuid, utterance.timestamp_ms, text]))
        .digest('hex');
      current.add(identity);
      if (!state.processedRequests[identity]) state.pendingRequests[identity] = text;
    }
    for (const identity of Object.keys(state.pendingRequests)) {
      if (!current.has(identity)) delete state.pendingRequests[identity];
    }
    return true;
  }

  /** Utterance count and newest provider timestamp, at most once a minute while it grows. */
  private logSnapshot(
    state: OnlineMeeting,
    botState: string,
    snapshot: Array<{ timestamp_ms: number }>,
    final: boolean,
  ) {
    const id = state.meeting.id;
    const previous = this.snapshotLogs.get(id);
    const now = Date.now();
    const changed = previous?.utterances !== snapshot.length;
    const due = !previous || now - previous.at >= SNAPSHOT_LOG_INTERVAL_MS;
    if (!final && !(changed && due)) return;
    if (final) this.snapshotLogs.delete(id);
    else this.snapshotLogs.set(id, { utterances: snapshot.length, at: now });
    this.options.log?.info(
      {
        meetingId: id,
        botState,
        utterances: snapshot.length,
        lastTimestampMs: snapshot.reduce<number | null>(
          (latest, item) =>
            latest === null ? item.timestamp_ms : Math.max(latest, item.timestamp_ms),
          null,
        ),
      },
      'Online meeting transcript snapshot',
    );
  }
  private async reconcileOne(state: OnlineMeeting, discard = false) {
    let event = await this.options.store.getAttendeeState<z.infer<typeof webhookSchema>>(
      `event:${state.botId ?? ''}`,
    );
    if (!state.botId && !state.botCreateAttempted) {
      await this.releaseAudio(state);
      // A restart before provider submission must not leave a phantom active meeting.
      if (state.binding) {
        if (!this.options.edge) throw new Error('Uplink cleanup is unavailable');
        await this.revokeShare(state.binding.shareId);
      }
      this.connectors.get(state.meeting.id)?.close();
      this.connectors.delete(state.meeting.id);
      state.phase = 'ended';
      state.meeting.state = 'ended';
      state.meeting.endedAt = Date.now();
      state.credentials = { apiKey: '', webhookSecret: '' };
      state.pin = '';
      delete state.binding;
      if (discard) await this.save(state);
      else await this.publish(state);
      return;
    }
    if (
      !discard &&
      !state.stopRequested &&
      state.audio &&
      !state.audio.disabled &&
      !state.audio.finalized
    ) {
      // Restore media transport even when Attendee's status API is unavailable.
      await this.persistAudio(state);
      try {
        await this.connectAudio(state);
      } catch {
        if (!state.audio.gap) {
          state.audio.gap = true;
          await this.save(state);
        }
      }
    }
    if (!state.botId) {
      // A webhook can arrive before create returns; recover the provider ID from its signed metadata.
      const rows = await this.options.store.listAttendeeState<z.infer<typeof webhookSchema>>();
      const found = rows.find(
        (row) =>
          row.id.startsWith('event:') &&
          row.state.bot_metadata?.verityMeetingId === state.meeting.id,
      );
      if (found) {
        state.botId = found.state.bot_id;
        const audioConnection = this.audioConnections.get(state.meeting.id);
        if (audioConnection) {
          audioConnection.botId = state.botId;
          audioConnection.receiver.flushBoundAudio();
        }
        event = found.state;
        await this.save(state);
      } else {
        if (state.binding && new Date(state.binding.expiresAt).getTime() > Date.now()) {
          await this.connect(state);
        }
        return;
      }
    }
    if (!discard) await this.persistAudio(state);
    const client = this.client(state.credentials.apiKey);
    const bot = attendeeBotSchema.parse(
      await client.request(`bots/${encodeURIComponent(state.botId)}`),
    );
    if (
      state.stopRequested &&
      !terminal.has(bot.state) &&
      bot.state !== 'post_processing' &&
      bot.state !== 'leaving'
    ) {
      await client.request(`bots/${encodeURIComponent(state.botId)}/leave`, 'POST');
    }
    const join = joinProgress(bot, state.joinedAt !== undefined);
    if (
      !discard &&
      state.audio &&
      state.stopRequested &&
      !this.audioConnections.has(state.meeting.id) &&
      join.status === 'joined'
    ) {
      state.audio.gap = true;
    }
    if (join.status === 'joined' || bot.events?.some((event) => event.type === 'joined_meeting'))
      state.joinedAt ??= Date.now();
    if (
      state.botState !== bot.state ||
      state.joinStatus !== join.status ||
      (state.joinReason ?? null) !== join.reason
    ) {
      // Content-free: provider identifiers and enum codes only, never the meeting link.
      const entry = {
        meetingId: state.meeting.id,
        botId: state.botId,
        platform: meetingPlatform(state.meetingUrl),
        botState: providerCode(bot.state) ?? 'unrecognized',
        previousBotState: providerCode(state.botState),
        joinStatus: join.status,
        reason: join.reason,
        eventType: join.eventType,
        eventSubType: join.eventSubType,
      };
      if (join.status === 'failed')
        this.options.log?.warn(entry, 'Online meeting bot could not join');
      else this.options.log?.info(entry, 'Online meeting bot state changed');
      state.botState = bot.state;
      state.joinStatus = join.status;
      state.joinReason = join.reason;
      await this.save(state);
    }
    const final = terminal.has(bot.state);
    // Keeps the event; the reconciliation after the drain finishes this meeting.
    if (final && !discard && !(await this.audioDrained(state.meeting.id))) return;
    const snapshot = discard
      ? []
      : state.audio
        ? await this.audioSnapshot(state, final, join.status === 'joined' && !state.stopRequested)
        : await client.transcript(state.botId);
    if (!discard) this.logSnapshot(state, bot.state, snapshot, final);
    if (!discard) {
      const previous = JSON.stringify(state.meeting);
      this.applyTranscript(state, snapshot);
      const audioReceiver = this.audioConnections.get(state.meeting.id)?.receiver;
      if (
        state.audio &&
        !final &&
        !state.stopRequested &&
        join.status === 'joined' &&
        state.joinedAt !== undefined &&
        Date.now() - state.joinedAt >= 30_000 &&
        !state.audio.receivedAudio &&
        !audioReceiver?.hasAudio
      ) {
        state.meeting.transcript = [state.meeting.transcript, '[Waiting for meeting audio.]']
          .filter(Boolean)
          .join('\n');
      }
      state.meeting.captureStatus = (
        state.audio
          ? join.status === 'joined' &&
            bot.state !== 'joined_recording_permission_denied' &&
            audioReceiver?.connected &&
            audioReceiver.hasAudio
          : bot.state === 'joined_recording'
      )
        ? 'listening'
        : 'preparing';
      state.meeting.state = final ? 'ended' : 'active';
      state.phase = final ? 'stopping' : state.stopRequested ? 'stopping' : 'running';
      if (final) state.meeting.endedAt ??= Date.now();
      if (previous !== JSON.stringify(state.meeting)) await this.publish(state);
      else {
        const meeting = assigned(state.meeting);
        if (meeting) await this.options.ingest(meeting);
      }
      if (this.collectSpoken(state, snapshot, final)) await this.save(state);
    }
    if (final) {
      if (state.audio) {
        state.audio.segments = snapshot;
        state.audio.finalized = true;
        await this.save(state);
      }
      await this.releaseAudio(state);
      if (state.binding) await this.revokeShare(state.binding.shareId);
      this.connectors.get(state.meeting.id)?.close();
      this.connectors.delete(state.meeting.id);
      if (state.audio) await this.clearParticipants(state.meeting.id);
      state.phase = 'ended';
      // Erase per-meeting credentials after final durable reconciliation.
      state.credentials = { apiKey: '', webhookSecret: '' };
      state.pin = '';
      delete state.binding;
      await this.save(state);
    } else if (state.binding && new Date(state.binding.expiresAt).getTime() > Date.now()) {
      try {
        await this.connect(state);
      } catch {
        /* Snapshot recovery remains available. */
      }
    } else if (!final) {
      state.phase = 'interrupted';
      state.error = state.audio
        ? 'Webhook share expired; checking meeting status through Attendee.'
        : 'Webhook share expired; recovering transcript through Attendee.';
      await this.save(state);
    }
    if (event) await this.options.store.deleteAttendeeState(`event:${state.botId}`);
  }
}
