import {
  choiceCategorySpec,
  parsePushPayload,
  type LiveAlert,
  type LiveAlertRetraction,
  type SessionSummary,
} from '@verity/mobile';
import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { Platform } from 'react-native';
import { toExpoActions } from './pushNotifications';

/** Whether this browser can show an alert in place of a push. Without it, a
 * focused tab must not claim the user's attention: the server would hold the
 * push back from their phone for something the browser cannot show. */
export function browserCanPresentAlerts(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  );
}

/** Native foreground alerts use local notifications and require presentation permission. */
export async function nativeCanPresentAlerts(): Promise<boolean> {
  return (await Notifications.getPermissionsAsync()).granted;
}

/** A notification on this device that announces a session's question. */
interface ShownQuestion {
  sessionId: string;
  /** Absent when an older server sent it. */
  questionSeq: number | undefined;
  /** The pairing a push was sent to; absent on alerts raised by this app. */
  deviceId?: string | undefined;
  remove(): Promise<void>;
}

/** Browser notifications cannot be listed, so the page remembers its own. */
const browserQuestions = new Set<{
  notification: Notification;
  sessionId: string;
  questionSeq: number | undefined;
}>();

// Presenting takes several native calls. A retraction overtaking them would find
// nothing to remove and leave the notification standing.
let last: Promise<unknown> = Promise.resolve();
function inOrder<T>(run: () => Promise<T>): Promise<T> {
  const next = last.then(run, run);
  last = next.catch(() => undefined);
  return next;
}

async function shownQuestions(): Promise<ShownQuestion[]> {
  if (Platform.OS === 'web') {
    return [...browserQuestions].map((shown) => ({
      sessionId: shown.sessionId,
      questionSeq: shown.questionSeq,
      remove: async () => {
        browserQuestions.delete(shown);
        shown.notification.close();
      },
    }));
  }
  return (await Notifications.getPresentedNotificationsAsync()).flatMap(({ request }) => {
    const payload = parsePushPayload(request.content.data);
    if (payload?.kind !== 'question') return [];
    return [
      {
        sessionId: payload.sessionId,
        questionSeq: payload.questionSeq,
        deviceId: payload.deviceId,
        remove: () => Notifications.dismissNotificationAsync(request.identifier),
      },
    ];
  });
}

/** Remove the notifications of a session's question once it is settled. */
export async function removeRetractedAlert({
  sessionId,
  kind,
}: LiveAlertRetraction): Promise<void> {
  if (kind !== 'question') return;
  await inOrder(async () => {
    for (const shown of await shownQuestions())
      if (shown.sessionId === sessionId) await shown.remove();
  });
}

/**
 * Remove question notifications that were settled while this app was not
 * connected and so heard no retraction. A notification goes only when a fresh
 * session list shows that its question is no longer the open one; when the list
 * cannot be read, all of them stay.
 */
export async function removeSettledQuestionAlerts(
  listSessions: () => Promise<readonly Pick<SessionSummary, 'sessionId' | 'openQuestionSeq'>[]>,
  deviceId: string | null,
): Promise<void> {
  // Listed before the sessions are read, so every question here is one the read
  // can know; one arriving meanwhile is not judged by an older list.
  const shown = (await inOrder(shownQuestions)).filter(
    (question) =>
      question.questionSeq !== undefined &&
      // A push of another pairing says nothing about this server's sessions.
      (question.deviceId === undefined || question.deviceId === deviceId),
  );
  if (shown.length === 0) return;
  const open = new Map(
    (await listSessions()).map((session) => [session.sessionId, session.openQuestionSeq]),
  );
  for (const question of shown)
    // The list leaves some sessions out, such as the assistant's: absence proves
    // nothing about their questions.
    if (open.has(question.sessionId) && open.get(question.sessionId) !== question.questionSeq)
      await question.remove();
}

/**
 * Show a live alert — something the user has to act on, sent to this device
 * because it is the one in front of them. On iOS it is a local notification with
 * the same category, and therefore the same quick actions, as the push it
 * replaces; the foreground handler presents it as a banner with sound, and a tap
 * or an action is routed like any push response. A question with fixed options
 * gets a category with those options as buttons.
 */
export function presentLiveAlert(alert: LiveAlert): Promise<void> {
  return inOrder(() => present(alert));
}

async function present(alert: LiveAlert): Promise<void> {
  if (Platform.OS === 'web') {
    if (!browserCanPresentAlerts()) return;
    const notification = new Notification(alert.title, { body: alert.body, tag: alert.sessionId });
    if (alert.kind === 'question') {
      const shown = { notification, sessionId: alert.sessionId, questionSeq: alert.questionSeq };
      browserQuestions.add(shown);
      notification.onclose = () => browserQuestions.delete(shown);
    }
    notification.onclick = () => {
      window.focus();
      router.push({ pathname: '/session/[id]', params: { id: alert.sessionId } });
      notification.close();
    };
    return;
  }
  let categoryIdentifier = alert.categoryId;
  if (alert.kind === 'question' && alert.choices !== undefined && alert.choices.length > 0) {
    // Each notification keeps its own category so later questions cannot replace its labels.
    const spec = choiceCategorySpec(alert.choices);
    categoryIdentifier = `${spec.identifier}_${await digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify(spec.actions))}`;
    await Notifications.setNotificationCategoryAsync(categoryIdentifier, toExpoActions(spec));
  }
  await Notifications.scheduleNotificationAsync({
    content: {
      title: alert.title,
      body: alert.body,
      sound: 'default',
      categoryIdentifier,
      data: {
        sessionId: alert.sessionId,
        kind: alert.kind,
        ...(alert.toolUseId !== undefined ? { toolUseId: alert.toolUseId } : {}),
        ...(alert.choices !== undefined ? { choices: alert.choices } : {}),
        ...(alert.questionSeq !== undefined ? { questionSeq: alert.questionSeq } : {}),
      },
    },
    trigger: null,
  });
}
