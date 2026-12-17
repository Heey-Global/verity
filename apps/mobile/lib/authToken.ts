import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { forgetStoredImages } from './storedImages';

// Per-device API bearer token for the control-plane auth gate (audit C1). The
// token is minted server-side when the operator proves the master password
// (POST /secret/init | /secret/unlock) and is the credential every gated request
// then carries. Tokens are scoped by Verity server URL so dogfood, onboarding,
// and future parallel instances cannot overwrite or reuse each other's bearer.
// Two layers protect each token on the device:
//   1. It lives in the OS keychain via expo-secure-store (never AsyncStorage,
//      which is plain-text) — see lib/client.ts for the base URL, which is NOT a
//      secret and stays in AsyncStorage.
//   2. Where biometric unlock is enabled, loading it into memory after a fresh
//      launch requires a biometric/passcode check (Face ID / Touch ID), so a
//      stolen-but-locked device can't use it. Without that opt-in the token is
//      stored unprotected and `restoreUnprotectedAuthToken` loads it at launch —
//      the keychain's AFTER_FIRST_UNLOCK class is then the only guard, which is
//      exactly what the absent opt-in selected.

const LEGACY_TOKEN_KEY = 'verity.authToken';
const BIOMETRIC_ENABLED_VALUE = '1';
const BIOMETRIC_DISABLED_VALUE = '0';

async function tokenKey(baseUrl: string | null): Promise<string | null> {
  if (baseUrl === null) return null;
  const hash = await digestStringAsync(CryptoDigestAlgorithm.SHA256, baseUrl);
  return `verity.authToken.v2.${hash}`;
}

async function biometricPreferenceKey(baseUrl: string | null): Promise<string | null> {
  const key = await tokenKey(baseUrl);
  return key === null ? null : `${key}.biometric`;
}

// The auth-token id (the `tokenId` the server returns from /secret/init|unlock) is
// this device's OWN identifier — the `:id` the push-token endpoint matches against
// the bearer. It is NOT secret (it authorizes nothing on its own), but it is stored
// next to the bearer so both are cleared together on forget.
async function tokenIdKey(baseUrl: string | null): Promise<string | null> {
  const key = await tokenKey(baseUrl);
  return key === null ? null : `${key}.id`;
}

async function masterPasswordKey(baseUrl: string | null): Promise<string | null> {
  const key = await tokenKey(baseUrl);
  return key === null ? null : `${key}.masterPassword`;
}

// The token for the current server URL, or null when not yet loaded/unlocked. The
// VerityClient's getToken reads this synchronously on every request.
let currentToken: string | null = null;
let currentTokenId: string | null = null;
let currentTokenBaseUrl: string | null = null;

// Keychain writes and deletes of the bearer run one after another. Without
// this a rejected token's delete, still in flight, could land after the write of
// the token minted by the re-unlock that followed and remove it from the device.
let credentialWrites: Promise<unknown> = Promise.resolve();
function serializeCredentialWrite<T>(write: () => Promise<T>): Promise<T> {
  const next = credentialWrites.then(write, write);
  credentialWrites = next.catch(() => undefined);
  return next;
}

const authTokenListeners = new Set<() => void>();

function notifyAuthTokenChanged(): void {
  for (const listener of [...authTokenListeners]) listener();
}

/** Observe the in-memory bearer being loaded, rotated or cleared — a biometric
 *  unlock loads it after the app is already mounted, and the live connection
 *  waits for it. */
export function subscribeAuthToken(listener: () => void): () => void {
  authTokenListeners.add(listener);
  return () => {
    authTokenListeners.delete(listener);
  };
}

const biometricListeners = new Set<() => void>();

/** Observe Face ID unlock being switched on or off: copies of the token kept
 *  outside the protected keychain item (the Apple Watch link) follow it. */
export function subscribeBiometricUnlock(listener: () => void): () => void {
  biometricListeners.add(listener);
  return () => {
    biometricListeners.delete(listener);
  };
}

function notifyBiometricChanged(): void {
  for (const listener of [...biometricListeners]) listener();
}

/** The in-memory bearer token for this server URL, or null when none is loaded. */
export function getAuthToken(baseUrl: string | null): string | null {
  if (baseUrl === null || baseUrl !== currentTokenBaseUrl) return null;
  return currentToken;
}

/** This device's auth-token id for the current server URL (the push-token
 *  endpoint's `:id`), or null when unknown. Loaded alongside the bearer. */
