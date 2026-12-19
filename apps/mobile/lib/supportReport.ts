import type { VerityClient } from '@verity/mobile';
import * as Application from 'expo-application';
import { Platform } from 'react-native';

import { runningReleaseVersion } from './buildInfo';
import { lastConnectionCheck, type ConnectionCheck } from './connectionCheck';
import { readLastCrash, type CrashRecord } from './lastCrash';
import { exportAppDiagnostics } from './updateDiagnostics';
import { finishWatching, takeFinishedRecording, type WatchedRecording } from './watching';

/**
 * Ends a running window, or hands over the one that ended by itself. The
 * report screen calls this once per visit and keeps the result, so building
 * the report again (retry, the role arriving late) never loses it.
 */
export async function takeWatchedRecording(): Promise<WatchedRecording | null> {
  // Also joins a window that is closing right now, which getWatching() no
  // longer shows; its recording is only ready once the export has finished.
  const ended = await finishWatching();
  const finished = takeFinishedRecording();
  return ended ?? finished;
}

export const SUPPORT_REPORT_FORMAT = 'verity.support-report/1';
/** Characters; base64 adds a third, which still fits a Verity attachment. */
export const MAX_REPORT_CHARS = 12_000_000;

/** One line of "What's in it". A missing part is left out, not shown empty. */
export interface ReportLine {
  id: 'app' | 'connection' | 'watched' | 'appError' | 'server';
  value: string;
}

export interface SupportReport {
  lines: ReportLine[];
  /** The full report as it leaves the phone: shown, shared and attached as is. */
  text: string;
}

export interface SupportReportDeps {
  now?: () => number;
  appVersion?: () => string;
  os?: () => string;
  appDiagnostics?: () => Promise<string>;
  crash?: () => CrashRecord | null;
  connection?: () => ConnectionCheck | null;
  /** How long the server snapshot may take before the report goes without it. */
  serverTimeoutMs?: number;
}

function osName(): string {
  return Platform.OS === 'ios' ? `iOS ${String(Platform.Version)}` : Platform.OS;
}

function connectionLine(check: ConnectionCheck | null): string {
  if (check === null) return 'Not checked';
  if (check.ok) {
    if (check.route === 'relay' && check.detail !== null) return 'Reachable only through the relay';
    return check.latencyMs === null ? 'Reachable' : `Reachable, ${check.latencyMs} ms`;
  }
  const relay = check.hops.find((hop) => hop.id === 'relay');
  return relay?.state === 'failed' ? 'Internet relay not reachable' : 'Server did not answer';
}

function minutes(recording: WatchedRecording): string {
  const value = Math.max(1, Math.round((recording.endedAt - recording.startedAt) / 60_000));
  return value === 1 ? '1 minute' : `${value} minutes`;
}

function when(iso: string, now: number): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const today = new Date(now);
  const yesterday = new Date(now - 86_400_000);
  if (date.toDateString() === today.toDateString()) return `Today, ${time}`;
  if (date.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`;
  return `${date.toLocaleDateString()}, ${time}`;
}

function parsed(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * Collects what is already on the phone and, for administrators, a server
 * snapshot, into one report. Nothing is sent: the screen shows it and the
 * person decides where it goes. `recording` is what a "Verity is watching"
 * window left, taken with {@link takeWatchedRecording}.
 */
export async function buildSupportReport(
  client: VerityClient,
  { administrator, recording }: { administrator: boolean; recording: WatchedRecording | null },
  deps: SupportReportDeps = {},
): Promise<SupportReport> {
  const now = (deps.now ?? Date.now)();
  const appDiagnostics =
    recording?.appDiagnostics ??
    (await (deps.appDiagnostics ?? exportAppDiagnostics)().catch(() => null));
  const crash = (deps.crash ?? readLastCrash)();
  const connection = (deps.connection ?? lastConnectionCheck)();
  let server: { version: string; report: unknown } | { unavailable: true } | null = null;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  if (administrator) {
    try {
      // A hanging server is a common reason to be here; the report must not wait on it.
      const { report, text } = await Promise.race([
        client.monitoring.report(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('timed out')),
            deps.serverTimeoutMs ?? 10_000,
          );
        }),
      ]);
      server = { version: report.server.version, report: parsed(text) };
    } catch {
      server = { unavailable: true };
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }
  const appVersion = (
    deps.appVersion ?? (() => runningReleaseVersion(Application.nativeApplicationVersion))
  )();
  const os = (deps.os ?? osName)();
  const report = {
    format: SUPPORT_REPORT_FORMAT,
    createdAt: new Date(now).toISOString(),
    app: { version: appVersion, os, diagnostics: parsed(appDiagnostics) },
    connection,
    watched:
      recording === null
        ? null
        : {
            startedAt: new Date(recording.startedAt).toISOString(),
            endedAt: new Date(recording.endedAt).toISOString(),
            server: recording.server,
          },
    appError: crash,
    cpuProfile: recording?.cpuProfile ?? null,
    server,
  };
  const lines: ReportLine[] = [
    { id: 'app', value: `${appVersion} on ${os}` },
    { id: 'connection', value: connectionLine(connection) },
  ];
  if (recording !== null) lines.push({ id: 'watched', value: minutes(recording) });
  if (crash !== null) lines.push({ id: 'appError', value: when(crash.at, now) });
  if (server !== null)
    lines.push({
      id: 'server',
      value: 'unavailable' in server ? 'Could not be read' : `Version ${server.version}`,
    });
  let text = JSON.stringify(report, null, 2);
  // Indentation can multiply a deep CPU profile; the report must still fit
  // a Verity attachment, so the profile gives way first.
  if (text.length > MAX_REPORT_CHARS && report.cpuProfile !== null) {
    text = JSON.stringify(
      { ...report, cpuProfile: { omitted: 'too large', characters: text.length } },
      null,
      2,
    );
  }
  return { lines, text };
}
