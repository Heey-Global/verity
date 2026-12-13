// Expo/React-Native adapter for push notifications (ADR 0008). The runtime-agnostic
// core — payload parsing, category specs, response routing, and the offline outbox —
// lives in `@verity/mobile` (unit-tested there). This module is the thin native
// edge: it translates the category specs into `expo-notifications` calls, mints and
// registers this device's Expo push token, and wires OS notification responses into
// the core outbox. Everything is fail-safe: a deployment with push disabled skips
// the permission prompt and degrades to today's in-app behaviour.
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { MeetingPrompt } from './meetingPrompts';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import {
  DEFAULT_ACTION_IDENTIFIER,
  VerityApiError,
  PUSH_NOTIFICATION_CATEGORIES,
  createPushOutbox,
  createPushReplyPerformer,
  parsePushPayload,
  parseMeetingPush,
  parseServerUpdatePush,
  resolveMeetingPushResponse,
  parseQAPush,
  parseVulnerabilityPush,
  resolvePushResponse,
  type VerityClient,
  type PushCategorySpec,
  type PushOutbox,
  type PushOutboxEntry,
} from '@verity/mobile';
import { getAuthTokenId, getStoredAuthTokenId } from './authToken';

/** AsyncStorage key for the persistent reply outbox. */
const OUTBOX_STORAGE_KEY = 'verity.pushOutbox';

function normalizeServerKey(baseUrl: string | null): string {
  const raw = baseUrl?.trim() ?? '';
  try {
    const url = new URL(raw);
    url.hash = '';
    url.search = '';
    url.pathname = url.pathname.replace(/\/+$/, '');
    return url.toString().replace(/\/$/, '');
  } catch {
    return raw.replace(/\/+$/, '');
  }
}

/** The outcome of a registration attempt. Only `registered` means the server can
 *  now fan out to this device; every other value is a benign, expected skip. */
export type PushRegistrationResult =
  'registered' | 'push-disabled' | 'permission-denied' | 'no-device' | 'unsupported-platform';

type ExpoActions = Parameters<typeof Notifications.setNotificationCategoryAsync>[1];

/** Translate a runtime-neutral category spec into expo's action shape. A
 *  destructive approval (`authenticationRequired`) both foregrounds the app and
 *  forces a device unlock so it can never be granted silently from the lock screen
 *  (ADR 0008 §11); every other action runs in the background without a prompt. */
export function toExpoActions(spec: PushCategorySpec): ExpoActions {
  return spec.actions.map((action) => ({
    identifier: action.identifier,
    buttonTitle: action.buttonTitle,
    options: {
      opensAppToForeground: action.authenticationRequired === true || action.opensApp === true,
      isAuthenticationRequired: action.authenticationRequired === true,
      isDestructive: action.destructive === true,
    },
    ...(action.textInput
      ? {
          textInput: {
            submitButtonTitle: action.textInput.submitButtonTitle,
            placeholder: action.textInput.placeholder,
          },
        }
      : {}),
  }));
}

/** Register the app's notification categories (ADR 0008 §5) so the OS renders the
 *  quick-reply buttons for a push that names their `categoryId`. Idempotent. */
export async function registerPushCategories(): Promise<void> {
  await Promise.all(
    PUSH_NOTIFICATION_CATEGORIES.map((spec) =>
      Notifications.setNotificationCategoryAsync(spec.identifier, toExpoActions(spec)),
    ),
  );
}

async function ensureNotificationPermission(): Promise<boolean> {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) return false;
  const requested = await Notifications.requestPermissionsAsync();
  return requested.granted;
}

/**
 * Register this device's Expo push token so the server can notify it (ADR 0008
 * §4.1). Best-effort and fail-safe:
 *
 * - iOS only for v1 — the server rejects any other platform, so we don't prompt.
 * - Push disabled server-side (`/healthz` `pushEnabled=false`, or a 503 from the
 *   endpoint) → skip silently; no permission prompt.
 * - Not yet paired/unlocked (no auth-token id) → nothing to key on yet.
 * - Permission denied → skip; the app keeps working in-app.
 *
 * Call at launch once the bearer is loaded and again on token rotation.
 */
