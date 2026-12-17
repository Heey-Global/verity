import {
  clearAuthToken,
  clearRejectedAuthToken,
  clearLegacyAuthState,
  clearStoredAuthState,
  copyAuthTokenToEndpoint,
  disableBiometricUnlock,
  enableBiometricUnlock,
  getAuthToken,
  getAuthTokenId,
  hasStoredAuthToken,
  isBiometricUnlockEnabled,
  refreshBiometricUnlockSecret,
  restoreUnprotectedAuthToken,
  setAuthToken,
  unlockAuthTokenWithBiometrics,
  unlockServerSecretWithBiometrics,
} from '../lib/authToken';

const secureStore = new Map<string, string>();
const mockSetItemAsync = jest.fn(async (key: string, value: string) => {
  secureStore.set(key, value);
});
const mockGetItemAsync = jest.fn(async (key: string) => secureStore.get(key) ?? null);
const mockDeleteItemAsync = jest.fn(async (key: string) => {
  secureStore.delete(key);
});
const mockHasHardwareAsync = jest.fn(async () => false);
const mockIsEnrolledAsync = jest.fn(async () => false);
const mockAuthenticateAsync = jest.fn(async () => ({ success: true }));

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
  setItemAsync: (...args: Parameters<typeof mockSetItemAsync>) => mockSetItemAsync(...args),
  getItemAsync: (...args: Parameters<typeof mockGetItemAsync>) => mockGetItemAsync(...args),
  deleteItemAsync: (...args: Parameters<typeof mockDeleteItemAsync>) =>
    mockDeleteItemAsync(...args),
}));

jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: () => mockHasHardwareAsync(),
  isEnrolledAsync: () => mockIsEnrolledAsync(),
  authenticateAsync: () => mockAuthenticateAsync(),
}));

jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: async (_algorithm: string, value: string) =>
    [...value].map((character) => character.charCodeAt(0).toString(16).padStart(2, '0')).join(''),
}));

const mockForgetStoredImages = jest.fn();
jest.mock('../lib/storedImages', () => ({
  forgetStoredImages: (baseUrl: string) => mockForgetStoredImages(baseUrl),
}));

const DOGFOOD = 'http://dev-server:8082';
const ONBOARDING = 'http://dev-server:8090';

beforeEach(() => {
  secureStore.clear();
  mockSetItemAsync.mockClear();
  mockGetItemAsync.mockClear();
  mockDeleteItemAsync.mockClear();
  mockHasHardwareAsync.mockClear();
  mockIsEnrolledAsync.mockClear();
  mockAuthenticateAsync.mockClear();
});