export function getAuthTokenId(baseUrl: string | null): string | null {
  if (baseUrl === null || baseUrl !== currentTokenBaseUrl) return null;
  return currentTokenId;
}

/** Read this device's persisted auth-token id from the keychain, independent of
 *  whether the bearer has been loaded into memory this session — the push
 *  registration needs it even on a biometric-unlock launch. */
export async function getStoredAuthTokenId(baseUrl: string | null): Promise<string | null> {
  const key = await tokenIdKey(baseUrl);
  if (key === null) return null;
  try {
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

/**
 * Persist a freshly minted token (right after a successful master-password
 * unlock) for the active server URL and load it into memory. No biometric prompt
 * here — the operator just proved the master password, which is a stronger
 * check. Best-effort on the keychain write: an in-memory token still powers the
 * current session even if persistence fails (the next launch just asks for the
 * password again).
 */
export async function setAuthToken(
  baseUrl: string | null,
  token: string,
  tokenId?: string,
  loadIntoMemory = true,
): Promise<boolean> {
  const key = await tokenKey(baseUrl);
  if (key === null) return false;
  if (loadIntoMemory) adoptStoredAuthToken(baseUrl, token, tokenId);
  return serializeCredentialWrite(() => persistAuthToken(baseUrl, key, token, tokenId));
}

async function persistAuthToken(
  baseUrl: string | null,
  key: string,
  token: string,
  tokenId: string | undefined,
): Promise<boolean> {
  try {
    await SecureStore.setItemAsync(key, JSON.stringify({ origin: baseUrl, secret: token }), {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
      requireAuthentication: await isBiometricUnlockEnabled(baseUrl),
      authenticationPrompt: 'Unlock Verity',
    });
    const idKey = await tokenIdKey(baseUrl);
    if (idKey !== null && tokenId !== undefined) {
      await SecureStore.setItemAsync(idKey, tokenId, {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
      });
    }
  } catch {
    // Keep the in-memory token; persistence is a convenience, not a requirement.
    return false;
  }
  try {
    await SecureStore.deleteItemAsync(LEGACY_TOKEN_KEY);
  } catch {
    // The scoped credential is durable; stale legacy cleanup must not invalidate it.
  }
  return true;
}

/** Load a credential only after its keychain write and profile activation succeeded. */
export function adoptStoredAuthToken(
  baseUrl: string | null,
  token: string,
  tokenId?: string,
): void {
  currentTokenBaseUrl = baseUrl;
  currentToken = token;
  notifyAuthTokenChanged();
  // Reset (not preserve) when absent, so a base-URL switch can't leave the prior
  // URL's id readable under the new URL's now-passing base-URL guard.
  currentTokenId = tokenId ?? null;
}

/** Copy the currently unlocked device credential to another verified endpoint of
 * the same server. Call only after the stable server identity was verified. The
 * old endpoint remains usable so switching routes is recoverable. */
export async function copyAuthTokenToEndpoint(
  fromBaseUrl: string,
  toBaseUrl: string,
): Promise<void> {
  if (fromBaseUrl === toBaseUrl) return;
  if (currentTokenBaseUrl !== fromBaseUrl || currentToken === null) return;
  const key = await tokenKey(toBaseUrl);
  if (key === null) return;
  const biometric = await isBiometricUnlockEnabled(fromBaseUrl);
  const idKey = await tokenIdKey(toBaseUrl);
  // Queued like every bearer write; a token rejected meanwhile is not copied.
  const copied = await serializeCredentialWrite(async () => {
    if (currentTokenBaseUrl !== fromBaseUrl || currentToken === null) return false;
    await SecureStore.setItemAsync(
      key,
      JSON.stringify({ origin: toBaseUrl, secret: currentToken }),
      {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
        requireAuthentication: biometric,
        authenticationPrompt: 'Unlock Verity',
      },
    );
    if (idKey !== null && currentTokenId !== null) {
      await SecureStore.setItemAsync(idKey, currentTokenId, {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
      });
    }
    return true;
  });
  if (!copied) return;
  const preferenceKey = await biometricPreferenceKey(toBaseUrl);
  if (preferenceKey !== null) {
    await SecureStore.setItemAsync(
      preferenceKey,
      biometric ? BIOMETRIC_ENABLED_VALUE : BIOMETRIC_DISABLED_VALUE,
      { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK },
    );
  }
  currentTokenBaseUrl = toBaseUrl;
  notifyAuthTokenChanged();
}

/** Whether this device can present a biometric/passcode prompt for Verity. */
export async function canUseBiometricUnlock(): Promise<boolean> {
  try {
    return (
      (await LocalAuthentication.hasHardwareAsync()) &&
      (await LocalAuthentication.isEnrolledAsync())
    );
  } catch {
    return false;
  }
}

/** Prompt once before enabling biometric unlock for this Verity server. */
export async function enableBiometricUnlock(
  baseUrl: string | null,
  masterPassword?: string,
): Promise<boolean> {
  const key = await biometricPreferenceKey(baseUrl);
  if (key === null) return false;
  try {
    if (!(await canUseBiometricUnlock())) return false;
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: 'Enable Face ID for Verity',
    });
    if (!result.success) return false;
    const tokenStoreKey = await tokenKey(baseUrl);
    // Queued with the other bearer writes, and the bearer read only once its turn
    // comes: a rejected token's delete still pending must not land after this
    // write, and a token rejected meanwhile must not be written back.
    await serializeCredentialWrite(async () => {
      if (tokenStoreKey === null || currentTokenBaseUrl !== baseUrl || currentToken === null)
        return;
      await SecureStore.setItemAsync(
        tokenStoreKey,
        JSON.stringify({ origin: baseUrl, secret: currentToken }),
        {
          keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
          requireAuthentication: true,
          authenticationPrompt: 'Unlock Verity',
        },
      );
    });
    const passwordKey = await masterPasswordKey(baseUrl);
    if (passwordKey !== null && masterPassword !== undefined) {
      await SecureStore.setItemAsync(
        passwordKey,
        JSON.stringify({ origin: baseUrl, secret: masterPassword }),
        {
          keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
          requireAuthentication: true,
          authenticationPrompt: 'Unlock Verity',
        },
      );
    }
    // Publish the non-secret preference last. If either protected write fails, the
    // launch flow must not believe a usable biometric credential exists.
    await SecureStore.setItemAsync(key, BIOMETRIC_ENABLED_VALUE, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    });
    notifyBiometricChanged();
    return true;
  } catch {
    return false;
  }
}

