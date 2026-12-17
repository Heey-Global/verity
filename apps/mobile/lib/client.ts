import Constants from 'expo-constants';
import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { Platform } from 'react-native';
import { browserFetch, getBrowserSession } from './browserSession';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { VerityClient, normalizeServerUrl } from '@verity/mobile';
import { fetch as expoFetch } from 'expo/fetch';
import { clearRejectedAuthToken, getAuthToken, getAuthTokenId } from './authToken';
import { registerBranchesClientScope } from './branchesPrefetch';
import { createPinnedFetch } from './pinnedTransport';
import {
  getServerProfile,
  hydrateServerProfile,
  saveRemoteControlDescriptor,
  type VerityServerProfile,
} from './serverProfile';
import { resetVeritySettingsStore } from './settingsStore';
import { throwIfAborted } from './abortSignal';
import { exitDemoMode, hydrateDemoMode, isDemoMode } from './demoMode';
import { serverConnection } from './serverConnection';
import { DEMO_BASE_URL, demoFetch } from './demoTransport';
import { clientIdentity, withClientIdentity, type ClientDevice } from './clientIdentity';

// The control-plane base URL (e.g. a Tailscale address of the server). It is
// RUNTIME-configurable + persisted on the device: the operator enters it in the
// server connection preflight, so every build ships without a hardcoded server.
const STORAGE_KEY = 'verity.serverUrl';

// Module-level current value. Starts unset; `hydrateVerityBaseUrl` loads only a
// device-persisted value, and `setVerityBaseUrl` updates it when the operator
// (re)configures the server.
let currentBaseUrl: string | null = null;
let configuredBaseUrl = false;
const baseUrlListeners = new Set<() => void>();

/** Observe runtime endpoint changes, including switches between paired endpoints. */
export function subscribeVerityBaseUrl(listener: () => void): () => void {
  baseUrlListeners.add(listener);
  return () => {
    baseUrlListeners.delete(listener);
  };
}

function notifyBaseUrlChanged(): void {
  // Another server's outage is not this one's.
  serverConnection.reset();
  for (const listener of baseUrlListeners) listener();
}
let lastDescriptorToken: string | null = null;
let lastDescriptorAttempt = 0;

/**
 * Load the persisted base URL from AsyncStorage into module state. Call ONCE at
 * app startup before the first render (so `getVerityBaseUrl()`/`createVerityClient()`
 * see the persisted value). Robust by design: a read failure or an absent value
 * leaves the URL unset so the connection preflight runs.
 *
 * Older dev builds may have persisted a path-bearing value such as
 * `http://dev-server:8082/api`; rewrite it at the source so all clients receive
 * the control-plane origin only.
 */
export async function hydrateVerityBaseUrl(): Promise<void> {
  await hydrateDemoMode();
  resetVeritySettingsStore();
  if (Platform.OS === 'web') {
    currentBaseUrl = window.location.origin;
    configuredBaseUrl = true;
    return;
  }
  currentBaseUrl = null;
  configuredBaseUrl = false;
  try {
    const profile = await hydrateServerProfile();
    if (profile !== null) {
      currentBaseUrl = profile.activeUrl;
      configuredBaseUrl = true;
      return;
    }
    const persisted = await AsyncStorage.getItem(STORAGE_KEY);
    if (persisted !== null && persisted !== '') {
      const normalized = normalizeServerUrl(persisted);
      if (normalized !== null) {
        currentBaseUrl = normalized;
        configuredBaseUrl = true;
        if (normalized !== persisted) await AsyncStorage.setItem(STORAGE_KEY, normalized);
      }
    }
  } catch {
    // Keep unset; a broken local cache must not block startup.
  }
}

/** The current control-plane base URL, or `null` when unset. Consumers call this
 *  at render (never a captured const) so they observe
 *  the runtime value hydrated/updated by `hydrateVerityBaseUrl`/`setVerityBaseUrl`. */
export function getVerityBaseUrl(): string | null {
  return isDemoMode() ? DEMO_BASE_URL : currentBaseUrl;
}