export async function ensurePushRegistration(
  client: VerityClient,
  baseUrl: string | null,
): Promise<PushRegistrationResult> {
  if (Platform.OS !== 'ios') return 'unsupported-platform';

  let pushEnabled = false;
  try {
    pushEnabled = (await client.getHealth()).pushEnabled === true;
  } catch {
    return 'push-disabled';
  }
  if (!pushEnabled) return 'push-disabled';

  // This device's OWN auth-token id — the push endpoint's `:id`, matched against
  // the bearer server-side. Absent until the operator has unlocked.
  const deviceId = getAuthTokenId(baseUrl) ?? (await getStoredAuthTokenId(baseUrl));
  if (deviceId === null) return 'no-device';

  // Categories must exist before the first actionable push arrives; registering
  // them here (not gated on permission) keeps them current across app updates.
  await registerPushCategories();

  if (!(await ensureNotificationPermission())) return 'permission-denied';

  let expoToken: string;
  try {
    // projectId is auto-discovered from app.config `extra.eas.projectId`.
    expoToken = (await Notifications.getExpoPushTokenAsync()).data;
  } catch {
    // A missing APNs entitlement / simulator has no token — treat as unavailable.
    return 'permission-denied';
  }

  try {
    await client.registerPushToken(deviceId, { expoToken, platform: 'ios' });
  } catch (error) {
    if (error instanceof VerityApiError) {
      // The deployment turned push off between /healthz and here — degrade quietly.
      if (error.status === 503) return 'push-disabled';
      // The in-memory bearer isn't loaded yet (a biometric-unlock launch can mount
      // this before the token is rehydrated): report a benign skip so the caller
      // retries on the next foreground rather than treating it as a hard failure.
      if (error.status === 401 || error.status === 403) return 'no-device';
    }
    throw error;
  }
  return 'registered';
}

/** Build the reply outbox for a client, backed by AsyncStorage so a lock-screen
 *  reply survives an app kill and flushes when the app next foregrounds. */
export function createPushOutboxForClient(
  client: VerityClient,
  baseUrl: string | null,
): PushOutbox {
  const initialDeviceId = getAuthTokenId(baseUrl);
  let resolvedStorageKey: Promise<string> | undefined;
  const storageKey = async (): Promise<string> => {
    resolvedStorageKey ??= (async () => {
      const deviceId = initialDeviceId ?? (await getStoredAuthTokenId(baseUrl));
      return `${OUTBOX_STORAGE_KEY}:${encodeURIComponent(normalizeServerKey(baseUrl))}:${deviceId ?? 'unpaired'}`;
    })();
    return resolvedStorageKey;
  };
  return createPushOutbox({
    storage: {
      load: async () => {
        try {
          const raw = await AsyncStorage.getItem(await storageKey());
          if (raw === null) return [];
          const parsed: unknown = JSON.parse(raw);
          return Array.isArray(parsed) ? (parsed as PushOutboxEntry[]) : [];
        } catch {
          return [];
        }
      },
      save: async (entries) => {
        try {
          const key = await storageKey();
          if (entries.length === 0) await AsyncStorage.removeItem(key);
          else await AsyncStorage.setItem(key, JSON.stringify(entries));
        } catch {
          // Best effort — an unpersisted reply is still retried from memory.
        }
      },
    },
    perform: createPushReplyPerformer(client),
    // The entry's dedup/identity key (non-crypto is fine — it authorizes nothing).
    // The outbox threads it to `perform` as the server-side `clientReplyId` a
    // re-flushed reply is deduped on (ADR 0008).
    newId: () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    now: () => Date.now(),
  });
}

/** The push kinds that block the agent on the operator. */
const REACTION_PUSH_KINDS: ReadonlySet<string> = new Set(['permission', 'question']);

/** Secret Safe device pushes: security alerts, and a new device asking to be confirmed. */
const SAFE_DEVICE_ALERT_KINDS: ReadonlySet<unknown> = new Set([
  'safe-approval-device-first-use',
  'safe-approval-device-reset',
  'safe-approval-device-pairing',
]);

/**
 * A canary of the Secret Safe fired and stopped a project's secrets. It names only the
 * project; the secrets page reads the stop from the current server, under the viewer's
 * own rights, so a push left over from another server shows nothing of its own.
 */
export function parseSecretSafeCanaryPush(data: unknown): { projectId: string } | null {
  if (data === null || typeof data !== 'object') return null;
  const { kind, projectId } = data as { kind?: unknown; projectId?: unknown };
  return kind === 'secret-safe-canary' && typeof projectId === 'string' && projectId !== ''
    ? { projectId }
    : null;
}

function isSafeDevicePush(data: unknown): boolean {
  return (
    data !== null &&
    typeof data === 'object' &&
    'kind' in data &&
    SAFE_DEVICE_ALERT_KINDS.has(data.kind)
  );
}

/**
 * How a push that arrives while the app is in the foreground is presented. Without
 * a handler iOS drops every such push silently, so a permission prompt for a
 * session other than the one on screen (the server sends no push for a session
 * that is open) went unnoticed until the operator happened to look. Prompts,
 * meeting reminders and Safe device security alerts surface in the foreground.
 */
export function foregroundPushBehavior(data: unknown): Notifications.NotificationBehavior {
  const payload = parsePushPayload(data);
  // A meeting about to start is as time-bound as a prompt: shown in the foreground too.
  const safeDeviceAlert = isSafeDevicePush(data) || parseSecretSafeCanaryPush(data) !== null;
  const surface =
    safeDeviceAlert ||
    (payload !== null && REACTION_PUSH_KINDS.has(payload.kind)) ||
    parseMeetingPush(data) !== null;
  return {
    shouldShowBanner: surface,
    shouldShowList: surface,
    shouldPlaySound: surface,
    shouldSetBadge: false,
  };
}