/** Explicitly disable biometric auto-unlock for this server on this device. */
export async function disableBiometricUnlock(baseUrl: string | null): Promise<void> {
  const key = await biometricPreferenceKey(baseUrl);
  if (key === null) return;
  try {
    await SecureStore.setItemAsync(key, BIOMETRIC_DISABLED_VALUE, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    });
    notifyBiometricChanged();
    const passwordKey = await masterPasswordKey(baseUrl);
    if (passwordKey !== null) await SecureStore.deleteItemAsync(passwordKey);
  } catch {
    // Best effort; the absence of an enabled preference already means disabled.
  }
}

/** Whether a token is persisted on this device for the current server URL
 *  (independent of whether it's been loaded into memory this session) — lets the
 *  launch flow choose between a biometric unlock and master-password entry. */
export async function hasStoredAuthToken(baseUrl: string | null): Promise<boolean> {
  const key = await tokenKey(baseUrl);
  if (key === null) return false;
  try {
    // Do not read an authentication-bound item merely to test existence: that read
    // would itself display the native prompt. The preference is the launch-time
    // marker; unlock performs the authoritative protected read immediately after.
    if (await isBiometricUnlockEnabled(baseUrl)) return true;
    return (await SecureStore.getItemAsync(key)) !== null;
  } catch {
    return false;
  }
}

/** Whether biometric unlock has already been explicitly enabled for this server. */
export async function isBiometricUnlockEnabled(baseUrl: string | null): Promise<boolean> {
  const key = await biometricPreferenceKey(baseUrl);
  if (key === null) return false;
  try {
    return (await SecureStore.getItemAsync(key)) === BIOMETRIC_ENABLED_VALUE;
  } catch {
    return false;
  }
}

/**
 * Existing devices may have enabled Face ID before Verity stored the server
 * master password. After the operator manually unlocks once, refresh that
 * Face-ID-protected secret so the next sealed-server launch can unlock directly.
 */