export function getSavedVerityBaseUrl(): string | null {
  return currentBaseUrl;
}

/** Native pairing identity, or the cookie-authenticated origin for browser-local meeting sync. */
export function getActiveMeetingServerId(): string | null {
  if (isDemoMode()) return null;
  // Browser storage and cookies belong to this origin; no native pairing profile exists.
  if (Platform.OS === 'web') return currentBaseUrl ? `web:${currentBaseUrl}` : null;
  const profile = getServerProfile();
  return profile?.activeUrl === currentBaseUrl ? profile.serverId : null;
}

/** Whether the device has explicitly selected a Verity server URL. */
export function hasConfiguredVerityBaseUrl(): boolean {
  return isDemoMode() || configuredBaseUrl;
}

/**
 * Normalize (via {@link normalizeServerUrl}: trim, default `http://`, keep origin
 * only), persist to AsyncStorage, and update module state. Throws if the
 * input normalizes to nothing (empty/whitespace) so a caller can't persist junk.
 */
export async function setVerityBaseUrl(
  url: string,
  signal?: AbortSignal,
  onCommit?: () => void,
): Promise<void> {
  const normalized = normalizeServerUrl(url);
  if (normalized === null) {
    throw new Error('Server URL must not be empty.');
  }
  throwIfAborted(signal);
  const previous = currentBaseUrl;
  try {
    await AsyncStorage.setItem(STORAGE_KEY, normalized);
    // Enrollment adopts its credential only at the final commit boundary.
    // Until then demo exit must preserve the previous connection's credential.
    if (isDemoMode()) await exitDemoMode(onCommit === undefined ? normalized : previous);
    throwIfAborted(signal);
  } catch (error) {
    if (previous === null) await AsyncStorage.removeItem(STORAGE_KEY);
    else await AsyncStorage.setItem(STORAGE_KEY, previous);
    throw error;
  }
  // No asynchronous gap after the cancellation boundary: listeners observe
  // the matching credential, profile and URL together.
  onCommit?.();
  if (normalized !== currentBaseUrl) resetVeritySettingsStore();
  currentBaseUrl = normalized;
  configuredBaseUrl = true;
  notifyBaseUrlChanged();
}

/** Build the API client for the current base URL, or `null` when none is set.
 *  Wired to the per-device bearer token (audit C1): `getToken` attaches it to
 *  every request, and the auth gate refusing that token drops it so the app
 *  falls back to master-password re-auth. */
