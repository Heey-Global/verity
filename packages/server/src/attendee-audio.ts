import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';

export const ATTENDEE_AUDIO_PATH = '/websockets/attendee/audio';

const SAMPLE_RATE = 16_000;
const BYTES_PER_SAMPLE = 2;
const BYTES_PER_SECOND = SAMPLE_RATE * BYTES_PER_SAMPLE;
const MAX_FRAME_BYTES = 64 * 1024;
const MAX_PARTICIPANTS = 32;
const MAX_PENDING_BYTES = 256 * 1024;
const MAX_PENDING_FRAMES = 32;
/** About eight minutes of speech, so an outage of the service delays text, not loses it. */
const MAX_QUEUED_BYTES = 16 * 1024 * 1024;
const MAX_TRANSCRIPTIONS = 5;
/** From here a segment ends at the next quiet moment, so words are not cut in half ... */
const CHUNK_BYTES = 4 * BYTES_PER_SECOND;
/** ... and at the latest here, when nobody pauses. */
const MAX_CHUNK_BYTES = 8 * BYTES_PER_SECOND;
const QUIET_RATIO = 0.3;
/** Waits between attempts for the same audio: about two minutes in total. */
const RETRY_DELAYS_MS = [500, 1_000, 2_000, 5_000, 10_000, 20_000, 30_000, 45_000];
const FINAL_RETRY_DELAY_MS = 5_000;
const IDLE_MS = 650;
const DRAIN_TIMEOUT_MS = 60_000;

const audioMessage = z.object({
  bot_id: z.string(),
  trigger: z.enum(['realtime_audio.mixed', 'realtime_audio.per_participant']),
  data: z.object({
    chunk: z.string(),
    sample_rate: z.literal(SAMPLE_RATE),
    timestamp_ms: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    participant_uuid: z.string().min(1).max(256).optional(),
  }),
});

export type AttendeeAudioGap =
  'interrupted' | 'overloaded' | 'transcription_failed' | 'invalid_audio';

interface AttendeeAudioInput {
  wav: Buffer;
  timestampMs: number;
  participantId?: string;
  signal: AbortSignal;
}

interface AudioChunk {
  pcm: Buffer[];
  bytes: number;
  /** Sum of frame loudness weighted by frame size, for the segment's average. */
  loudness: number;
  timestampMs: number;
  participantId?: string;
}

interface Track {
  nextTimestampMs?: number;
  silenceBytes?: number;
  chunk?: AudioChunk;
  idle?: ReturnType<typeof setTimeout>;
}

interface AttendeeAudioOptions {
  token: string;
  botId: () => string | undefined;
  transcribe: (input: AttendeeAudioInput) => Promise<void>;
  onGap: (reason: AttendeeAudioGap) => void;
  maxQueuedBytes?: number;
  retryDelaysMs?: readonly number[];
}

