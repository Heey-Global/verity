import AsyncStorage from '@react-native-async-storage/async-storage';
import type { VerityClient } from '@verity/mobile';
import { useSyncExternalStore } from 'react';

import { captureCPUProfile, type CPUProfileCapture } from './cpuProfiling';
import { setGestureDiagnosticsEnabled } from './gestureDiagnostics';
import { subscribeRuntimeStall } from './runtimeDiagnostics';
import { exportAppDiagnostics } from './updateDiagnostics';

/**
 * "Verity is watching": the only time Verity records more than its normal logs.
 * A person starts it for a problem that shows up only now and then. For up to
 * an hour the app samples its responsiveness and gestures, the server counts
 * requests (administrators only), and a staging app takes one short CPU
 * profile when it measures a hang. It ends by itself; what it recorded is
 * kept for the support report before the recorders are switched off, because
 * switching them off discards their data.
 */

export const WATCH_MINUTES = 60;
const CPU_PROFILE_MS = 10_000;
export const SERVER_START_TIMEOUT_MS = 10_000;
const STORAGE_KEY = 'verity.watching.v1';

export interface WatchingState {
  startedAt: number;
  until: number;
  /** Whether the server accepted its own recording window. */
  server: boolean;
  /** The server the window was started on; only that one is asked to stop it. */
  serverUrl?: string | null;
}

/** What a finished window recorded, kept until the next report or window. */
export interface WatchedRecording {
  startedAt: number;
  endedAt: number;
  server: boolean;
  appDiagnostics: string | null;
  cpuProfile: CPUProfileCapture | null;
}

/**
 * How the module reaches the server at the moment a window ends — which may be
 * an hour after it started, after a restart or a server switch.
 */
export interface WatchingConnection {
  url: () => string | null;
  client: () => VerityClient | null;
}

let connection: WatchingConnection = { url: () => null, client: () => null };
let state: WatchingState | null = null;
let finished: WatchedRecording | null = null;
let cpuProfile: CPUProfileCapture | null = null;
let profiling = false;
/** Bumped by every start and end, so late work cannot land in another window. */
let generation = 0;
let starting: Promise<WatchingState> | null = null;
let ending: Promise<WatchedRecording | null> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let detachStall: (() => void) | undefined;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Called once by the root layout, before a window is resumed. */
export function connectWatching(next: WatchingConnection): void {
  connection = next;
}

export function getWatching(): WatchingState | null {
  return state;
}

function subscribeWatching(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWatching(): WatchingState | null {
  return useSyncExternalStore(subscribeWatching, getWatching, getWatching);
}

/** The recording of the window that ended last, if no report took it yet. */
export function finishedRecording(): WatchedRecording | null {
  return finished;
}

function onStall(): void {
  if (state === null || cpuProfile !== null || profiling) return;
  profiling = true;
  const window = generation;
  void captureCPUProfile(CPU_PROFILE_MS)
    .then((capture) => {
      // A capture that outlived its window belongs to nobody.
      if (window === generation && state !== null) cpuProfile = capture;
    })
    .catch(() => undefined)
    .finally(() => {
      profiling = false;
    });
}

function arm(next: WatchingState, now: number): void {
  generation++;
  state = next;
  setGestureDiagnosticsEnabled(true);
  detachStall?.();
  detachStall = subscribeRuntimeStall(onStall);
  if (timer !== undefined) clearTimeout(timer);
  timer = setTimeout(() => void end('timer'), Math.max(0, next.until - now));
  notify();
}

/** The client for the window's own server, or null after a server switch. */
function windowClient(current: WatchingState): VerityClient | null {
  if (current.serverUrl == null || connection.url() !== current.serverUrl) return null;
  return connection.client();
}

async function close(current: WatchingState, cancel: boolean): Promise<WatchedRecording | null> {
  // Taken before the first await, so the timer, the report and Cancel cannot
  // end the same window twice or bring it back.
  generation++;
  const closing = generation;
  state = null;
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  detachStall?.();
  detachStall = undefined;
  const profile = cpuProfile;
  cpuProfile = null;
  let appDiagnostics: string | null = null;
  if (!cancel) {
    try {
      appDiagnostics = await exportAppDiagnostics();
    } catch {
      appDiagnostics = null;
    }
  }
  // A window started while this one was being exported owns the recorders,
  // the stored state and the server window from here on.
  // A start still waiting for the server counts too: it has already asked
  // for the new server window, which a stop now would end.
  const replaced = () => generation !== closing || starting !== null;
  // Only now: switching the recorders off discards what they hold.
  if (!replaced()) setGestureDiagnosticsEnabled(false);
  const recording: WatchedRecording = {
    startedAt: current.startedAt,
    endedAt: Math.min(Date.now(), current.until),
    server: current.server,
    appDiagnostics,
    cpuProfile: profile,
  };
  if (!replaced()) finished = cancel ? null : recording;
  notify();
  if (!replaced()) await AsyncStorage.removeItem(STORAGE_KEY).catch(() => undefined);
  // The server window also ends by itself; stopping it early only saves load.
  // A newer window has its own on the same server, so it is left running.
  const client =
    current.server && Date.now() < current.until && !replaced() ? windowClient(current) : null;
  // Not awaited: a server that stopped answering must not hold back the report.
  if (client !== null) void client.monitoring.stopDetailMode().catch(() => undefined);
  return cancel ? null : recording;
}

/** Who is ending the window: its own timer, a report, or the person's Cancel. */
type EndReason = 'timer' | 'report' | 'cancel';
let endingReason: EndReason | null = null;

function end(reason: EndReason): Promise<WatchedRecording | null> {
  if (ending !== null) {
    // Cancel while the timer is closing: the person still discards it. Cancel
    // while a report is taking the window: the report keeps it.
    if (reason === 'cancel' && endingReason === 'timer') {
      const closing = generation;
      return ending.then(() => {
        if (generation === closing) finished = null;
        return null;
      });
    }
    return ending;
  }
  const current = state;
  if (current === null) return Promise.resolve(null);
  endingReason = reason;
  ending = close(current, reason === 'cancel').finally(() => {
    ending = null;
    endingReason = null;
  });
  return ending;
}

/** Starts watching; the server part only for administrators. */
export function startWatching(
  client: VerityClient,
  { administrator }: { administrator: boolean },
  now: () => number = Date.now,
): Promise<WatchingState> {
  if (state !== null) return Promise.resolve(state);
  // A second tap while the server is asked joins the first start.
  starting ??= (async () => {
    const startedAt = now();
    let server = false;
    if (administrator) {
      // An unreachable server is a common reason to watch; the app's own
      // recording starts anyway, just without the server's window.
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          client.monitoring.startDetailMode(WATCH_MINUTES),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error('timed out')), SERVER_START_TIMEOUT_MS);
          }),
        ]);
        server = true;
      } catch {
        server = false;
      } finally {
        if (timeout !== undefined) clearTimeout(timeout);
      }
    }
    finished = null;
    cpuProfile = null;
    const next: WatchingState = {
      startedAt,
      until: startedAt + WATCH_MINUTES * 60_000,
      server,
      serverUrl: connection.url(),
    };
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => undefined);
    arm(next, startedAt);
    return next;
  })().finally(() => {
    starting = null;
  });
  return starting;
}