export function createVerityClient(device: ClientDevice = 'phone'): VerityClient | null {
  if (isDemoMode()) {
    const client = new VerityClient({
      baseUrl: DEMO_BASE_URL,
      fetch: demoFetch,
      uploadFetch: demoFetch,
      allowBackgroundUpload: false,
    });
    registerBranchesClientScope(client, () => DEMO_BASE_URL);
    return client;
  }
  const serverUrl = currentBaseUrl;
  if (!serverUrl) return null;
  if (Platform.OS === 'web') {
    const client = new VerityClient({
      baseUrl: serverUrl,
      fetch: browserFetch,
      uploadFetch: browserFetch,
      allowBackgroundUpload: false,
      // Bound to this server: after a switch, its late answers are ignored.
      connection: serverConnection.reporter(),
    });
    registerBranchesClientScope(
      client,
      () => `${serverUrl}:${getBrowserSession()?.tokenId ?? 'guest'}`,
    );
    return client;
  }
  const endpoint = getServerProfile()?.endpoints.find(({ url }) => url === serverUrl);
  // Names the app and its release to the server's traffic counters.
  const identify = (base: typeof fetch) => withClientIdentity(base, clientIdentity(device));
  const pinnedFetch =
    endpoint?.transport === 'direct'
      ? identify(createPinnedFetch(endpoint.tlsPin!, true))
      : undefined;
  const client = new VerityClient({
    baseUrl: serverUrl,
    localPreviewBaseUrl:
      getServerProfile()?.endpoints.find((item) => item.transport === 'direct')?.url ??
      (endpoint?.transport === 'uplink' ? null : serverUrl),
    appVariant: Constants.expoConfig?.extra?.appVariant === 'staging' ? 'staging' : 'production',
    recordingFetch:
      endpoint?.transport === 'direct'
        ? identify(createPinnedFetch(endpoint.tlsPin!, false))
        : undefined,
    recordingDigest: (text) => digestStringAsync(CryptoDigestAlgorithm.SHA256, text),
    // expo-file-system File implements Blob through Expo's native networking
    // stack. Keep ordinary API calls on the global fetch and route only uploads
    // through expo/fetch so large picked files stream without a JS copy.
    ...(pinnedFetch
      ? { fetch: pinnedFetch, uploadFetch: pinnedFetch, allowBackgroundUpload: false }
      : {
          fetch: identify((...args: Parameters<typeof fetch>) => fetch(...args)),
          uploadFetch: identify(expoFetch as typeof fetch),
        }),
    getToken: () => getAuthToken(serverUrl),
    onUnauthorized: (rejectedToken) => {
      void clearRejectedAuthToken(serverUrl, rejectedToken);
    },
    connection: serverConnection.reporter(),
  });
  registerBranchesClientScope(client, () => `${serverUrl}:${getAuthTokenId(serverUrl) ?? 'guest'}`);
  const token = getAuthToken(serverUrl);
  if (
    token !== null &&
    endpoint?.transport === 'direct' &&
    (token !== lastDescriptorToken || Date.now() - lastDescriptorAttempt > 60_000)
  ) {
    lastDescriptorToken = token;
    lastDescriptorAttempt = Date.now();
    const expectedServerId = getServerProfile()?.serverId;
    const expectedUrl = serverUrl;
    void client
      .getRemoteControlDescriptor()
      .then(async (descriptor) => {
        const profile = getServerProfile();
        if (
          profile?.serverId === expectedServerId &&
          profile?.activeUrl === expectedUrl &&
          getAuthToken(expectedUrl) === token
        ) {
          await saveRemoteControlDescriptor(descriptor);
          console.info('Remote Control descriptor refreshed', {
            enabled: descriptor.enabled,
            reason: descriptor.enabled ? 'available' : descriptor.reason,
            saved: getServerProfile()?.remoteControl !== undefined,
          });
        }
      })
      .catch(() => {
        console.warn('Remote Control descriptor refresh failed; retaining saved route', {
          saved: getServerProfile()?.remoteControl !== undefined,
        });
      });
  }
  return client;
}

/**
 * A read client for a server this app knows but is not switched to, for showing
 * its projects next to the active server's. Only over a pinned direct address
 * and only with a credential that is already unlocked; never prompts and never
 * changes stored state when the server refuses it.
 */
export function createVerityClientForProfile(profile: VerityServerProfile): VerityClient | null {
  if (isDemoMode() || Platform.OS === 'web') return null;
  const url = profile.activeUrl;
  const endpoint = profile.endpoints.find((entry) => entry.url === url);
  if (endpoint?.transport !== 'direct' || endpoint.tlsPin === undefined) return null;
  if (getAuthToken(url) === null) return null;
  const pinnedFetch = createPinnedFetch(endpoint.tlsPin, true);
  return new VerityClient({
    baseUrl: url,
    fetch: pinnedFetch,
    uploadFetch: pinnedFetch,
    allowBackgroundUpload: false,
    getToken: () => getAuthToken(url),
  });
}

// While the server is away the connection bar checks it with the liveness probe;
// that request reports through the monitor like any other, which ends the outage.
serverConnection.setProbe(async () => {
  // The demo talks to no server: nothing to check, and a demo client must
  // never end a real outage.
  if (isDemoMode()) {
    serverConnection.reset();
    return;
  }
  // Built per check, so it takes the route and token as they are now; a client
  // kept from the start of the outage could keep probing a stale route.
  const client = createVerityClient();
  // No server is configured any more: there is nothing to be connected to,
  // which is not the same as having reached it.
  if (client === null) {
    serverConnection.reset();
    return;
  }
  await client.getHealth();
});
