import { NativeModules, Platform } from 'react-native';
import { File } from 'expo-file-system';
import { exportSessionSwitchTimings } from '@verity/mobile';
import { exportGestureDiagnostics } from './gestureDiagnostics';
import { exportRuntimeDiagnostics } from './runtimeDiagnostics';

type CPUCapture = {
  recording: boolean;
  captureId: string;
  startedAt: number;
  startedMonotonicUs: number;
  stoppedMonotonicUs: number;
  stoppedAt: number;
  reason: string;
  error: string;
  ready: boolean;
};
type Profiler = {
  status(): Promise<{ supported: boolean; capture: CPUCapture }>;
  jsThreadId(): string;
  start(jsThreadId: string): Promise<CPUCapture>;
  stop(): Promise<CPUCapture>;
  exportCapture(context: string): Promise<string>;
};

/**
 * The Hermes sampler is built into staging apps only (plugins/withCPUProfiling.js);
 * production apps never have it, so everything here is a no-op there.
 */
function profiler(): Profiler | undefined {
  return Platform.OS === 'ios'
    ? (NativeModules.VerityCPUProfiler as Profiler | undefined)
    : undefined;
}

export async function cpuProfilingStatus() {
  return profiler()?.status() ?? { supported: false, capture: null };
}

export async function startCPUProfiling() {
  const native = profiler();
  if (!native) throw new Error('CPU profiling is only available in staging apps.');
  return native.start(native.jsThreadId());
}

export async function stopCPUProfiling() {
  const native = profiler();
  if (!native) throw new Error('CPU profiling is unavailable.');
  return native.stop();
}

/** A short CPU profile with the interaction context around it, as parsed JSON. */
/** Larger profiles are left out of the report; ten seconds usually stay well below. */
export const MAX_PROFILE_CHARS = 4_000_000;

export interface CPUProfileCapture {
  capturedAt: string;
  durationMs: number;
  profile: unknown;
}

/**
 * Samples the JavaScript thread for `durationMs`, then reads the exported file
 * back so it can travel inside the support report. Resolves null when this
 * build has no sampler.
 */
export async function captureCPUProfile(
  durationMs: number,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<CPUProfileCapture | null> {
  const native = profiler();
  if (!native || !(await native.status()).supported) return null;
  const startedAt = Date.now();
  await native.start(native.jsThreadId());
  try {
    await wait(durationMs);
  } catch (error) {
    // The original failure is the one worth reporting, not a failed stop.
    await native.stop().catch(() => undefined);
    throw error;
  }
  await native.stop();
  const context = JSON.stringify({
    exportedAt: Date.now(),
    clock:
      'Native and interaction wall times are Unix milliseconds; Hermes sample timestamps are monotonic microseconds. Hermes V1 uses CLOCK_UPTIME_RAW; align via recording.startedAt and startedMonotonicUs.',
    switches: exportSessionSwitchTimings(),
    gestures: exportGestureDiagnostics(),
    runtime: exportRuntimeDiagnostics(),
  });
  const uri = await native.exportCapture(context);
  const file = new File(uri);
  // A report also goes to Verity as an attachment; a profile too large for it
  // keeps only its size. Checked before reading, so a device that is already
  // struggling is not made to load it into memory.
  let profile: unknown;
  try {
    const bytes = typeof file.size === 'number' ? file.size : 0;
    const text = bytes > MAX_PROFILE_CHARS ? null : await file.text();
    if (text === null) profile = { omitted: 'too large', bytes };
    else if (text.length > MAX_PROFILE_CHARS)
      profile = { omitted: 'too large', characters: text.length };
    else {
      try {
        profile = JSON.parse(text);
      } catch {
        profile = { omitted: 'unreadable', characters: text.length };
      }
    }
  } finally {
    // The profile travels inside the report; the cache copy is not needed again.
    try {
      file.delete();
    } catch {
      // Left for the system to clear with the cache.
    }
  }
  return { capturedAt: new Date(startedAt).toISOString(), durationMs, profile };
}
