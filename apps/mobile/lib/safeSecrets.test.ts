import { createHash, generateKeyPairSync } from 'node:crypto';
import { VerityApiError, type SafeSecret, type VerityClient } from '@verity/mobile';

import {
  createSafeSecret,
  replaceSafeSecretValue,
  SafeKeyChangedError,
  safeKeyChanged,
  usableSecretCount,
} from './safeSecrets';

const mockItems = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockItems.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    mockItems.set(key, value);
  },
}));
let mockIds = 0;
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: async (_algorithm: string, text: string) =>
    jest.requireActual('node:crypto').createHash('sha256').update(text).digest('hex'),
  getRandomBytes: (length: number) =>
    new Uint8Array(jest.requireActual('node:crypto').randomBytes(length)),
  randomUUID: () => `secret-${(mockIds += 1)}`,
}));
jest.mock('./serverProfile', () => ({ getServerProfile: () => ({ serverId: 'server-1' }) }));

function safePublicKey(): string {
  const { publicKey } = generateKeyPairSync('x25519');
  return Buffer.from(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)).toString(
    'base64',
  );
}

const stored = (overrides: Partial<SafeSecret> = {}): SafeSecret => ({
  id: 'secret-1',
  name: 'TOKEN',
  usage: 'code',
  owner: 'project',
  ownedByYou: false,
  version: 1,
  reference: 'TOKEN',
  createdBy: 'anna',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedBy: 'anna',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

function client(publicKey: () => string) {
  const create = jest.fn(async (_projectId: string, input: { id: string }) =>
    stored({ id: input.id }),
  );
  const replace = jest.fn(async () => stored({ version: 2 }));
  return {
    create,
    replace,
    client: {
      liveBaseUrl: () => 'https://verity.example',
      safeSecrets: {
        importKey: async () => ({ keyId: 'imp_1', publicKey: publicKey() }),
        create,
        replace,
      },
    } as unknown as VerityClient,
  };
}

beforeEach(() => {
  mockItems.clear();
  mockIds = 0;
});

describe('the pinned Safe key', () => {
  it('pins the first key per server and pauses saving when another one appears', async () => {
    let key = safePublicKey();
    const { client: verity, create } = client(() => key);
    await createSafeSecret(verity, {
      projectId: 'shop',
      viewerId: 'anna',
      name: 'TOKEN',
      value: 'v',
      usage: 'code',
    });
    const fingerprint = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex');
    expect([...mockItems.values()]).toEqual([fingerprint]);
    expect(await safeKeyChanged(verity, 'shop')).toBe(false);

    key = safePublicKey();
    expect(await safeKeyChanged(verity, 'shop')).toBe(true);
    await expect(
      createSafeSecret(verity, {
        projectId: 'shop',
        viewerId: 'anna',
        name: 'OTHER',
        value: 'v',
        usage: 'code',
      }),
    ).rejects.toBeInstanceOf(SafeKeyChangedError);
    // Nothing reached the Server under the unknown key, and the pin stays.
    expect(create).toHaveBeenCalledTimes(1);
    expect([...mockItems.values()]).toEqual([fingerprint]);
  });
});

describe('saving', () => {
  it('encrypts a new value under a fresh ID and retries once when the ID is taken', async () => {
    const key = safePublicKey();
    const { client: verity, create } = client(() => key);
    create.mockRejectedValueOnce(new VerityApiError(409, 'taken', { code: 'secret_id_taken' }));
    await createSafeSecret(verity, {
      projectId: 'shop',
      viewerId: 'anna',
      name: 'TOKEN',
      value: 'sk_live',
      usage: 'owner',
    });
    expect(create.mock.calls.map(([, input]) => input.id)).toEqual(['secret-1', 'secret-2']);
    const [, sent] = create.mock.calls[1]!;
    expect(sent).toMatchObject({ name: 'TOKEN', usage: 'owner', importKeyId: 'imp_1' });
    // Only the envelope leaves the device, never the value.
    expect(JSON.stringify(sent)).not.toContain('sk_live');
  });

  it('binds a replacement to the next version', async () => {
    const key = safePublicKey();
    const { client: verity, replace } = client(() => key);
    await replaceSafeSecretValue(verity, {
      projectId: 'shop',
      viewerId: 'anna',
      secret: stored({ version: 4 }),
      value: 'new',
    });
    expect(replace).toHaveBeenCalledWith(
      'shop',
      'secret-1',
      expect.objectContaining({ version: 5, importKeyId: 'imp_1' }),
    );
  });
});

it('counts the secrets an invited person could use, never "Only me" ones', () => {
  const secrets = [{ usage: 'everyone' }, { usage: 'code' }, { usage: 'owner' }] as const;
  expect(usableSecretCount(secrets, { canExecute: false, canCode: false })).toBe(0);
  expect(usableSecretCount(secrets, { canExecute: true, canCode: false })).toBe(1);
  expect(usableSecretCount(secrets, { canExecute: true, canCode: true })).toBe(2);
});