/** Mean absolute amplitude over every fourth sample; enough to tell a pause from speech. */
function frameLoudness(pcm: Buffer): number {
  let sum = 0;
  let samples = 0;
  for (let offset = 0; offset + 1 < pcm.length; offset += 4 * BYTES_PER_SAMPLE) {
    sum += Math.abs(pcm.readInt16LE(offset));
    samples += 1;
  }
  return samples ? sum / samples : 0;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

function hashToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function encodeWav(chunk: Pick<AudioChunk, 'pcm' | 'bytes'>): Buffer {
  const wav = Buffer.allocUnsafe(44 + chunk.bytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + chunk.bytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(BYTES_PER_SECOND, 28);
  wav.writeUInt16LE(BYTES_PER_SAMPLE, 32);
  wav.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(chunk.bytes, 40);
  let offset = 44;
  for (const buffer of chunk.pcm) offset += buffer.copy(wav, offset);
  return wav;
}

export function attendeeAudioProbe(): Buffer {
  return encodeWav({
    pcm: [Buffer.alloc(BYTES_PER_SECOND)],
    bytes: BYTES_PER_SECOND,
  });
}

/** One loopback listener and bounded in-memory audio queue per online meeting. */
export class AttendeeAudioReceiver {
  private readonly server = createServer((_request, response) => response.writeHead(404).end());
  private readonly websocket = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: false,
  });
  private readonly tracks = new Map<string | undefined, Track>();
  private readonly queued: AudioChunk[] = [];
  private queuedBytes = 0;
  private readonly pending: Buffer[] = [];
  private pendingBytes = 0;
  private receivedAudio = false;
  private readonly abort = new AbortController();
  /** Wakes retries that are waiting when the meeting ends. */
  private readonly ending = new AbortController();
  private readonly reported = new Set<AttendeeAudioGap>();
  private socket: WebSocket | undefined;
  private disconnectedNormallyAt: number | undefined;
  private readonly working = new Set<Promise<void>>();
  private stopping = false;
  private shutdown: Promise<void> | undefined;
  private draining: Promise<void> | undefined;

  constructor(private readonly options: AttendeeAudioOptions) {
    const tokenHash = hashToken(options.token);
    this.server.on('upgrade', (request, socket, head) => {
      let url: URL;
      try {
        url = new URL(request.url ?? '', 'http://localhost');
      } catch {
        socket.destroy();
        return;
      }
      const tokens = url.searchParams.getAll('token');
      if (
        this.stopping ||
        url.pathname !== ATTENDEE_AUDIO_PATH ||
        tokens.length !== 1 ||
        !timingSafeEqual(hashToken(tokens[0] ?? ''), tokenHash)
      ) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      this.websocket.handleUpgrade(request, socket, head, (client) => {
        // The provider reconnects after a network loss this side may not have noticed yet.
        // Refusing it because of the dead socket would lose the rest of the meeting.
        const replaced = this.socket;
        this.socket = client;
        if (replaced) {
          this.gap('interrupted');
          replaced.terminate();
        }
        if (this.disconnectedNormallyAt !== undefined) {
          this.disconnectedNormallyAt = undefined;
          this.gap('interrupted');
        }
        client.on('message', (data: WebSocket.RawData, binary: boolean) => {
          if (!this.stopping && this.socket === client) this.receive(data, binary);
        });
        client.on('error', () => {
          if (!this.stopping) this.gap('interrupted');
        });
        client.on('close', (code: number) => {
          if (this.socket !== client) return;
          this.socket = undefined;
          if (this.stopping) return;
          // The provider closes normally while its terminal state webhook is still in flight.
          if (code === 1000) this.disconnectedNormallyAt = Date.now();
          else this.gap('interrupted');
        });
      });
    });
  }

  get hasAudio(): boolean {
    return this.receivedAudio;
  }

  get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  get streamClosed(): boolean {
    return (
      this.disconnectedNormallyAt !== undefined &&
      Date.now() - this.disconnectedNormallyAt >= 30_000
    );
  }

  listen(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.server.off('error', reject);
        const bound = this.server.address();
        if (!bound || typeof bound === 'string') reject(new Error('Audio listener unavailable'));
        else resolve(bound.port);
      });
    });
  }

  private gap(reason: AttendeeAudioGap): void {
    if (this.reported.has(reason) || this.abort.signal.aborted) return;
    this.reported.add(reason);
    this.options.onGap(reason);
  }

  private receive(raw: WebSocket.RawData, binary: boolean): void {
    if (binary || !Buffer.isBuffer(raw)) {
      this.gap('invalid_audio');
      return;
    }

    const expected = this.options.botId();
    if (!expected) {
      // The socket can arrive before the create-bot response. Hold a small amount
      // until the provider ID is known and verify every frame before processing.
      if (
        this.pending.length >= MAX_PENDING_FRAMES ||
        this.pendingBytes + raw.length > MAX_PENDING_BYTES
      ) {
        this.gap('overloaded');
      } else {
        this.pending.push(raw);
        this.pendingBytes += raw.length;
      }
      return;
    }
    this.flushPending(expected);
    this.receiveBound(raw, expected);
  }

  flushBoundAudio(): void {
    const expected = this.options.botId();
    if (expected && !this.stopping) this.flushPending(expected);
  }

  private flushPending(expected: string): void {
    for (const raw of this.pending) this.receiveBound(raw, expected);
    this.pending.length = 0;
    this.pendingBytes = 0;
  }

  private receiveBound(raw: Buffer, expected: string): void {
    let value: unknown;
    try {
      value = JSON.parse(raw.toString('utf8'));
    } catch {
      this.gap('invalid_audio');
      return;
    }
    const parsed = audioMessage.safeParse(value);
    if (!parsed.success || parsed.data.bot_id !== expected) {
      this.gap('invalid_audio');
      return;
    }
    const { chunk, timestamp_ms: timestampMs, participant_uuid: participantId } = parsed.data.data;
    if (parsed.data.trigger === 'realtime_audio.per_participant' && !participantId) {
      this.gap('invalid_audio');
      return;
    }

    const pcm = Buffer.from(chunk, 'base64');
    if (!pcm.length || pcm.length % BYTES_PER_SAMPLE !== 0 || pcm.toString('base64') !== chunk) {
      this.gap('invalid_audio');
      return;
    }
    this.receivedAudio = true;
    const track = this.tracks.get(participantId) ?? this.addTrack(participantId);
    if (!track) return;
    // Attendee timestamps each message at send time. Adjacent frames can have
    // equal timestamps when it emits multiple buffered frames together.
    if (track.nextTimestampMs !== undefined && timestampMs > track.nextTimestampMs + 100) {
      this.enqueue(track);
    }
    track.nextTimestampMs =
      Math.max(timestampMs, track.nextTimestampMs ?? timestampMs) +
      (pcm.length / BYTES_PER_SECOND) * 1_000;
    const silent = !pcm.some((byte) => byte !== 0);
    if (silent) {
      if (!track.chunk) return;
      track.silenceBytes = (track.silenceBytes ?? 0) + pcm.length;
      if (track.silenceBytes >= (BYTES_PER_SECOND * IDLE_MS) / 1000) {
        this.enqueue(track);
        return;
      }
    } else {
      delete track.silenceBytes;
    }

    if (track.chunk && track.chunk.bytes + pcm.length > MAX_CHUNK_BYTES) {
      this.enqueue(track);
      if (silent) return;
    }
    track.chunk ??= {
      pcm: [],
      bytes: 0,
      loudness: 0,
      timestampMs,
      ...(participantId === undefined ? {} : { participantId }),
    };
    track.chunk.pcm.push(pcm);
    track.chunk.bytes += pcm.length;
    const loudness = frameLoudness(pcm);
    track.chunk.loudness += loudness * pcm.length;
    if (
      track.chunk.bytes >= CHUNK_BYTES &&
      loudness < (QUIET_RATIO * track.chunk.loudness) / track.chunk.bytes
    ) {
      this.enqueue(track);
      return;
    }
    clearTimeout(track.idle);
    track.idle = setTimeout(() => this.enqueue(track), IDLE_MS);
  }

  private addTrack(participantId: string | undefined): Track | undefined {
    if (this.tracks.size >= MAX_PARTICIPANTS) {
      for (const [idleId, track] of this.tracks) {
        if (track.chunk) continue;
        this.tracks.delete(idleId);
        break;
      }
      if (this.tracks.size >= MAX_PARTICIPANTS) {
        this.gap('overloaded');
        return undefined;
      }
    }
    const track = {};
    this.tracks.set(participantId, track);
    return track;
  }

  private enqueue(track: Track): void {
    clearTimeout(track.idle);
    delete track.idle;
    delete track.silenceBytes;
    const chunk = track.chunk;
    delete track.chunk;
    if (!chunk) return;
    if (
      !this.stopping &&
      this.queuedBytes + chunk.bytes > (this.options.maxQueuedBytes ?? MAX_QUEUED_BYTES)
    ) {
      this.gap('overloaded');
      return;
    }
    this.queued.push(chunk);
    this.queuedBytes += chunk.bytes;
    if (this.working.size >= MAX_TRANSCRIPTIONS) return;
    const work = this.processQueue().finally(() => {
      this.working.delete(work);
    });
    this.working.add(work);
  }

  private async processQueue(): Promise<void> {
    let chunk: AudioChunk | undefined;
    while (!this.abort.signal.aborted && (chunk = this.queued.shift())) {
      this.queuedBytes -= chunk.bytes;
      await this.transcribeChunk(chunk);
    }
  }

  /** One refused or timed-out request used to lose its seconds of speech for good. */
  private async transcribeChunk(chunk: AudioChunk): Promise<void> {
    const { signal } = this.abort;
    const delays = this.options.retryDelaysMs ?? RETRY_DELAYS_MS;
    const wav = encodeWav(chunk);
    for (let attempt = 0; !signal.aborted; attempt += 1) {
      try {
        await this.options.transcribe({
          wav,
          timestampMs: chunk.timestampMs,
          ...(chunk.participantId === undefined ? {} : { participantId: chunk.participantId }),
          signal,
        });
        return;
      } catch (error) {
        // At the end the drain limits the retries, not their number: the last words of a
        // meeting would otherwise be given up seconds before the service recovers.
        const delay = this.stopping
          ? Math.min(delays[attempt] ?? FINAL_RETRY_DELAY_MS, FINAL_RETRY_DELAY_MS)
          : delays[attempt];
        const permanent =
          error instanceof Error && 'retryable' in error && error.retryable === false;
        if (permanent || delay === undefined) {
          this.gap('transcription_failed');
          return;
        }
        if (this.stopping) await pause(delay, signal);
        else await pause(delay, AbortSignal.any([signal, this.ending.signal]));
      }
    }
  }

  finish(): Promise<void> {
    this.draining ??= this.drain();
    return this.draining;
  }

  private async drain(): Promise<void> {
    const socket = this.socket;
    if (socket) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timeout);
          socket.off('close', done);
          resolve();
        };
        const timeout = setTimeout(() => {
          this.gap('interrupted');
          done();
        }, 2_000);
        socket.once('close', done);
      });
    }
    this.stopping = true;
    this.ending.abort();
    const expected = this.options.botId();
    if (expected) this.flushPending(expected);
    for (const track of this.tracks.values()) this.enqueue(track);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(this.working),
        new Promise<void>((resolve) => {
          timeout = setTimeout(() => {
            this.gap('transcription_failed');
            resolve();
          }, DRAIN_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
      await this.close();
    }
  }

  close(): Promise<void> {
    this.shutdown ??= this.closeNow();
    return this.shutdown;
  }

  private async closeNow(): Promise<void> {
    this.stopping = true;
    this.abort.abort();
    for (const track of this.tracks.values()) clearTimeout(track.idle);
    this.tracks.clear();
    this.queued.length = 0;
    this.queuedBytes = 0;
    this.pending.length = 0;
    this.pendingBytes = 0;
    this.socket?.terminate();
    await new Promise<void>((resolve) => this.websocket.close(() => resolve()));
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }
}
