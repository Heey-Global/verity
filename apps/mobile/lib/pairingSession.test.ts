const clients: Array<{
  opts: { getToken?: () => string | null | undefined };
  fetchOnboardingStatus: jest.Mock;
}> = [];
const mockEnroll = jest.fn();
const mockRedeem = jest.fn();
const mockStatus = jest.fn();

let mockAnnounceProofs = false;
jest.mock('@verity/mobile', () => ({
  ...jest.requireActual<typeof import('@verity/mobile')>('@verity/mobile'),
  VerityClient: class {
    opts: { getToken?: () => string | null | undefined };
    fetchOnboardingStatus = jest.fn(() => mockStatus());
    fetchPairingIdentity = jest.fn(() =>
      Promise.resolve({
        identityKey: 'identity-key',
        serverId: 'server-id',
        signature: 'signature',
        ...(mockAnnounceProofs ? { installationProof: 1 } : {}),
      }),
    );
    enrollPairingInvitation = mockEnroll;
    redeemPairingCode = mockRedeem;
    constructor(opts: { getToken?: () => string | null | undefined }) {
      this.opts = opts;
      clients.push(this);
    }
  },
}));
jest.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(32).fill(1) }));
const mockSecureItems = new Map<string, string>();
const mockSecureOptions = new Map<string, unknown>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 'after-first-unlock',
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'after-first-unlock-this-device-only',
  getItemAsync: (key: string) => Promise.resolve(mockSecureItems.get(key) ?? null),
  setItemAsync: (key: string, value: string, options?: unknown) => {
    mockSecureItems.set(key, value);
    mockSecureOptions.set(key, options);
    return Promise.resolve();
  },
  deleteItemAsync: (key: string) => {
    mockSecureItems.delete(key);
    return Promise.resolve();
  },
}));
jest.mock('./pinnedTransport', () => ({
  createPinnedFetch: () => jest.fn(),
  verifyPairedIdentity: jest.fn().mockResolvedValue(undefined),
}));
const mockSetAuthToken = jest.fn();
const mockClearStoredAuthState = jest.fn();
const mockSetBaseUrl = jest.fn();
const mockSaveProfile = jest.fn();
jest.mock('./authToken', () => ({
  setAuthToken: (...args: unknown[]) => mockSetAuthToken(...args),
  clearStoredAuthState: (...args: unknown[]) => mockClearStoredAuthState(...args),
  copyAuthTokenToEndpoint: jest.fn(),
}));
jest.mock('./client', () => ({
  setVerityBaseUrl: (...args: unknown[]) => mockSetBaseUrl(...args),
}));
jest.mock('./deviceLabel', () => ({ deviceLabel: () => 'iPad' }));
jest.mock('./serverProfile', () => ({
  profileFromPairing: (_payload: unknown, url: string) => ({ activeUrl: url }),
  saveServerProfile: (...args: unknown[]) => mockSaveProfile(...args),
  getServerProfile: jest.fn(),
  selectServerEndpoint: jest.fn(),
  addServerEndpoint: jest.fn(),
}));

import { establishPairing } from './pairingSession';

beforeEach(() => {
  clients.length = 0;
  mockEnroll.mockReset().mockResolvedValue({ token: 'new-device-token', tokenId: 'device-id' });
  mockRedeem.mockReset().mockResolvedValue({
    bootstrapToken: 'bootstrap-token',
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
  mockStatus.mockReset().mockResolvedValue({ complete: true });
  mockSetAuthToken.mockReset().mockResolvedValue(true);
  mockClearStoredAuthState.mockReset().mockResolvedValue(undefined);
  mockSetBaseUrl.mockReset().mockResolvedValue(undefined);
  mockSaveProfile.mockReset().mockResolvedValue(undefined);
  mockSecureItems.clear();
  mockAnnounceProofs = false;
});

it('proves the installation with a device-only Keychain key when the server takes proofs', async () => {
  mockAnnounceProofs = true;
  await establishPairing(
    {
      version: 1,
      kind: 'device',
      serverId: 'server-id',
      identityKey: 'identity-key',
      tlsPin: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      pairingCode: 'device-pairing-code-0123456789',
      suggestedUrl: 'https://verity.example:8082',
      expiresAt: '2099-01-01T00:00:00.000Z',
    },
    'https://verity.example:8082',
  );
  const [code, enrollmentId, , proof] = mockEnroll.mock.calls[0] as [
    string,
    string,
    string,
    { publicKey: string; signature: string },
  ];
  const { enrollmentProofMessage } =
    jest.requireActual<typeof import('@verity/mobile')>('@verity/mobile');
  const { createPublicKey, verify } =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  const message = enrollmentProofMessage({
    serverId: 'server-id',
    enrollmentId,
    code,
    browser: false,
  });
  const key = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: proof.publicKey },
    format: 'jwk',
  });
  expect(verify(null, Buffer.from(message), key, Buffer.from(proof.signature, 'base64url'))).toBe(
    true,
  );
  // Out of backups: a phone restored from this one's backup is another installation.
  expect(mockSecureOptions.get('verity.installationKey.v1.server-id')).toEqual({
    keychainAccessible: 'after-first-unlock-this-device-only',
  });
  // Not marked bound: only the server knows whether it kept the key, and the
  // launch-time binding asks it.
  expect(mockSecureItems.has('verity.installationKeyBound.v1.server-id')).toBe(false);
});