/** Ends watching early and keeps what it recorded for the report. */
export function finishWatching(): Promise<WatchedRecording | null> {
  return end('report');
}

/** Ends watching early and throws away what it recorded. */
export async function cancelWatching(): Promise<void> {
  await end('cancel');
}

/**
 * A report screen that took a recording but did not use it gives it back,
 * unless a newer window or recording has taken its place.
 */
export function returnFinishedRecording(recording: WatchedRecording): void {
  if (state !== null || starting !== null || finished !== null) return;
  finished = recording;
}

/** The report took the recording; the next report starts fresh. */
export function takeFinishedRecording(): WatchedRecording | null {
  const taken = finished;
  finished = null;
  return taken;
}

/**
 * After an app restart: continue a window that has not ended yet. The app's
 * own samples from before the restart are gone with the process; the server
 * keeps counting on its side.
 */
export async function resumeWatching(now: () => number = Date.now): Promise<void> {
  if (state !== null) return;
  let stored: WatchingState | null = null;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      typeof (parsed as WatchingState).startedAt === 'number' &&
      typeof (parsed as WatchingState).until === 'number' &&
      typeof (parsed as WatchingState).server === 'boolean'
    )
      stored = parsed as WatchingState;
  } catch {
    stored = null;
  }
  if (stored === null || state !== null) return;
  if (stored.until <= now()) {
    await AsyncStorage.removeItem(STORAGE_KEY).catch(() => undefined);
    return;
  }
  arm(stored, now());
}

/**
 * Removes what the connection recorders of earlier app versions left behind:
 * up to a few megabytes per server of session hashes, installation
 * fingerprints and return-path records that no screen shows any more.
 */
const RETIRED_DIAGNOSTIC_PREFIXES = [
  'verity.connectionRecording.v1.',
  'verity.connectionRecording.hold.v1.',
  'verity.selectedConnectionTest.v1.',
  'verity.selectedConnectionTest.hold.v1.',
  'verity.connectionDiagnosticReports.v1.',
] as const;

export async function purgeRetiredDiagnostics(): Promise<void> {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const retired = keys.filter((key) =>
      RETIRED_DIAGNOSTIC_PREFIXES.some((prefix) => key.startsWith(prefix)),
    );
    if (retired.length > 0) await AsyncStorage.multiRemove(retired);
  } catch {
    // Tried again at the next start.
  }
}

/** Test seam. */
export function resetWatching(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  detachStall?.();
  detachStall = undefined;
  generation++;
  state = null;
  finished = null;
  cpuProfile = null;
  profiling = false;
  starting = null;
  ending = null;
  endingReason = null;
  connection = { url: () => null, client: () => null };
  setGestureDiagnosticsEnabled(false);
}