describe('authToken', () => {
  it('reports durable storage success when only legacy cleanup fails', async () => {
    mockDeleteItemAsync.mockRejectedValueOnce(new Error('keychain cleanup failed'));

    await expect(setAuthToken(DOGFOOD, 'dogfood-token', 'device-id')).resolves.toBe(true);
    expect(await hasStoredAuthToken(DOGFOOD)).toBe(true);
  });

  it('scopes stored and in-memory tokens by Verity server URL', async () => {
    await setAuthToken(DOGFOOD, 'dogfood-token');

    expect(getAuthToken(DOGFOOD)).toBe('dogfood-token');
    expect(getAuthToken(ONBOARDING)).toBeNull();
    expect(await hasStoredAuthToken(DOGFOOD)).toBe(true);
    expect(await hasStoredAuthToken(ONBOARDING)).toBe(false);

    await setAuthToken(ONBOARDING, 'onboarding-token');

    expect(getAuthToken(ONBOARDING)).toBe('onboarding-token');
    expect(getAuthToken(DOGFOOD)).toBeNull();
    expect(await hasStoredAuthToken(DOGFOOD)).toBe(true);
    expect(await hasStoredAuthToken(ONBOARDING)).toBe(true);
  });

  it('copies an unlocked device credential after a verified endpoint change', async () => {
    await setAuthToken(DOGFOOD, 'dogfood-token', 'device-id');
    await copyAuthTokenToEndpoint(DOGFOOD, ONBOARDING);

    expect(getAuthToken(ONBOARDING)).toBe('dogfood-token');
    expect(await hasStoredAuthToken(DOGFOOD)).toBe(true);
    expect(await hasStoredAuthToken(ONBOARDING)).toBe(true);
    await clearAuthToken(null);
    expect(await hasStoredAuthToken(ONBOARDING)).toBe(true);
  });

  it('does not load a stored token until biometric unlock is explicitly enabled', async () => {
    await setAuthToken(DOGFOOD, 'dogfood-token');

    expect(await unlockAuthTokenWithBiometrics(DOGFOOD)).toBe(false);
    expect(getAuthToken(DOGFOOD)).toBe('dogfood-token');
  });

  it('stores the biometric preference for the selected server URL', async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);

    expect(await isBiometricUnlockEnabled(DOGFOOD)).toBe(false);
    expect(await enableBiometricUnlock(DOGFOOD, 'master-password')).toBe(true);

    expect(await isBiometricUnlockEnabled(DOGFOOD)).toBe(true);
    expect(await isBiometricUnlockEnabled(ONBOARDING)).toBe(false);
    expect(mockSetItemAsync).toHaveBeenCalledWith(
      expect.stringContaining('verity.authToken.v2.'),
      expect.stringContaining('master-password'),
      expect.objectContaining({ requireAuthentication: true }),
    );
  });

  it('refreshes the Face ID-protected master password for existing opt-ins', async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
    await enableBiometricUnlock(DOGFOOD);

    expect(await refreshBiometricUnlockSecret(DOGFOOD, 'master-password')).toBe(true);
    const unlockSecret = jest.fn(async (password: string) => ({
      token: password === 'master-password' ? 'fresh-token' : undefined,
    }));

    expect(await unlockServerSecretWithBiometrics(DOGFOOD, unlockSecret)).toBe(true);
    expect(unlockSecret).toHaveBeenCalledWith('master-password');
  });

  it('unlocks the server secret store with the Face ID-protected master password', async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
    await enableBiometricUnlock(DOGFOOD, 'master-password');
    const unlockSecret = jest.fn(async (password: string) => ({
      token: password === 'master-password' ? 'fresh-token' : undefined,
    }));

    expect(await unlockServerSecretWithBiometrics(DOGFOOD, unlockSecret)).toBe(true);

    expect(unlockSecret).toHaveBeenCalledWith('master-password');
    expect(getAuthToken(DOGFOOD)).toBe('fresh-token');
  });

  it('loads only the token for the selected server URL after biometric opt-in', async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
    await setAuthToken(DOGFOOD, 'dogfood-token');
    await setAuthToken(ONBOARDING, 'onboarding-token');
    await clearAuthToken(ONBOARDING);
    expect(await enableBiometricUnlock(DOGFOOD)).toBe(true);

    expect(getAuthToken(DOGFOOD)).toBeNull();
    expect(await unlockAuthTokenWithBiometrics(DOGFOOD)).toBe(true);
    expect(getAuthToken(DOGFOOD)).toBe('dogfood-token');
    expect(getAuthToken(ONBOARDING)).toBeNull();
  });

  it('rejects a protected token whose embedded server origin does not match', async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
    await setAuthToken(DOGFOOD, 'dogfood-token');
    await enableBiometricUnlock(DOGFOOD);
    await clearAuthToken(null);
    const storedToken = [...secureStore.entries()].find(([key]) =>
      /^verity\.authToken\.v2\.[^.]+$/.test(key),
    );
    expect(storedToken).toBeDefined();
    secureStore.set(
      storedToken![0],
      JSON.stringify({ origin: 'https://attacker.example', secret: 'dogfood-token' }),
    );

    expect(await unlockAuthTokenWithBiometrics(DOGFOOD)).toBe(false);
    expect(getAuthToken(DOGFOOD)).toBeNull();
  });

  it('clears only the active server token plus the legacy global key', async () => {
    await setAuthToken(DOGFOOD, 'dogfood-token');
    await setAuthToken(ONBOARDING, 'onboarding-token');

    await clearAuthToken(ONBOARDING);

    expect(await hasStoredAuthToken(ONBOARDING)).toBe(false);
    expect(await hasStoredAuthToken(DOGFOOD)).toBe(true);
    expect(mockDeleteItemAsync).toHaveBeenCalledWith('verity.authToken');
  });

  it('keeps biometric enrollment when a rejected bearer is cleared', async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
    await setAuthToken(DOGFOOD, 'expired-token');
    expect(await enableBiometricUnlock(DOGFOOD, 'master-password')).toBe(true);

    await clearAuthToken(DOGFOOD);

    expect(await isBiometricUnlockEnabled(DOGFOOD)).toBe(true);
  });

  it('clears every Keychain artifact when a new installation forgets an endpoint', async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
    await setAuthToken(DOGFOOD, 'dogfood-token', 'device-id');
    expect(await enableBiometricUnlock(DOGFOOD, 'master-password')).toBe(true);

    await clearStoredAuthState(DOGFOOD);

    expect([...secureStore.keys()].filter((key) => key.startsWith('verity.authToken'))).toEqual([]);
    expect(getAuthToken(DOGFOOD)).toBeNull();
    // Images of the endpoint's sessions kept on the device go with it.
    expect(mockForgetStoredImages).toHaveBeenCalledWith(DOGFOOD);
  });

  it('clears the legacy global credential without a retained server profile', async () => {
    secureStore.set('verity.authToken', 'legacy-token');

    await clearLegacyAuthState();

    expect(secureStore.has('verity.authToken')).toBe(false);
  });

  it('restores a paired device token that was never offered biometric protection', async () => {
    // QR pairing enrolls a bearer and never reaches the biometric opt-in, so the
    // token is persisted unprotected. The silent failure this guards: nothing
    // reads it back at launch, the gate sees an unauthenticated app, and
    // /secret/unlock rejects the device for want of that very bearer — which the
    // unlock form can only report to the operator as a wrong master password.
    await setAuthToken(DOGFOOD, 'paired-token', 'device-id');
    await clearAuthToken(null); // cold start: only the keychain survives

    expect(await restoreUnprotectedAuthToken(DOGFOOD)).toBe(true);
    expect(getAuthToken(DOGFOOD)).toBe('paired-token');
    expect(getAuthTokenId(DOGFOOD)).toBe('device-id');
  });

  it('leaves a Face ID-protected token to the launch prompt', async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
    await setAuthToken(DOGFOOD, 'dogfood-token');
    expect(await enableBiometricUnlock(DOGFOOD)).toBe(true);
    await clearAuthToken(null);

    // A prompt-free restore of an authentication-bound item would hand the token
    // to anyone who opens the app, silently voiding an explicit Face ID opt-in.
    expect(await restoreUnprotectedAuthToken(DOGFOOD)).toBe(false);
    expect(getAuthToken(DOGFOOD)).toBeNull();
  });

  it('refuses a restored token whose embedded server origin does not match', async () => {
    await setAuthToken(DOGFOOD, 'dogfood-token');
    await clearAuthToken(null);
    const storedToken = [...secureStore.entries()].find(([key]) =>
      /^verity\.authToken\.v2\.[^.]+$/.test(key),
    );
    expect(storedToken).toBeDefined();
    secureStore.set(
      storedToken![0],
      JSON.stringify({ origin: 'https://attacker.example', secret: 'dogfood-token' }),
    );

    expect(await restoreUnprotectedAuthToken(DOGFOOD)).toBe(false);
    expect(getAuthToken(DOGFOOD)).toBeNull();
  });

  it('does not load the token after biometric unlock is disabled', async () => {
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
    await setAuthToken(DOGFOOD, 'dogfood-token');
    expect(await enableBiometricUnlock(DOGFOOD)).toBe(true);
    await disableBiometricUnlock(DOGFOOD);

    await clearAuthToken(null);

    expect(await unlockAuthTokenWithBiometrics(DOGFOOD)).toBe(false);
    expect(getAuthToken(DOGFOOD)).toBeNull();
  });

  describe('clearRejectedAuthToken', () => {
    it('forgets a refused bearer in memory and in the keychain', async () => {
      await setAuthToken(DOGFOOD, 'revoked-token', 'old-id');
      await expect(clearRejectedAuthToken(DOGFOOD, 'revoked-token')).resolves.toBe(true);
      expect(getAuthToken(DOGFOOD)).toBeNull();
      expect(getAuthTokenId(DOGFOOD)).toBeNull();
      expect(await hasStoredAuthToken(DOGFOOD)).toBe(false);
    });

    it('keeps the bearer minted after the refused request was sent', async () => {
      // A request sent with the old bearer answers only after the operator
      // unlocked again; its refusal must not remove the new device credential.
      await setAuthToken(DOGFOOD, 'old-token', 'old-id');
      await setAuthToken(DOGFOOD, 'new-token', 'new-id');
      await expect(clearRejectedAuthToken(DOGFOOD, 'old-token')).resolves.toBe(false);
      expect(getAuthToken(DOGFOOD)).toBe('new-token');
      expect(getAuthTokenId(DOGFOOD)).toBe('new-id');
      expect(await hasStoredAuthToken(DOGFOOD)).toBe(true);
    });

    it('does not let an in-flight delete remove a bearer written after it', async () => {
      await setAuthToken(DOGFOOD, 'revoked-token', 'old-id');
      let releaseDelete!: () => void;
      mockDeleteItemAsync.mockImplementationOnce(async (key: string) => {
        await new Promise<void>((resolve) => (releaseDelete = resolve));
        secureStore.delete(key);
      });
      const clearing = clearRejectedAuthToken(DOGFOOD, 'revoked-token');
      await new Promise((resolve) => setTimeout(resolve, 0));
      const writing = setAuthToken(DOGFOOD, 'new-token', 'new-id');
      // Give the write every chance to land before the delete finishes.
      await new Promise((resolve) => setTimeout(resolve, 0));
      releaseDelete();
      await Promise.all([clearing, writing]);

      await clearAuthToken(null); // cold start: only the keychain survives
      expect(await restoreUnprotectedAuthToken(DOGFOOD)).toBe(true);
      expect(getAuthToken(DOGFOOD)).toBe('new-token');
      expect(getAuthTokenId(DOGFOOD)).toBe('new-id');
    });

    it('does not let Face ID enrollment write a bearer past an in-flight delete', async () => {
      mockHasHardwareAsync.mockResolvedValue(true);
      mockIsEnrolledAsync.mockResolvedValue(true);
      await setAuthToken(DOGFOOD, 'revoked-token', 'old-id');
      let releaseDelete!: () => void;
      mockDeleteItemAsync.mockImplementationOnce(async (key: string) => {
        await new Promise<void>((resolve) => (releaseDelete = resolve));
        secureStore.delete(key);
      });
      const clearing = clearRejectedAuthToken(DOGFOOD, 'revoked-token');
      await new Promise((resolve) => setTimeout(resolve, 0));
      // The re-unlock adopted a new bearer but its own write has not landed yet.
      const writing = setAuthToken(DOGFOOD, 'new-token', 'new-id');
      mockSetItemAsync.mockClear();
      const enabling = enableBiometricUnlock(DOGFOOD);
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Written now, the Face ID-protected bearer would be removed by the delete
      // still pending ahead of it.
      expect(mockSetItemAsync).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('new-token'),
        expect.anything(),
      );
      releaseDelete();
      await expect(enabling).resolves.toBe(true);
      await Promise.all([clearing, writing]);
      expect([...secureStore.values()].some((value) => value.includes('new-token'))).toBe(true);
      mockHasHardwareAsync.mockResolvedValue(false);
      mockIsEnrolledAsync.mockResolvedValue(false);
    });

    it('ignores a refusal from another server', async () => {
      await setAuthToken(DOGFOOD, 'shared-token');
      await expect(clearRejectedAuthToken(ONBOARDING, 'shared-token')).resolves.toBe(false);
      expect(getAuthToken(DOGFOOD)).toBe('shared-token');
    });
  });
});