it('enrolls a device even when an installer bootstrap is retained for the same server', async () => {
  mockStatus.mockRejectedValueOnce(new TypeError('temporary network failure'));
  await expect(
    establishPairing(
      {
        version: 1,
        kind: 'installer',
        serverId: 'server-id',
        identityKey: 'identity-key',
        tlsPin: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        pairingCode: 'installer-pairing-code-0123456789',
        suggestedUrl: 'https://verity.example:8082',
        expiresAt: '2099-01-01T00:00:00.000Z',
      },
      'https://verity.example:8082',
    ),
  ).rejects.toThrow('temporary network failure');

  await establishPairing(
    {
      version: 1,
      kind: 'device',
      serverId: 'server-id',
      identityKey: 'identity-key',
      tlsPin: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      pairingCode: 'device-pairing-code-0123456789',
      suggestedUrl: 'https://verity.example:8082',
      expiresAt: '2099-01-01T00:00:00.000Z',
    },
    'https://verity.example:8082',
  );

  expect(mockRedeem).toHaveBeenCalledTimes(1);
  expect(mockEnroll).toHaveBeenCalledTimes(1);
  expect(mockClearStoredAuthState).toHaveBeenCalledWith('https://verity.example:8082');
  expect(mockSecureItems.size).toBe(0);
  expect(mockSetAuthToken).toHaveBeenCalledWith(
    'https://verity.example:8082',
    'new-device-token',
    'device-id',
  );
});

it('uses the newly enrolled bearer for the post-pairing status request', async () => {
  await establishPairing(
    {
      version: 1,
      kind: 'device',
      serverId: 'server-id',
      identityKey: 'identity-key',
      tlsPin: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      pairingCode: 'abcdefghijklmnopqrstuvwxyz_0123456789',
      suggestedUrl: 'https://verity.example:8082',
      expiresAt: '2099-01-01T00:00:00.000Z',
    },
    'https://verity.example:8082',
  );

  expect(clients).toHaveLength(2);
  expect(clients[1]?.opts.getToken?.()).toBe('new-device-token');
  expect(clients[0]?.fetchOnboardingStatus).not.toHaveBeenCalled();
  expect(clients[1]?.fetchOnboardingStatus).toHaveBeenCalledTimes(1);
  expect(mockClearStoredAuthState).toHaveBeenCalledWith('https://verity.example:8082');
});

it('keeps the verified profile and enrolled token when the final status read fails', async () => {
  mockStatus.mockRejectedValue(new TypeError('temporary network failure'));
  await expect(
    establishPairing(
      {
        version: 1,
        kind: 'device',
        serverId: 'server-id',
        identityKey: 'identity-key',
        tlsPin: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        pairingCode: 'abcdefghijklmnopqrstuvwxyz_0123456789',
        suggestedUrl: 'https://verity.example:8082',
        expiresAt: '2099-01-01T00:00:00.000Z',
      },
      'https://verity.example:8082',
    ),
  ).rejects.toThrow('temporary network failure');
  expect(mockSecureItems.size).toBe(1);
  expect(mockSaveProfile).toHaveBeenCalledTimes(1);
  expect(mockSetBaseUrl).toHaveBeenCalledWith('https://verity.example:8082');
  expect(mockSetAuthToken).toHaveBeenCalledWith(
    'https://verity.example:8082',
    'new-device-token',
    'device-id',
  );
  mockStatus.mockResolvedValue({ complete: true });
  await establishPairing(
    {
      version: 1,
      kind: 'device',
      serverId: 'server-id',
      identityKey: 'identity-key',
      tlsPin: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      pairingCode: 'abcdefghijklmnopqrstuvwxyz_0123456789',
      suggestedUrl: 'https://verity.example:8082',
      expiresAt: '2099-01-01T00:00:00.000Z',
    },
    'https://verity.example:8082',
  );
  expect(mockEnroll).toHaveBeenCalledTimes(1);
  expect(mockSaveProfile).toHaveBeenCalledTimes(2);
  expect(mockSecureItems.size).toBe(0);
});

it('does not configure local routing when enrollment is rejected', async () => {
  mockEnroll.mockRejectedValue(new Error('invalid or expired pairing invitation'));
  await expect(
    establishPairing(
      {
        version: 1,
        kind: 'device',
        serverId: 'server-id',
        identityKey: 'identity-key',
        tlsPin: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        pairingCode: 'abcdefghijklmnopqrstuvwxyz_0123456789',
        suggestedUrl: 'https://verity.example:8082',
        expiresAt: '2099-01-01T00:00:00.000Z',
      },
      'https://verity.example:8082',
    ),
  ).rejects.toThrow('invalid or expired pairing invitation');
  expect(mockSetAuthToken).not.toHaveBeenCalled();
  expect(mockSaveProfile).not.toHaveBeenCalled();
  expect(mockSetBaseUrl).not.toHaveBeenCalled();
});

it('keeps the enrollment retry record when the device credential cannot be persisted', async () => {
  mockSetAuthToken.mockResolvedValue(false);
  await expect(
    establishPairing(
      {
        version: 1,
        kind: 'device',
        serverId: 'server-id',
        identityKey: 'identity-key',
        tlsPin: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        pairingCode: 'persistent-attempt-code-0123456789',
        suggestedUrl: 'https://verity.example:8082',
        expiresAt: '2099-01-01T00:00:00.000Z',
      },
      'https://verity.example:8082',
    ),
  ).rejects.toThrow('Could not save the device credential');
  expect(mockSecureItems.size).toBe(1);
  expect(mockSaveProfile).not.toHaveBeenCalled();
});