export async function refreshBiometricUnlockSecret(
  baseUrl: string | null,
  masterPassword: string,
): Promise<boolean> {
  if (!(await isBiometricUnlockEnabled(baseUrl))) return false;
  const key = await masterPasswordKey(baseUrl);
  if (key === null) return false;
  try {
    await SecureStore.setItemAsync(
      key,
      JSON.stringify({ origin: baseUrl, secret: masterPassword }),
      {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
        requireAuthentication: true,
        authenticationPrompt: 'Unlock Verity',
      },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Load the stored token for this server URL into memory behind a
 * biometric/passcode check. Call at startup when {@link hasStoredAuthToken} is
 * true. Returns true when the token is now available (getAuthToken(baseUrl) will
 * return it). When the device has no biometric hardware/enrollment we skip the
 * prompt and trust the device-passcode protection already on the keychain item.
 */
export async function unlockAuthTokenWithBiometrics(baseUrl: string | null): Promise<boolean> {
  return (await readProtectedAuthToken(baseUrl)) === 'loaded';
}

/**
 * Why a Face ID read did or did not load this server's bearer:
 * - `loaded`: the bearer is now in memory.
 * - `interrupted`: the prompt was cancelled, the face not matched, or the
 *   keychain was not readable yet. The credential is still on the device, so
 *   only another attempt helps; a password sent without it can only be refused
 *   as an unpaired device.
 * - `missing`: Face ID passed but no credential for this server is stored.
 * - `notProtected`: Face ID unlock is off or unavailable here.
 */
export type ProtectedAuthTokenRead = 'loaded' | 'interrupted' | 'missing' | 'notProtected';

export async function readProtectedAuthToken(
  baseUrl: string | null,
): Promise<ProtectedAuthTokenRead> {
  const key = await tokenKey(baseUrl);
  const preferenceKey = await biometricPreferenceKey(baseUrl);
  if (key === null || preferenceKey === null) return 'notProtected';
  try {
    if (!(await isBiometricUnlockEnabled(baseUrl))) return 'notProtected';
    await SecureStore.deleteItemAsync(LEGACY_TOKEN_KEY);
    if (!(await canUseBiometricUnlock())) return 'notProtected';
    const stored = await SecureStore.getItemAsync(key, {
      requireAuthentication: true,
      authenticationPrompt: 'Unlock Verity',
    });
    if (stored === null) return 'missing';
    const record = JSON.parse(stored) as { origin?: unknown; secret?: unknown };
    if (record.origin !== baseUrl || typeof record.secret !== 'string') return 'missing';
    currentTokenBaseUrl = baseUrl;
    currentToken = record.secret;
    notifyAuthTokenChanged();
    currentTokenId = await getStoredAuthTokenId(baseUrl);
    return 'loaded';
  } catch (error) {
    // Cancellation, an unmatched face and a non-interactive app state all land
    // here; without the reason a stuck unlock cannot be told apart afterwards.
    console.warn('verity: biometric device unlock failed', {
      code: (error as { code?: unknown } | null)?.code,
      message: error instanceof Error ? error.message : String(error),
    });
    return 'interrupted';
  }
}

/**
 * Load a token that is NOT authentication-bound into memory at launch.
 *
 * QR device pairing enrolls a bearer without ever showing the master-password
 * step, so the biometric opt-in that step offers never happens and the token is
 * persisted unprotected. Nothing else reads it back: the launch gate then sees no
 * token, routes to the master-password form, and `POST /secret/unlock` rejects
 * the request for want of a device bearer — which the form reports as a wrong
 * password. A correctly paired device could never get back in after a cold start.
 *
 * Only reads the item while biometric unlock is off, which is exactly when
 * {@link setAuthToken} wrote it without `requireAuthentication`, so this never
 * raises a native prompt. An enabled preference remains the business of
 * {@link unlockAuthTokenWithBiometrics}, which /unlock-device drives.
 */
export async function restoreUnprotectedAuthToken(baseUrl: string | null): Promise<boolean> {
  const key = await tokenKey(baseUrl);
  if (key === null) return false;
  try {
    if (await isBiometricUnlockEnabled(baseUrl)) return false;
    const stored = await SecureStore.getItemAsync(key);
    if (stored === null) return false;
    const record = JSON.parse(stored) as { origin?: unknown; secret?: unknown };
    // Same origin binding as the protected path: a keychain entry that survived a
    // reinstall under another server URL must not authorize this one.
    if (record.origin !== baseUrl || typeof record.secret !== 'string') return false;
    currentTokenBaseUrl = baseUrl;
    currentToken = record.secret;
    notifyAuthTokenChanged();
    currentTokenId = await getStoredAuthTokenId(baseUrl);
    return true;
  } catch {
    return false;
  }
}

/** Unlock the server secret store with the Face ID-protected master password. */
export async function unlockServerSecretWithBiometrics(
  baseUrl: string | null,
  unlockSecret: (
    password: string,
  ) => Promise<{ token?: string | undefined; tokenId?: string | undefined }>,
): Promise<boolean> {
  const passwordKey = await masterPasswordKey(baseUrl);
  if (passwordKey === null) return false;
  try {
    if (!(await isBiometricUnlockEnabled(baseUrl))) return false;
    if (!(await canUseBiometricUnlock())) return false;
    const stored = await SecureStore.getItemAsync(passwordKey, {
      requireAuthentication: true,
      authenticationPrompt: 'Unlock Verity',
    });
    if (stored === null) return false;
    const record = JSON.parse(stored) as { origin?: unknown; secret?: unknown };
    if (record.origin !== baseUrl || typeof record.secret !== 'string') return false;
    const unlocked = await unlockSecret(record.secret);
    if (unlocked.token) await setAuthToken(baseUrl, unlocked.token, unlocked.tokenId);
    return true;
  } catch {
    return false;
  }
}

/** Forget only the rejected bearer for this server URL. A 401 means that bearer
 * was revoked or expired; it does not revoke the device's biometric enrollment
 * or its protected master-password credential. Keeping those lets the normal
 * unlock flow mint a replacement without silently disabling an explicit user
 * preference. */
export async function clearAuthToken(baseUrl: string | null): Promise<void> {
  if (baseUrl === null || baseUrl === currentTokenBaseUrl) {
    currentTokenBaseUrl = null;
    currentToken = null;
    notifyAuthTokenChanged();
    currentTokenId = null;
  }
  await serializeCredentialWrite(() => deleteStoredBearer(baseUrl));
}

/**
 * Forget the bearer the server refused, but only while it is still this
 * server's loaded bearer. An answer can arrive after the operator unlocked
 * again and a new bearer was minted; the refusal is about the token that
 * request carried, never about its successor. Returns whether it cleared.
 */
export async function clearRejectedAuthToken(
  baseUrl: string | null,
  rejectedToken: string,
): Promise<boolean> {
  // Checked and cleared synchronously so no adoption can slip in between.
  if (baseUrl === null || baseUrl !== currentTokenBaseUrl || currentToken !== rejectedToken)
    return false;
  currentTokenBaseUrl = null;
  currentToken = null;
  notifyAuthTokenChanged();
  currentTokenId = null;
  await serializeCredentialWrite(() =>
    // A newer bearer adopted while earlier writes drained is persisted after
    // this delete in the same queue, so deleting here cannot remove it.
    deleteStoredBearer(baseUrl),
  );
  return true;
}

async function deleteStoredBearer(baseUrl: string | null): Promise<void> {
  const key = await tokenKey(baseUrl);
  const idKey = await tokenIdKey(baseUrl);
  try {
    if (key !== null) await SecureStore.deleteItemAsync(key);
    if (idKey !== null) await SecureStore.deleteItemAsync(idKey);
    await SecureStore.deleteItemAsync(LEGACY_TOKEN_KEY);
  } catch {
    // Best effort — the in-memory token is already cleared.
  }
}

/** Remove every credential and preference associated with a server endpoint.
 * Unlike the rejected-bearer path above, this establishes a new-installation
 * boundary and must also forget biometric and master-password state. */
export async function clearStoredAuthState(baseUrl: string): Promise<void> {
  const key = await tokenKey(baseUrl);
  const idKey = await tokenIdKey(baseUrl);
  const preferenceKey = await biometricPreferenceKey(baseUrl);
  const passwordKey = await masterPasswordKey(baseUrl);
  if (baseUrl === currentTokenBaseUrl) {
    currentTokenBaseUrl = null;
    currentToken = null;
    notifyAuthTokenChanged();
    currentTokenId = null;
  }
  await serializeCredentialWrite(async () => {
    for (const storedKey of [key, idKey, preferenceKey, passwordKey, LEGACY_TOKEN_KEY]) {
      if (storedKey !== null) await SecureStore.deleteItemAsync(storedKey);
    }
  });
  // Images of this server's sessions kept on the device go with its credentials.
  forgetStoredImages(baseUrl);
}

/** Remove the pre-URL-scoping credential left by older releases. */
export async function clearLegacyAuthState(): Promise<void> {
  currentTokenBaseUrl = null;
  currentToken = null;
  notifyAuthTokenChanged();
  currentTokenId = null;
  await SecureStore.deleteItemAsync(LEGACY_TOKEN_KEY);
}
