import type * as SQLite from 'expo-sqlite';
import type { MeetingCaptureHealth, RecoveredAudioSegment, STTEngineId } from './liveMeetingSTT';
import { liveMeetingSTT } from './liveMeetingSTT';
import type { MeetingJournalEnvelope } from './liveMeetingJournal';
import {
  emptyNativeMeetingState,
  reduceNativeMeetingEvent,
  sameMeetingContent,
  type NativeMeetingState,
} from './liveMeetingNativeState';
import { transcriptText } from './liveMeetingSTTTranscript';
import { getRandomBytesAsync } from 'expo-crypto';
import type { LiveMeeting, LiveMeetingNote } from '@verity/mobile';
import { getActiveMeetingServerId } from './client';

export interface MeetingRecord {
  title?: string | null | undefined;
  id: string;
  sessionId: string;
  serverId?: string | null;
  engine: STTEngineId | 'attendee';
  startedAt: number;
  endedAt: number | null;
  state: 'active' | 'interrupted' | 'ended';
  captureStatus?: 'preparing' | 'downloading' | 'listening' | 'paused';
  transcript: string;
  expectedParticipants?: number | null;
  speakerTurns?: SpeakerTurn[];
  timedWords?: TimedWord[];
  speakerNames?: Record<string, string>;
  speakerCorrections?: SpeakerCorrection[];
  speakerMerges?: Record<string, number>;
  speakerStatus?: 'loading' | 'ready' | 'unavailable';
  activeSpeaker?: number;
  lastSpeakerAt?: number;
  /** In memory only: open diarizer turns that may still change. */
  tentativeSpeakerTurns?: SpeakerTurn[];
  /** In memory only: audio seconds the diarizer has processed through. */
  speakerHorizon?: number;
  /** In memory only: names speakers introduced themselves with, awaiting confirmation. */
  speakerNameSuggestions?: SpeakerNameSuggestion[];
  error: string | null;
  captureHealth?: MeetingCaptureHealth;
  captureGaps?: Array<{ at: number; message: string }>;
  ownerToken?: string | null;
  revision?: number;
  syncedRevision?: number;
}

interface SpeakerNameSuggestion {
  speaker: number;
  name: string;
  quote: string;
}

export interface SpeakerTurn {
  speaker: number;
  start: number;
  end: number;
}

export interface TimedWord {
  text: string;
  start: number;
  end: number;
}

export interface SpeakerCorrection {
  start: number;
  end: number;
  speaker: number | null;
}

export interface MeetingNote {
  id: string;
  meetingId: string;
  atSeconds: number;
  text: string;
  revision?: number;
  syncedRevision?: number;
}

let database: Promise<SQLite.SQLiteDatabase> | null = null;
const noteWrites = new Map<string, Promise<void>>();

