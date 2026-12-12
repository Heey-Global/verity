import {
  createHash,
  createHmac,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { ml_kem768_x25519 as XWing } from '@noble/post-quantum/hybrid.js';
import { VerityApiError, type SafeSecret, type VerityClient } from '@verity/mobile';

import {
  createSafeSecret,
  replaceSafeSecretValue,
  pinnedSafeIdentity,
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

const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');

/**
 * A Safe with an X25519 and a hybrid import key, answering the upgrade challenge as
 * ADR 0037 specifies, written with node:crypto rather than the app's @noble code.
 */
function hybridSafe() {
  const classic = generateKeyPairSync('x25519');
  const classicKey = Buffer.from(
    classic.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32),
  );
  const hybridKey = {
    keyId: 'imp_2',
    publicKey: Buffer.from(XWing.keygen(randomBytes(32)).publicKey).toString('base64'),
  };
  return {
    classic: { keyId: 'imp_1', publicKey: classicKey.toString('base64') },
    hybrid: hybridKey,
    /** The proof for `key`, which a test may swap for another key. */
    answer(challenge: string, key = hybridKey) {
      const peer = Buffer.from(challenge, 'base64');
      const shared = diffieHellman({
        privateKey: classic.privateKey,
        publicKey: createPublicKey({
          key: Buffer.concat([SPKI_X25519, peer]),
          format: 'der',
          type: 'spki',
        }),
      });
      const macKey = Buffer.from(
        hkdfSync(
          'sha256',
          shared,
          Buffer.concat([peer, classicKey]),
          'verity-safe-import-upgrade/v1',
          32,
        ),
      );
      const text = `verity-safe-import-upgrade/v1\n${JSON.stringify({ keyId: key.keyId, publicKey: key.publicKey })}`;
      return {
        key,
        proof: createHmac('sha256', macKey).update(text, 'utf8').digest('base64'),
      };
    },
  };
}

function client(publicKey: () => string, hybrid: (challenge: string) => unknown = () => undefined) {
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
        hybridImportKey: async (_projectId: string, challenge: string) => hybrid(challenge),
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

describe('the hybrid Safe key (ADR 0037)', () => {
  const save = (verity: VerityClient, name = 'TOKEN') =>
    createSafeSecret(verity, {
      projectId: 'shop',
      viewerId: 'anna',
      name,
      value: 'v',
      usage: 'code',
    });
  const pin = (key: string) =>
    createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex');

  it('moves a pinned X25519 key to the hybrid key the Safe vouches for', async () => {
    const safe = hybridSafe();
    let offered = false;
    const { client: verity, create } = client(
      () => safe.classic.publicKey,
      (challenge) => (offered ? safe.answer(challenge) : undefined),
    );
    await save(verity);
    expect(create.mock.calls[0]![1]).toMatchObject({
      importKeyId: 'imp_1',
      envelope: { version: 1 },
    });

    offered = true;
    await save(verity, 'OTHER');
    expect(create.mock.calls[1]![1]).toMatchObject({
      importKeyId: 'imp_2',
      envelope: { version: 2, suite: 'XWING-HKDF-SHA256-AES256GCM' },
    });
    expect([...mockItems.values()].sort()).toEqual(
      [pin(safe.classic.publicKey), pin(safe.hybrid.publicKey)].sort(),
    );
  });

  // The Server sees the X25519 public key too. Without a proof it could pair that key
  // with an ML-KEM key of its own, and the device would pin it.
  it('refuses a hybrid key whose ML-KEM part the Safe did not vouch for', async () => {
    const safe = hybridSafe();
    const forged = Buffer.from(safe.hybrid.publicKey, 'base64');
    forged[0] = forged[0]! ^ 1;
    const swapped = { keyId: 'imp_2', publicKey: forged.toString('base64') };
    let offer: ((challenge: string) => unknown) | undefined;
    const { client: verity, create } = client(
      () => safe.classic.publicKey,
      (challenge) => offer?.(challenge),
    );
    await save(verity);
    // The forged key with the proof the Safe gave for its own key.
    offer = (challenge) => ({ ...safe.answer(challenge), key: swapped });
    await expect(save(verity, 'OTHER')).rejects.toBeInstanceOf(SafeKeyChangedError);
    // A proof computed for the forged key by anyone but the Safe fails as well.
    offer = () => ({ key: swapped, proof: randomBytes(32).toString('base64') });
    await expect(save(verity, 'OTHER')).rejects.toBeInstanceOf(SafeKeyChangedError);
    expect(create).toHaveBeenCalledTimes(1);
    expect([...mockItems.values()]).toEqual([pin(safe.classic.publicKey)]);
  });

  it('never falls back to the X25519 key once the hybrid key is pinned', async () => {
    const safe = hybridSafe();
    let offered = true;
    const { client: verity, create } = client(
      () => safe.classic.publicKey,
      (challenge) => (offered ? safe.answer(challenge) : undefined),
    );
    await save(verity);
    // First use pins the hybrid key directly.
    expect([...mockItems.values()]).toEqual([pin(safe.hybrid.publicKey)]);
    offered = false;
    expect(await safeKeyChanged(verity, 'shop')).toBe(true);
    await expect(save(verity, 'OTHER')).rejects.toBeInstanceOf(SafeKeyChangedError);
    expect(create).toHaveBeenCalledTimes(1);
  });

  // A Safe that is down answers the hybrid request with 404 too; that is no tampering.
  it('reports an unavailable Safe as such, not as a changed key', async () => {
    const safe = hybridSafe();
    let down = false;
    const { client: verity } = client(
      () => {
        if (down) throw new VerityApiError(503, 'unavailable', { code: 'safe_unavailable' });
        return safe.classic.publicKey;
      },
      (challenge) => (down ? undefined : safe.answer(challenge)),
    );
    await save(verity);
    down = true;
    await expect(save(verity, 'OTHER')).rejects.toMatchObject({ code: 'safe_unavailable' });
  });

  it('pins no hybrid key of the wrong size', async () => {
    const safe = hybridSafe();
    const { client: verity } = client(
      () => safe.classic.publicKey,
      (challenge) => safe.answer(challenge, safe.classic),
    );
    await expect(save(verity)).rejects.toBeInstanceOf(SafeKeyChangedError);
    expect(mockItems.size).toBe(0);
  });

  it('reports another hybrid key than the pinned one as changed', async () => {
    const first = hybridSafe();
    let safe = first;
    const { client: verity } = client(
      () => safe.classic.publicKey,
      (challenge) => safe.answer(challenge),
    );
    await save(verity);
    safe = hybridSafe();
    expect(await safeKeyChanged(verity, 'shop')).toBe(true);
  });
});

describe('the Safe identity for device statements (ADR 0038)', () => {
  const pin = (key: string) =>
    createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex');

  it('names the X25519 key, proven by the Safe when only the hybrid key is pinned', async () => {
    const safe = hybridSafe();
    const { client: verity } = client(
      () => safe.classic.publicKey,
      (challenge) => safe.answer(challenge),
    );
    expect(await pinnedSafeIdentity(verity, 'shop')).toBe(pin(safe.classic.publicKey));
    // The X25519 pin now holds, so a later Server cannot swap that key either.
    expect([...mockItems.values()].sort()).toEqual(
      [pin(safe.classic.publicKey), pin(safe.hybrid.publicKey)].sort(),
    );
  });

  // The Server hands out the X25519 key; without the Safe's proof for the pinned hybrid
  // key it could name another Safe, and devices would sign statements for it.
  it('refuses an X25519 key the pinned Safe did not vouch for', async () => {
    const safe = hybridSafe();
    let classic = safe.classic.publicKey;
    const { client: verity } = client(
      () => classic,
      (challenge) => safe.answer(challenge),
    );
    // First use pins the hybrid key only.
    expect(await safeKeyChanged(verity, 'shop')).toBe(false);
    classic = safePublicKey();
    await expect(pinnedSafeIdentity(verity, 'shop')).rejects.toBeInstanceOf(SafeKeyChangedError);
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

  // ADR 0038: the signature covers exactly the binding and envelope that are sent.
  it('sends a protected value with the signature over what it sends', async () => {
    const key = safePublicKey();
    const { client: verity, replace } = client(() => key);
    const approval = { statement: { approvalId: 'signed' }, signature: 'sig' } as never;
    const sign = jest.fn(async () => approval);
    await replaceSafeSecretValue(verity, {
      projectId: 'shop',
      viewerId: 'anna',
      secret: stored({ version: 4 }),
      value: 'new',
      sign,
      protected: true,
    });
    const sent = (replace.mock.calls[0] as unknown[])[2] as { envelope: unknown };
    expect(sign).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'shop', secretId: 'secret-1', version: 5 }),
      sent.envelope,
    );
    expect(sent).toMatchObject({ version: 5, approval });
  });

  // Its protection may not be known yet when the sheet saves; the Server then says so.
  it('signs the same envelope when the Server asks for a signature', async () => {
    const key = safePublicKey();
    const { client: verity, replace } = client(() => key);
    replace.mockRejectedValueOnce(
      new VerityApiError(409, 'protected', { code: 'secret_value_approval_required' }),
    );
    const approval = { statement: { approvalId: 'signed' }, signature: 'sig' } as never;
    const sign = jest.fn(async () => approval);
    await replaceSafeSecretValue(verity, {
      projectId: 'shop',
      viewerId: 'anna',
      secret: stored({ version: 4 }),
      value: 'new',
      sign,
    });
    const [first, second] = replace.mock.calls.map(
      (call) => (call as unknown[])[2] as { envelope: unknown; approval?: unknown },
    );
    expect(first?.approval).toBeUndefined();
    expect(second).toMatchObject({ envelope: first?.envelope, approval });
  });
});

it('counts the secrets an invited person could use, never "Only me" ones', () => {
  const secrets = [{ usage: 'everyone' }, { usage: 'code' }, { usage: 'owner' }] as const;
  expect(usableSecretCount(secrets, { canExecute: false, canCode: false })).toBe(0);
  expect(usableSecretCount(secrets, { canExecute: true, canCode: false })).toBe(1);
  expect(usableSecretCount(secrets, { canExecute: true, canCode: true })).toBe(2);
});
