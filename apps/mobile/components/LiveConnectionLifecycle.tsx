import { clearConditionalReads, type LiveConnection } from '@verity/mobile';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { getAuthToken, getAuthTokenId, subscribeAuthToken } from '../lib/authToken';
import { createVerityClient, getVerityBaseUrl, subscribeVerityBaseUrl } from '../lib/client';
import { isDemoMode } from '../lib/demoMode';
import {
  browserCanPresentAlerts,
  nativeCanPresentAlerts,
  presentLiveAlert,
  removeRetractedAlert,
  removeSettledQuestionAlerts,
} from '../lib/liveAlerts';
import { liveConnectionFor, stopLiveConnection } from '../lib/liveConnection';

/** Whether the user is looking at the app right now. A browser tab counts only
 * while visible, focused, and able to show an alert: otherwise the server would
 * keep a push from the phone for something nobody sees. */
function inForeground(): boolean {
  if (Platform.OS === 'web') {
    return (
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      document.hasFocus() &&
      browserCanPresentAlerts()
    );
  }
  return AppState.currentState === 'active';
}

/**
 * Owns the app's live connection: opens it once the device can authenticate
 * (a biometric unlock loads the bearer after mount), closes it in the
 * background — so the server stops counting this device as the one in use the
 * moment the user leaves — and reports whether the user is looking at it.
 * Alerts the server routes to this device are presented here, and removed once
 * their question is settled.
 */
export function LiveConnectionLifecycle(): null {
  useEffect(() => {
    let current: { baseUrl: string; connection: LiveConnection; detach: () => void } | undefined;

    let bearer: string | null = null;
    let disposed = false;
    let nativePresentation = false;
    let presentationRequest = 0;
    const sync = (): void => {
      const baseUrl = getVerityBaseUrl();
      if (current !== undefined && current.baseUrl !== baseUrl) {
        current.detach();
        stopLiveConnection(current.baseUrl);
        current = undefined;
      }
      if (baseUrl === null) return;
      if (current === undefined) {
        const connection = liveConnectionFor(baseUrl);
        const detachers = [
          connection.onAlert((alert) => {
            void presentLiveAlert(alert).catch(() => undefined);
          }),
          connection.onAlertRetracted((retraction) => {
            void removeRetractedAlert(retraction).catch(() => undefined);
          }),
          // Every return to the app reconnects: what was settled in between was
          // not announced to this device.
          connection.onStateChange((state) => {
            if (state !== 'connected' || isDemoMode()) return;
            const client = createVerityClient();
            if (client === null) return;
            void removeSettledQuestionAlerts(
              () => client.listSessions(),
              getAuthTokenId(baseUrl),
            ).catch(() => undefined);
          }),
        ];
        const detach = (): void => {
          for (const remove of detachers) remove();
        };
        current = { baseUrl, connection, detach };
      }
      const { connection } = current;
      const nextBearer = getAuthToken(baseUrl);
      if (nextBearer !== bearer) {
        connection.pause();
        // Overview bodies remembered for revalidation belong to the previous
        // credential. Dropping them is memory hygiene, not a correctness need:
        // a 304 only ever confirms a byte-identical body.
        clearConditionalReads();
        bearer = nextBearer;
      }
      // The browser authenticates with its session cookie; a native device waits
      // for its bearer, and the demo needs none.
      const canAuthenticate =
        isDemoMode() || Platform.OS === 'web' || getAuthToken(baseUrl) !== null;
      if (!canAuthenticate) {
        connection.pause();
        return;
      }
      if (Platform.OS !== 'web' && AppState.currentState === 'background') {
        connection.pause();
        return;
      }
      connection.start();
      connection.resume();
      connection.setForeground(inForeground() && (Platform.OS === 'web' || nativePresentation));
    };

    const refreshPresentation = (): void => {
      if (Platform.OS === 'web') return;
      const request = ++presentationRequest;
      nativePresentation = false;
      sync();
      void nativeCanPresentAlerts()
        .catch(() => false)
        .then((allowed) => {
          if (disposed || request !== presentationRequest) return;
          nativePresentation = allowed;
          sync();
        });
    };
    sync();
    refreshPresentation();
    const unsubscribeBaseUrl = subscribeVerityBaseUrl(sync);
    const unsubscribeAuth = subscribeAuthToken(sync);
    const appState = AppState.addEventListener('change', () => {
      sync();
      refreshPresentation();
    });
    const web = Platform.OS === 'web' && typeof window !== 'undefined';
    if (web) {
      document.addEventListener('visibilitychange', sync);
      window.addEventListener('focus', sync);
      window.addEventListener('blur', sync);
    }
    return () => {
      disposed = true;
      unsubscribeBaseUrl();
      unsubscribeAuth();
      appState.remove();
      if (web) {
        document.removeEventListener('visibilitychange', sync);
        window.removeEventListener('focus', sync);
        window.removeEventListener('blur', sync);
      }
      // Paused, not stopped: a remount (the demo toggle remounts the whole tree)
      // renders its screens — which take this same connection — before this
      // cleanup runs, and resumes it on mount.
      current?.detach();
      current?.connection.pause();
    };
  }, []);
  return null;
}