async function db(): Promise<SQLite.SQLiteDatabase> {
  database ??= (async () => {
    // Delay native module loading so older installed builds can still open the app.
    const { openDatabaseAsync } = require('expo-sqlite') as typeof SQLite;
    const connection = await openDatabaseAsync('verity-meetings.db');
    // Meeting events commit on a second connection. Without a timeout, a write that meets
    // another one fails at once with "database is locked".
    await connection.execAsync(`PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, engine TEXT NOT NULL, started_at INTEGER NOT NULL,
        ended_at INTEGER, last_active_at INTEGER NOT NULL, state TEXT NOT NULL,
        transcript TEXT NOT NULL DEFAULT '', error TEXT
      );
      CREATE INDEX IF NOT EXISTS meetings_session ON meetings(session_id, started_at DESC);
      CREATE TABLE IF NOT EXISTS meeting_notes (
        id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, at_seconds REAL NOT NULL, text TEXT NOT NULL,
        FOREIGN KEY(meeting_id) REFERENCES meetings(id)
      );
      CREATE INDEX IF NOT EXISTS notes_meeting ON meeting_notes(meeting_id, at_seconds);`);
    const meetingColumns = await connection.getAllAsync<{ name: string }>(
      'PRAGMA table_info(meetings)',
    );
    const noteColumns = await connection.getAllAsync<{ name: string }>(
      'PRAGMA table_info(meeting_notes)',
    );
    for (const [name, definition] of [
      ['owner_token', 'TEXT'],
      ['revision', 'INTEGER NOT NULL DEFAULT 0'],
      ['synced_revision', 'INTEGER NOT NULL DEFAULT 0'],
      ['capture_status', "TEXT NOT NULL DEFAULT 'preparing'"],
      ['is_remote', 'INTEGER NOT NULL DEFAULT 0'],
      ['server_id', 'TEXT'],
      ['title', 'TEXT'],
      ['expected_participants', 'INTEGER'],
      ['speaker_turns', "TEXT NOT NULL DEFAULT '[]'"],
      ['timed_words', "TEXT NOT NULL DEFAULT '[]'"],
      ['speaker_names', "TEXT NOT NULL DEFAULT '{}'"],
      ['speaker_corrections', "TEXT NOT NULL DEFAULT '[]'"],
      ['speaker_merges', "TEXT NOT NULL DEFAULT '{}'"],
      ['native_state', 'TEXT'],
    ]) {
      if (!meetingColumns.some((column) => column.name === name))
        await connection.execAsync(`ALTER TABLE meetings ADD COLUMN ${name} ${definition}`);
    }
    for (const name of ['revision', 'synced_revision']) {
      if (!noteColumns.some((column) => column.name === name))
        await connection.execAsync(
          `ALTER TABLE meeting_notes ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`,
        );
    }
    if (!noteColumns.some((column) => column.name === 'finalized'))
      await connection.execAsync(
        'ALTER TABLE meeting_notes ADD COLUMN finalized INTEGER NOT NULL DEFAULT 1',
      );
    const legacy = await connection.getAllAsync<{ id: string }>(
      'SELECT id FROM meetings WHERE owner_token IS NULL AND is_remote = 0',
    );
    for (const row of legacy) {
      const token = Array.from(await getRandomBytesAsync(32), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('');
      await connection.runAsync(
        'UPDATE meetings SET owner_token = ?, revision = MAX(revision, 1) WHERE id = ?',
        token,
        row.id,
      );
    }
    await connection.runAsync(
      'UPDATE meeting_notes SET revision = 1 WHERE revision = 0 AND meeting_id IN (SELECT id FROM meetings WHERE is_remote = 0)',
    );
    const cursorColumns = await connection.getAllAsync<{ name: string }>(
      'PRAGMA table_info(meeting_sync_cursors)',
    );
    if (cursorColumns.length > 0 && !cursorColumns.some((column) => column.name === 'server_id'))
      await connection.execAsync('DROP TABLE meeting_sync_cursors');
    await connection.execAsync(
      'CREATE TABLE IF NOT EXISTS meeting_sync_cursors (server_id TEXT NOT NULL, session_id TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(server_id, session_id))',
    );
    await connection.execAsync(
      'CREATE TABLE IF NOT EXISTS meeting_audio_recovery (meeting_id TEXT NOT NULL, segment_id TEXT NOT NULL, PRIMARY KEY(meeting_id, segment_id))',
    );
    await connection.execAsync(
      'CREATE TABLE IF NOT EXISTS meeting_upload_failures (server_id TEXT NOT NULL, meeting_id TEXT NOT NULL, revision INTEGER NOT NULL, status INTEGER NOT NULL, server_finalized INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(server_id, meeting_id))',
    );
    // A process exit ends capture even when iOS has no chance to send a final status.
    await connection.runAsync(
      "UPDATE meetings SET state = 'interrupted', ended_at = last_active_at, revision = revision + 1, error = COALESCE(error, 'Capture stopped when the app closed.') WHERE state = 'active' AND owner_token IS NOT NULL",
    );
    return connection;
  })();
  try {
    return await database;
  } catch (error) {
    database = null;
    throw error;
  }
}

export async function createMeeting(
  sessionId: string,
  engine: STTEngineId,
  expectedParticipants: number | null = null,
  title?: string,
): Promise<MeetingRecord> {
  const meeting: MeetingRecord = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    sessionId,
    serverId: getActiveMeetingServerId(),
    engine,
    startedAt: Date.now(),
    endedAt: null,
    state: 'active',
    captureStatus: 'preparing',
    transcript: '',
    expectedParticipants,
    title: title?.trim() || null,
    speakerTurns: [],
    timedWords: [],
    error: null,
    ownerToken: Array.from(await getRandomBytesAsync(32), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join(''),
    revision: 1,
    syncedRevision: 0,
  };
  const connection = await db();
  await connection.runAsync(
    'INSERT INTO meetings (id, session_id, server_id, engine, started_at, last_active_at, state, transcript, owner_token, revision, expected_participants, title) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    meeting.id,
    meeting.sessionId,
    meeting.serverId ?? null,
    meeting.engine,
    meeting.startedAt,
    meeting.startedAt,
    meeting.state,
    meeting.transcript,
    meeting.ownerToken!,
    meeting.revision!,
    expectedParticipants,
    meeting.title ?? null,
  );
  return meeting;
}

export async function saveTranscript(id: string, transcript: string): Promise<void> {
  await (
    await db()
  ).runAsync(
    'UPDATE meetings SET transcript = ?, last_active_at = ?, revision = revision + 1 WHERE id = ?',
    transcript,
    Date.now(),
    id,
  );
}

export async function saveSpeakerTurns(id: string, turns: SpeakerTurn[]): Promise<void> {
  await (
    await db()
  ).runAsync(
    'UPDATE meetings SET speaker_turns = ?, revision = revision + 1 WHERE id = ?',
    JSON.stringify(turns),
    id,
  );
}

export async function saveTimedWords(id: string, words: TimedWord[]): Promise<void> {
  await (
    await db()
  ).runAsync(
    'UPDATE meetings SET timed_words = ?, revision = revision + 1 WHERE id = ?',
    JSON.stringify(words),
    id,
  );
}

export async function saveSpeakerEdits(
  id: string,
  names: Record<string, string>,
  corrections: SpeakerCorrection[],
  merges: Record<string, number>,
): Promise<void> {
  await (
    await db()
  ).runAsync(
    'UPDATE meetings SET speaker_names = ?, speaker_corrections = ?, speaker_merges = ?, revision = revision + 1 WHERE id = ? AND owner_token IS NOT NULL',
    JSON.stringify(names),
    JSON.stringify(corrections),
    JSON.stringify(merges),
    id,
  );
}

export async function updateMeetingTitle(id: string, title: string): Promise<void> {
  await (
    await db()
  ).runAsync(
    'UPDATE meetings SET title = ?, revision = revision + 1 WHERE id = ? AND owner_token IS NOT NULL',
    title.trim() || null,
    id,
  );
}

export async function updateNote(note: MeetingNote, text: string): Promise<void> {
  await saveNote({ ...note, text });
  if (!(await finalizeNote(note.id, text))) throw new Error('The note changed while saving.');
}

export async function touchMeeting(id: string): Promise<void> {
  await (
    await db()
  ).runAsync('UPDATE meetings SET last_active_at = ? WHERE id = ?', Date.now(), id);
}

export async function setMeetingState(
  id: string,
  state: MeetingRecord['state'],
  error: string | null = null,
): Promise<void> {
  await (
    await db()
  ).runAsync(
    "UPDATE meetings SET state = ?, error = ?, ended_at = CASE WHEN ? != 'active' THEN ? ELSE ended_at END, revision = revision + 1 WHERE id = ?",
    state,
    error,
    state,
    Date.now(),
    id,
  );
}

export async function setCaptureStatus(
  id: string,
  status: NonNullable<MeetingRecord['captureStatus']>,
): Promise<void> {
  await (
    await db()
  ).runAsync(
    'UPDATE meetings SET capture_status = ?, revision = revision + 1 WHERE id = ?',
    status,
    id,
  );
}

export async function listMeetings(sessionId: string): Promise<MeetingRecord[]> {
  const serverId = getActiveMeetingServerId();
  const rows = await (
    await db()
  ).getAllAsync<{
    id: string;
    session_id: string;
    server_id: string | null;
    engine: STTEngineId | 'attendee';
    started_at: number;
    ended_at: number | null;
    state: MeetingRecord['state'];
    transcript: string;
    title: string | null;
    expected_participants: number | null;
    speaker_turns: string;
    timed_words: string;
    speaker_names: string;
    speaker_corrections: string;
    speaker_merges: string;
    error: string | null;
    owner_token: string | null;
    revision: number;
    synced_revision: number;
    capture_status: MeetingRecord['captureStatus'];
    native_state?: string | null;
  }>(
    'SELECT id, session_id, server_id, engine, started_at, ended_at, state, transcript, title, error, owner_token, revision, synced_revision, capture_status, expected_participants, speaker_turns, timed_words, speaker_names, speaker_corrections, speaker_merges, native_state FROM meetings WHERE session_id = ? AND (server_id IS ? OR server_id IS NULL) ORDER BY (server_id IS NULL), started_at DESC',
    sessionId,
    serverId,
  );
  return rows.map((row) => ({
    id: row.id,
    sessionId: row.session_id,
    serverId: row.server_id,
    engine: row.engine,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    state: row.state,
    transcript: row.transcript,
    title: row.title,
    expectedParticipants: row.expected_participants,
    speakerTurns: JSON.parse(row.speaker_turns) as SpeakerTurn[],
    timedWords: JSON.parse(row.timed_words) as TimedWord[],
    speakerNames: JSON.parse(row.speaker_names) as Record<string, string>,
    speakerCorrections: JSON.parse(row.speaker_corrections) as SpeakerCorrection[],
    speakerMerges: JSON.parse(row.speaker_merges) as Record<string, number>,
    error: row.error,
    ownerToken: row.owner_token,
    revision: row.revision,
    syncedRevision: row.synced_revision,
    captureStatus: row.capture_status,
    captureGaps: row.native_state ? (JSON.parse(row.native_state) as NativeMeetingState).gaps : [],
  }));
}

/** Only owned meetings of the connected server are exposed to native recovery UI. */
export async function ownedMeeting(id: string): Promise<MeetingRecord | null> {
  const row = await (
    await db()
  ).getFirstAsync<{ session_id: string }>(
    'SELECT session_id FROM meetings WHERE id = ? AND owner_token IS NOT NULL AND server_id IS ?',
    id,
    getActiveMeetingServerId(),
  );
  if (!row) return null;
  return (
    (await listMeetings(row.session_id)).find(
      (meeting) => meeting.id === id && meeting.ownerToken,
    ) ?? null
  );
}

let nativeWrites: Promise<unknown> = Promise.resolve();
/** The state this process committed last, so an hour of words is not parsed for every event. */
let committedNative: { meetingId: string; state: NativeMeetingState } | null = null;

/** Takes the write lock before anything is read: a transaction that reads first and finds the
 * database changed when it writes is refused, whatever the timeout. */
async function lockMeetingForWrite(transaction: SQLite.SQLiteDatabase, id: string): Promise<void> {
  await transaction.execAsync('PRAGMA busy_timeout = 5000');
  await transaction.runAsync(
    'UPDATE meetings SET last_active_at = last_active_at WHERE id = ?',
    id,
  );
}

/** Commit the cursor and its derived state together; a crash before native ack is a harmless replay. */
export function persistNativeMeetingEvent(
  envelope: MeetingJournalEnvelope,
): Promise<NativeMeetingState> {
  const run = nativeWrites
    .catch(() => undefined)
    .then(async () => {
      const connection = await db();
      let saved!: NativeMeetingState;
      await connection.withExclusiveTransactionAsync(async (transaction) => {
        await lockMeetingForWrite(transaction, envelope.meetingId);
        const row = await transaction.getFirstAsync<{
          sequence: number | null;
          expected_participants: number | null;
        }>(
          "SELECT json_extract(native_state, '$.sequence') AS sequence, expected_participants FROM meetings WHERE id = ? AND owner_token IS NOT NULL",
          envelope.meetingId,
        );
        if (!row) throw new Error('The native recording has no owned local meeting.');
        let previous = emptyNativeMeetingState;
        if (
          committedNative?.meetingId === envelope.meetingId &&
          committedNative.state.sequence === row.sequence
        ) {
          previous = committedNative.state;
        } else if (row.sequence !== null) {
          const stored = await transaction.getFirstAsync<{ native_state: string }>(
            'SELECT native_state FROM meetings WHERE id = ?',
            envelope.meetingId,
          );
          previous = JSON.parse(stored!.native_state) as NativeMeetingState;
        }
        saved = reduceNativeMeetingEvent(
          previous,
          envelope.sequence,
          envelope.event,
          row.expected_participants ?? 4,
        );
        if (saved === previous) return;
        if (row.sequence !== null && sameMeetingContent(previous, saved)) {
          // Health and tentative speakers arrive for the whole meeting and change no content.
          // A health event still advances the revision: its upload tells the server that this
          // recorder is alive while nobody speaks.
          await transaction.runAsync(
            "UPDATE meetings SET native_state = json_set(native_state, '$.sequence', ?, '$.recordedAt', ?), last_active_at = ?, revision = revision + ? WHERE id = ? AND owner_token IS NOT NULL",
            saved.sequence,
            saved.recordedAt ?? Date.now(),
            saved.recordedAt ?? Date.now(),
            envelope.event.kind === 'health' ? 1 : 0,
            envelope.meetingId,
          );
          return;
        }
        // Replayed preparation/listening events cannot resurrect a process which has already ended.
        await transaction.runAsync(
          'UPDATE meetings SET native_state = ?, transcript = ?, timed_words = ?, speaker_turns = ?, capture_status = ?, error = ?, state = COALESCE(?, state), ended_at = CASE WHEN ? IS NOT NULL THEN ? ELSE ended_at END, last_active_at = ?, revision = revision + 1 WHERE id = ? AND owner_token IS NOT NULL',
          JSON.stringify(saved),
          transcriptText(saved.transcript),
          JSON.stringify(saved.words),
          JSON.stringify(saved.turns),
          saved.captureStatus,
          saved.error,
          saved.terminal ?? null,
          saved.terminal ?? null,
          saved.endedAt ?? Date.now(),
          saved.recordedAt ?? Date.now(),
          envelope.meetingId,
        );
      });
      committedNative = { meetingId: envelope.meetingId, state: saved };
      return saved;
    });
  nativeWrites = run;
  return run;
}

export async function nativeMeetingState(id: string): Promise<NativeMeetingState | null> {
  const row = await (
    await db()
  ).getFirstAsync<{ native_state: string | null }>(
    'SELECT native_state FROM meetings WHERE id = ? AND owner_token IS NOT NULL',
    id,
  );
  return row?.native_state ? (JSON.parse(row.native_state) as NativeMeetingState) : null;
}

/** Native activity actions may outlive the React tree; only a live native capture can reactivate it. */
export async function restoreNativeCapture(
  id: string,
  status: NonNullable<MeetingRecord['captureStatus']>,
): Promise<void> {
  await (
    await db()
  ).runAsync(
    "UPDATE meetings SET state = 'active', ended_at = NULL, capture_status = ?, revision = revision + 1 WHERE id = ? AND owner_token IS NOT NULL",
    status,
    id,
  );
}

export async function persistRecoveredAudio(
  id: string,
  segments: RecoveredAudioSegment[],
): Promise<void> {
  const connection = await db();
  await connection.withExclusiveTransactionAsync(async (transaction) => {
    await lockMeetingForWrite(transaction, id);
    const row = await transaction.getFirstAsync<{ transcript: string; state: string }>(
      'SELECT transcript, state FROM meetings WHERE id = ? AND owner_token IS NOT NULL AND server_id IS ?',
      id,
      getActiveMeetingServerId(),
    );
    if (!row || row.state === 'active')
      throw new Error('End this local meeting before recovering audio.');
    let text = row.transcript;
    for (const segment of segments) {
      const exists = await transaction.getFirstAsync<{ segment_id: string }>(
        'SELECT segment_id FROM meeting_audio_recovery WHERE meeting_id = ? AND segment_id = ?',
        id,
        segment.id,
      );
      if (exists) continue;
      if (segment.text.trim()) {
        // Keep uncertain original text visible; recovery is explicitly attributed to its saved audio range.
        text += `\n\n[Recovered audio ${segment.start.toFixed(1)}–${segment.end.toFixed(1)}s]\n${segment.text.trim()}`;
      }
      await transaction.runAsync(
        'INSERT INTO meeting_audio_recovery (meeting_id, segment_id) VALUES (?, ?)',
        id,
        segment.id,
      );
    }
    await transaction.runAsync(
      'UPDATE meetings SET transcript = ?, revision = revision + 1 WHERE id = ?',
      text,
      id,
    );
  });
}

export async function listNotes(meetingId: string): Promise<MeetingNote[]> {
  const rows = await (
    await db()
  ).getAllAsync<{
    id: string;
    meeting_id: string;
    at_seconds: number;
    text: string;
    revision: number;
    synced_revision: number;
  }>(
    'SELECT * FROM meeting_notes WHERE meeting_id = ? AND finalized = 1 ORDER BY at_seconds, id',
    meetingId,
  );
  return rows.map((row) => ({
    id: row.id,
    meetingId: row.meeting_id,
    atSeconds: row.at_seconds,
    text: row.text,
    revision: row.revision,
    syncedRevision: row.synced_revision,
  }));
}

export async function loadDraftNote(meetingId: string): Promise<MeetingNote | null> {
  const row = await (
    await db()
  ).getFirstAsync<{
    id: string;
    at_seconds: number;
    text: string;
  }>(
    'SELECT id, at_seconds, text FROM meeting_notes WHERE meeting_id = ? AND finalized = 0 ORDER BY rowid DESC LIMIT 1',
    meetingId,
  );
  return row ? { id: row.id, meetingId, atSeconds: row.at_seconds, text: row.text } : null;
}

export function saveNote(note: MeetingNote): Promise<void> {
  const previous = noteWrites.get(note.id) ?? Promise.resolve();
  const write = previous
    .catch(() => undefined)
    .then(async () => {
      await (
        await db()
      ).runAsync(
        'INSERT INTO meeting_notes (id, meeting_id, at_seconds, text, revision, finalized) VALUES (?, ?, ?, ?, 1, 0) ON CONFLICT(id) DO UPDATE SET text = excluded.text, at_seconds = excluded.at_seconds, revision = meeting_notes.revision + 1, finalized = 0',
        note.id,
        note.meetingId,
        note.atSeconds,
        note.text,
      );
    });
  noteWrites.set(note.id, write);
  const clear = () => {
    if (noteWrites.get(note.id) === write) noteWrites.delete(note.id);
  };
  void write.then(clear, clear);
  return write;
}

export async function finalizeNote(id: string, text: string): Promise<boolean> {
  await (noteWrites.get(id) ?? Promise.resolve());
  const result = await (
    await db()
  ).runAsync(
    'UPDATE meeting_notes SET finalized = 1, revision = revision + 1 WHERE id = ? AND text = ? AND finalized = 0',
    id,
    text,
  );
  return result.changes > 0;
}

export async function pendingMeetings(
  serverId: string,
): Promise<(LiveMeeting & { ownerToken: string })[]> {
  const rows = await (
    await db()
  ).getAllAsync<{
    id: string;
    session_id: string;
    engine: STTEngineId | 'attendee';
    started_at: number;
    ended_at: number | null;
    state: MeetingRecord['state'];
    transcript: string;
    title: string | null;
    expected_participants: number | null;
    speaker_turns: string;
    timed_words: string;
    speaker_names: string;
    speaker_corrections: string;
    speaker_merges: string;
    capture_status: NonNullable<MeetingRecord['captureStatus']>;
    owner_token: string;
    revision: number;
  }>(
    'SELECT * FROM meetings WHERE server_id = ? AND owner_token IS NOT NULL AND revision > synced_revision ORDER BY started_at',
    serverId,
  );
  return rows.map((row) => ({
    id: row.id,
    sessionId: row.session_id,
    engine: row.engine,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    state: row.state,
    transcript: row.transcript,
    title: row.title,
    expectedParticipants: row.expected_participants,
    speakerTurns: JSON.parse(row.speaker_turns) as SpeakerTurn[],
    timedWords: JSON.parse(row.timed_words) as TimedWord[],
    speakerNames: JSON.parse(row.speaker_names) as Record<string, string>,
    speakerCorrections: JSON.parse(row.speaker_corrections) as SpeakerCorrection[],
    speakerMerges: JSON.parse(row.speaker_merges) as Record<string, number>,
    captureStatus: row.capture_status,
    ownerToken: row.owner_token,
    revision: row.revision,
  }));
}

export async function pendingNotes(
  serverId: string,
): Promise<{ sessionId: string; note: LiveMeetingNote }[]> {
  const rows = await (
    await db()
  ).getAllAsync<{
    id: string;
    meeting_id: string;
    session_id: string;
    at_seconds: number;
    text: string;
    revision: number;
  }>(
    'SELECT n.*, m.session_id FROM meeting_notes n JOIN meetings m ON m.id = n.meeting_id WHERE m.server_id = ? AND n.finalized = 1 AND n.revision > n.synced_revision ORDER BY m.started_at, n.at_seconds',
    serverId,
  );
  return rows.map((row) => ({
    sessionId: row.session_id,
    note: {
      id: row.id,
      meetingId: row.meeting_id,
      atSeconds: row.at_seconds,
      text: row.text,
      revision: row.revision,
    },
  }));
}

export async function acknowledgeMeeting(
  serverId: string,
  id: string,
  revision: number,
): Promise<void> {
  await (
    await db()
  ).runAsync(
    'UPDATE meetings SET synced_revision = MAX(synced_revision, ?) WHERE server_id = ? AND id = ? AND revision >= ?',
    revision,
    serverId,
    id,
    revision,
  );
}

export interface MeetingUploadFailure {
  revision: number;
  status: number;
  serverFinalized: boolean;
}

/** Keep rejected revisions across relaunch without storing response bodies or credentials. */
export async function meetingUploadFailure(
  serverId: string,
  meetingId: string,
): Promise<MeetingUploadFailure | null> {
  const row = await (
    await db()
  ).getFirstAsync<{
    revision: number;
    status: number;
    server_finalized: number;
  }>(
    'SELECT revision, status, server_finalized FROM meeting_upload_failures WHERE server_id = ? AND meeting_id = ?',
    serverId,
    meetingId,
  );
  return row
    ? { revision: row.revision, status: row.status, serverFinalized: row.server_finalized === 1 }
    : null;
}

export async function saveMeetingUploadFailure(
  serverId: string,
  meetingId: string,
  failure: MeetingUploadFailure,
): Promise<void> {
  await (
    await db()
  ).runAsync(
    'INSERT INTO meeting_upload_failures (server_id, meeting_id, revision, status, server_finalized) VALUES (?, ?, ?, ?, ?) ON CONFLICT(server_id, meeting_id) DO UPDATE SET revision=excluded.revision, status=excluded.status, server_finalized=MAX(meeting_upload_failures.server_finalized, excluded.server_finalized)',
    serverId,
    meetingId,
    failure.revision,
    failure.status,
    failure.serverFinalized ? 1 : 0,
  );
}

export async function clearMeetingUploadFailure(
  serverId: string,
  meetingId: string,
): Promise<void> {
  await (
    await db()
  ).runAsync(
    'DELETE FROM meeting_upload_failures WHERE server_id = ? AND meeting_id = ?',
    serverId,
    meetingId,
  );
}

export async function acknowledgeNote(
  serverId: string,
  id: string,
  revision: number,
): Promise<void> {
  await (
    await db()
  ).runAsync(
    'UPDATE meeting_notes SET synced_revision = MAX(synced_revision, ?) WHERE id = ? AND revision >= ? AND EXISTS (SELECT 1 FROM meetings m WHERE m.id = meeting_notes.meeting_id AND m.server_id = ?)',
    revision,
    id,
    revision,
    serverId,
  );
}

export async function getSyncCursor(serverId: string, sessionId: string): Promise<number> {
  const row = await (
    await db()
  ).getFirstAsync<{ cursor: number }>(
    'SELECT cursor FROM meeting_sync_cursors WHERE server_id = ? AND session_id = ?',
    serverId,
    sessionId,
  );
  return row?.cursor ?? 0;
}

export async function hasPendingMeetingSync(serverId: string, sessionId: string): Promise<boolean> {
  const row = await (
    await db()
  ).getFirstAsync<{ pending: number }>(
    `SELECT EXISTS(
      SELECT 1 FROM meetings WHERE server_id = ? AND session_id = ? AND owner_token IS NOT NULL AND revision > synced_revision
      UNION ALL
      SELECT 1 FROM meeting_notes n JOIN meetings m ON m.id = n.meeting_id
        WHERE m.server_id = ? AND m.session_id = ? AND n.finalized = 1 AND n.revision > n.synced_revision
    ) AS pending`,
    serverId,
    sessionId,
    serverId,
    sessionId,
  );
  return row?.pending === 1;
}

async function removeMeetingRows(
  connection: SQLite.SQLiteDatabase,
  id: string,
  serverId: string | null,
): Promise<void> {
  const owned = await connection.getFirstAsync<{ id: string; owner_token?: string | null }>(
    serverId === null
      ? 'SELECT id, owner_token FROM meetings WHERE id = ?'
      : 'SELECT id, owner_token FROM meetings WHERE id = ? AND server_id = ?',
    ...(serverId === null ? [id] : [id, serverId]),
  );
  if (!owned) {
    // A note written after the meeting went is an orphan the server keeps refusing.
    await connection.runAsync(
      'DELETE FROM meeting_notes WHERE meeting_id = ? AND NOT EXISTS (SELECT 1 FROM meetings WHERE id = ?)',
      id,
      id,
    );
    return;
  }
  if (owned.owner_token) await liveMeetingSTT?.discardMeetingData?.(id);
  await connection.runAsync('DELETE FROM meeting_notes WHERE meeting_id = ?', id);
  await connection.runAsync('DELETE FROM meeting_audio_recovery WHERE meeting_id = ?', id);
  await connection.runAsync('DELETE FROM meeting_upload_failures WHERE meeting_id = ?', id);
  await connection.runAsync('DELETE FROM meetings WHERE id = ?', id);
}

/**
 * Deletes a meeting with its notes and drafts from this device. Nothing is left to sync,
 * so a discarded meeting is not uploaded again.
 */
export async function deleteMeeting(id: string, serverId: string | null = null): Promise<void> {
  const connection = await db();
  // With a server, only that server's copy goes; a same-id meeting elsewhere stays.
  await connection.withTransactionAsync(() => removeMeetingRows(connection, id, serverId));
}

export async function importChanges(
  serverId: string,
  sessionId: string,
  cursor: number,
  meetings: LiveMeeting[],
  notes: LiveMeetingNote[],
  deletedMeetingIds: readonly string[] = [],
): Promise<void> {
  const connection = await db();
  await connection.withTransactionAsync(async () => {
    // Discarded on another device: only this server's copy goes, never a same-id local one.
    for (const id of deletedMeetingIds) await removeMeetingRows(connection, id, serverId);
    for (const meeting of meetings) {
      await connection.runAsync(
        `INSERT INTO meetings
        (id, session_id, server_id, engine, started_at, last_active_at, ended_at, state, transcript, title, capture_status, expected_participants, speaker_turns, timed_words, speaker_names, speaker_corrections, speaker_merges, revision, synced_revision, is_remote)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT(id) DO UPDATE SET ended_at=excluded.ended_at, state=excluded.state,
          transcript=excluded.transcript, title=excluded.title, capture_status=excluded.capture_status,
          expected_participants=excluded.expected_participants, speaker_turns=excluded.speaker_turns,
          timed_words=excluded.timed_words,
          speaker_names=excluded.speaker_names, speaker_corrections=excluded.speaker_corrections,
          speaker_merges=excluded.speaker_merges,
          revision=excluded.revision, synced_revision=excluded.revision
        WHERE meetings.server_id = excluded.server_id AND meetings.owner_token IS NULL AND
          (meetings.revision < excluded.revision OR
           (meetings.revision = excluded.revision AND meetings.state != 'ended' AND excluded.state = 'ended'))`,
        meeting.id,
        sessionId,
        serverId,
        meeting.engine,
        meeting.startedAt,
        meeting.endedAt ?? meeting.startedAt,
        meeting.endedAt,
        meeting.state,
        meeting.transcript,
        meeting.title ?? null,
        meeting.captureStatus,
        meeting.expectedParticipants ?? null,
        JSON.stringify(meeting.speakerTurns ?? []),
        JSON.stringify(meeting.timedWords ?? []),
        JSON.stringify(meeting.speakerNames ?? {}),
        JSON.stringify(meeting.speakerCorrections ?? []),
        JSON.stringify(meeting.speakerMerges ?? {}),
        meeting.revision,
        meeting.revision,
      );
      const existing = await connection.getFirstAsync<{ server_id: string | null }>(
        'SELECT server_id FROM meetings WHERE id = ?',
        meeting.id,
      );
      if (existing?.server_id !== serverId)
        throw new Error('Meeting ID belongs to another server.');
    }
    for (const note of notes) {
      await connection.runAsync(
        `INSERT INTO meeting_notes (id, meeting_id, at_seconds, text, revision, synced_revision, finalized)
        VALUES (?, ?, ?, ?, ?, ?, 1) ON CONFLICT(id) DO UPDATE SET text=excluded.text,
        at_seconds=excluded.at_seconds, revision=excluded.revision, synced_revision=excluded.revision
        WHERE meeting_notes.meeting_id = excluded.meeting_id AND meeting_notes.revision <= meeting_notes.synced_revision AND meeting_notes.revision < excluded.revision`,
        note.id,
        note.meetingId,
        note.atSeconds,
        note.text,
        note.revision,
        note.revision,
      );
      const existing = await connection.getFirstAsync<{ meeting_id: string }>(
        'SELECT meeting_id FROM meeting_notes WHERE id = ?',
        note.id,
      );
      if (existing?.meeting_id !== note.meetingId)
        throw new Error('Note ID belongs to another meeting.');
    }
    await connection.runAsync(
      'INSERT INTO meeting_sync_cursors (server_id, session_id, cursor) VALUES (?, ?, ?) ON CONFLICT(server_id, session_id) DO UPDATE SET cursor = MAX(cursor, excluded.cursor)',
      serverId,
      sessionId,
      cursor,
    );
  });
}