/**
 * Route a fired notification response: parse the (defensively validated) payload,
 * resolve it to an action, and either navigate (a plain tap) or enqueue the reply
 * into the outbox. Handles both a warm foreground response and a cold-start
 * `getLastNotificationResponseAsync`, since {@link resolvePushResponse} is pure.
 */
export async function handlePushResponse(
  response: Notifications.NotificationResponse,
  outbox: PushOutbox,
  navigateToSession: (sessionId: string) => void,
  expectedDeviceId?: string | null,
  navigateToSettings?: () => void,
  navigateToVulnerabilities?: (projectId: string | null) => void,
  openMeetingPrompt?: (prompt: MeetingPrompt) => void,
  navigateToProjectQA?: (projectId: string | null, issueId?: string) => void,
  navigateToSecretApprovals?: () => void,
  navigateToProjectSecrets?: (projectId: string) => void,
): Promise<void> {
  const data: unknown = response.notification.request.content.data;
  const canary = parseSecretSafeCanaryPush(data);
  if (canary !== null) {
    if (response.actionIdentifier === DEFAULT_ACTION_IDENTIFIER)
      navigateToProjectSecrets?.(canary.projectId);
    return;
  }
  // Carries no ids at all: the screen reads the registry and open requests from the
  // current server, so a push left over from another server shows nothing of its own.
  if (isSafeDevicePush(data)) {
    if (response.actionIdentifier === DEFAULT_ACTION_IDENTIFIER) navigateToSecretApprovals?.();
    return;
  }
  // Calendar meetings carry no `sessionId` either. The pairing check matters more here:
  // a Join left in the tray from a former server would send a bot through the current one.
  const meeting = parseMeetingPush(data);
  if (meeting !== null) {
    const intent = resolveMeetingPushResponse(response.actionIdentifier, meeting);
    if (intent === null) return;
    // Both must be known: two missing ids would match and let any meeting push act. A plain
    // tap only opens a sheet that asks the current server, so it works before the id is known.
    const paired =
      Boolean(meeting.deviceId) &&
      Boolean(expectedDeviceId) &&
      meeting.deviceId === expectedDeviceId;
    if (intent.type === 'reply') {
      if (paired) await outbox.enqueue(intent.action);
      // A Join or Discard from a killed app can arrive before the device id is loaded. Rather
      // than dropping it, show the meeting's sheet so the answer is given there.
      else if (!expectedDeviceId)
        openMeetingPrompt?.(
          meeting.kind === 'meeting-upcoming'
            ? { kind: 'upcoming', eventKey: meeting.eventKey }
            : { kind: 'started', meetingId: meeting.meetingId },
        );
    } else if (intent.type === 'show-upcoming')
      openMeetingPrompt?.({ kind: 'upcoming', eventKey: intent.eventKey });
    else openMeetingPrompt?.({ kind: 'started', meetingId: intent.meetingId });
    return;
  }
  // Handled before the session parser, and never through it: this push carries no
  // `sessionId`, so `parsePushPayload` rejects it by design. Without this branch a
  // tap on "Verity update available" would fall out at the null check below and the
  // notification would open the app on whatever screen it was already showing —
  // an announcement that names an action and then does not lead to it.
  const vulnerability = parseVulnerabilityPush(data);
  if (vulnerability !== null) {
    if (vulnerability.deviceId !== expectedDeviceId) return;
    if (vulnerability.sessionId) navigateToSession(vulnerability.sessionId);
    else navigateToVulnerabilities?.(vulnerability.projectId);
    return;
  }
  const qa = parseQAPush(data);
  if (qa !== null) {
    if (qa.deviceId !== expectedDeviceId) return;
    navigateToProjectQA?.(qa.projectId, qa.issueId);
    return;
  }
  const serverUpdate = parseServerUpdatePush(data);
  if (serverUpdate !== null) {
    // Same pairing check the merge action gets: a notification left in the tray by
    // a server this app has since re-paired away from would otherwise open settings
    // for the current one, presenting an update that has nothing to do with it.
    if (serverUpdate.deviceId !== expectedDeviceId) return;
    navigateToSettings?.();
    return;
  }
  const payload = parsePushPayload(data);
  if (payload === null) return;
  if (payload.kind === 'pull_request_ready' && payload.deviceId !== expectedDeviceId) return;
  const action = resolvePushResponse({
    actionIdentifier: response.actionIdentifier,
    payload,
    userText: response.userText,
  });
  if (action === null) return;
  if (action.type === 'open-session') {
    navigateToSession(action.sessionId);
    return;
  }
  if (action.type === 'merge-pull-request') {
    // Persist first, then navigate without waiting for the network request. The
    // foreground flush below (or the next app activation) completes the merge.
    await outbox.queue(action);
    navigateToSession(action.sessionId);
    void outbox.flush().catch(() => undefined);
    return;
  }
  await outbox.enqueue(action);
}
