/**
 * The last JavaScript error that stopped the app, kept on this device.
 *
 * A fatal JavaScript error aborts a release build, and the iOS crash report
 * that follows names only React Native's own frames: the message and the
 * JavaScript stack are gone. Writing them down before the abort is the only
 * way to learn where such a crash came from. The write is synchronous because
 * the native abort follows the error handler without waiting for anything.
 *
 * Errors the root error boundary catches do not stop the app; they are kept
 * as well, already marked as seen, since the boundary shows them itself.
 */
import { File, Paths } from 'expo-file-system';
import * as Application from 'expo-application';
import { Platform, Share } from 'react-native';
import { runningReleaseVersion } from './buildInfo';

const FILE_NAME = 'verity-last-crash.json';
const MAX_MESSAGE = 2_000;
const MAX_STACK = 8_000;

export type CrashSource = 'fatal' | 'render';

export type CrashRecord = {
  readonly version: 1;
  readonly at: string;
  readonly release: string;
  readonly route: string | null;
  readonly source: CrashSource;
  readonly name: string;
  readonly message: string;
  readonly stack: string | null;
  readonly componentStack: string | null;
  readonly seen: boolean;
};

type GlobalErrorHandler = (error: unknown, isFatal?: boolean) => void;
type GlobalErrorUtils = {
  getGlobalHandler(): GlobalErrorHandler;
  setGlobalHandler(handler: GlobalErrorHandler): void;
};

let route: string | null = null;
let installed = false;

/**
 * The route shown when the error happens. The record stays on the device (and
 * in its backups); it leaves only when the user shares it.
 */
export function setLastCrashRoute(path: string): void {
  route = path;
}

function crashFile(): File | null {
  // The browser has no native abort and no document directory to write to.
  if (Platform.OS === 'web') return null;
  return new File(Paths.document, FILE_NAME);
}

function clip(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

/** Reads a value that may throw (a getter, `toString`, the build info) without throwing. */
function safely<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/**
 * Never throws: it runs inside the global error handler and the root boundary,
 * where a second error would replace the one being reported.
 */
export function crashRecordFor(
  caught: unknown,
  source: CrashSource,
  componentStack: string | null = null,
): CrashRecord {
  const error = caught instanceof Error ? caught : null;
  const text = (read: () => unknown, limit: number): string | null =>
    safely(() => {
      const value = read();
      return typeof value === 'string' && value !== '' ? clip(value, limit) : null;
    }, null);
  return {
    version: 1,
    at: new Date().toISOString(),
    release: safely(() => runningReleaseVersion(Application.nativeApplicationVersion), 'unknown'),
    route,
    source,
    name: (error ? text(() => error.name, 200) : null) ?? typeof caught,
    message:
      text(() => (error ? error.message : String(caught)), MAX_MESSAGE) ?? '(no readable message)',
    stack: error ? text(() => error.stack, MAX_STACK) : null,
    componentStack: text(() => componentStack?.trim(), MAX_STACK),
    // A caught render error is on screen already; only a fatal one needs a notice.
    seen: source === 'render',
  };
}

/** Never throws: a failing write must not replace the error being reported. */
export function saveCrash(record: CrashRecord): void {
  try {
    crashFile()?.write(JSON.stringify(record));
  } catch {
    // Nothing better to do while the app is going down.
  }
}

/**
 * Keep an error the root boundary caught, unless the previous launch's fatal
 * crash has not been announced yet: that one is the harder to find again.
 */
export function saveCaughtCrash(record: CrashRecord): void {
  const previous = readLastCrash();
  if (previous !== null && previous.source === 'fatal' && !previous.seen) return;
  saveCrash(record);
}

function parse(raw: string): CrashRecord | null {
  try {
    const value = JSON.parse(raw) as Partial<Record<keyof CrashRecord, unknown>> | null;
    if (value === null || typeof value !== 'object' || value.version !== 1) return null;
    const text = (field: unknown) => typeof field === 'string';
    const optional = (field: unknown) => field === null || typeof field === 'string';
    if (
      !text(value.at) ||
      !text(value.release) ||
      !text(value.name) ||
      !text(value.message) ||
      (value.source !== 'fatal' && value.source !== 'render') ||
      typeof value.seen !== 'boolean' ||
      !optional(value.route) ||
      !optional(value.stack) ||
      !optional(value.componentStack)
    ) {
      return null;
    }
    return value as CrashRecord;
  } catch {
    return null;
  }
}

export function readLastCrash(): CrashRecord | null {
  try {
    const file = crashFile();
    if (file === null || !file.exists) return null;
    return parse(file.textSync());
  } catch {
    return null;
  }
}

/**
 * Record fatal JavaScript errors before React Native's own handler aborts the
 * app. Non-fatal errors pass straight through.
 */
export function installFatalErrorCapture(): void {
  if (installed) return;
  const utils = (globalThis as { ErrorUtils?: GlobalErrorUtils }).ErrorUtils;
  if (!utils) return;
  installed = true;
  const previous = utils.getGlobalHandler();
  utils.setGlobalHandler((error: unknown, isFatal?: boolean) => {
    if (isFatal) saveCrash(crashRecordFor(error, 'fatal'));
    previous(error, isFatal);
  });
}

export function describeCrash(record: CrashRecord): string {
  return [
    `Verity ${record.release} · ${Platform.OS} ${String(Platform.Version)}`,
    `${record.source === 'fatal' ? 'App stopped' : 'Screen failed'} at ${record.at}`,
    record.route ? `Route: ${record.route}` : null,
    `${record.name}: ${record.message}`,
    record.stack ? `\nStack:\n${record.stack}` : null,
    record.componentStack ? `\nComponents:\n${record.componentStack}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export async function shareCrash(record: CrashRecord): Promise<void> {
  await Share.share({ title: 'Verity crash details', message: describeCrash(record) });
}

/**
 * The fatal crash the previous launch ended with, once: reading it marks it
 * seen, so the next launch stays quiet. Diagnostics keeps showing it.
 */
export function takeUnseenCrash(): CrashRecord | null {
  const record = readLastCrash();
  if (record === null || record.seen) return null;
  // An unwritable flag shows the notice once more; that is harmless.
  saveCrash({ ...record, seen: true });
  return record;
}

/** For tests only. */
export function resetLastCrashForTests(): void {
  route = null;
  installed = false;
}
