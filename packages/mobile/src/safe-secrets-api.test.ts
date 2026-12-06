import {
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import {
  safeImportBindingText as contractBindingText,
  safeImportKdfInfo,
  type SafeImportBinding as ContractBinding,
} from '@verity/secret-contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  safeImportBindingText,
  safeImportKeyFingerprint,
  safeSecretsClient,
  sealForSafe,
  type SafeImportBinding,
} from './safe-secrets-api.js';

const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');

/** The Safe's side, from node:crypto rather than @noble, so the two cannot drift together. */
function safeKeyPair() {
  const pair = generateKeyPairSync('x25519');
  const publicKey = Buffer.from(
    pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32),
  );
  return { privateKey: pair.privateKey, publicKey: publicKey.toString('base64') };
}

function openAsSafe(
  privateKey: ReturnType<typeof createPrivateKey>,
  publicKey: string,
  binding: ContractBinding,
  envelope: { enc: string; ciphertext: string },
): string {
  const enc = Buffer.from(envelope.enc, 'base64');
  const recipient = Buffer.from(publicKey, 'base64');
  const shared = diffieHellman({
    privateKey,
    publicKey: createPublicKey({
      key: Buffer.concat([SPKI_X25519, enc]),
      format: 'der',
      type: 'spki',
    }),
  });
  const okm = Buffer.from(
    hkdfSync('sha256', shared, Buffer.concat([enc, recipient]), safeImportKdfInfo(binding), 44),
  );
  const sealed = Buffer.from(envelope.ciphertext, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', okm.subarray(0, 32), okm.subarray(32));
  decipher.setAAD(Buffer.from(contractBindingText(binding), 'utf8'));
  decipher.setAuthTag(sealed.subarray(-16));
  return Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]).toString(
    'utf8',
  );
}

const binding: SafeImportBinding = {
  projectId: 'shop',
  secretId: 'secret-1',
  name: 'STRIPE_SECRET_KEY',
  owner: { kind: 'project', projectId: 'shop' },
  version: 1,
  importKeyId: 'imp_1',
};
const random = (length: number) => new Uint8Array(randomBytes(length));

describe('sealForSafe', () => {
  it('produces an envelope the Safe opens as exactly this binding', () => {
    const safe = safeKeyPair();
    const key = { keyId: 'imp_1', publicKey: safe.publicKey };
    const value = 'sk_live_ä€😀';
    const envelope = sealForSafe(key, binding, value, random);
    expect(envelope).toMatchObject({ version: 1, suite: 'X25519-HKDF-SHA256-AES256GCM' });
    expect(openAsSafe(safe.privateKey, safe.publicKey, binding, envelope)).toBe(value);
    // Another secret, version or owner fails, so the Server cannot redirect the value.
    for (const other of [
      { ...binding, secretId: 'secret-2' },
      { ...binding, version: 2 },
      { ...binding, owner: { kind: 'person' as const, personId: 'anna' } },
    ])
      expect(() => openAsSafe(safe.privateKey, safe.publicKey, other, envelope)).toThrow();
  });

  it('binds the same canonical text as the contracts, for both owner kinds', () => {
    for (const owner of [
      { kind: 'project' as const, projectId: 'shop' },
      { kind: 'person' as const, personId: '00000000-0000-4000-8000-000000000001' },
    ]) {
      const bound = { ...binding, owner };
      expect(safeImportBindingText(bound)).toBe(contractBindingText(bound));
    }
  });

  it('uses a fresh key for every envelope and refuses a broken random source', () => {
    const safe = safeKeyPair();
    const key = { keyId: 'imp_1', publicKey: safe.publicKey };
    const first = sealForSafe(key, binding, 'same', random);
    const second = sealForSafe(key, binding, 'same', random);
    expect(first.enc).not.toBe(second.enc);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(() => sealForSafe(key, binding, 'value', (length) => new Uint8Array(length))).toThrow(
      /random/u,
    );
    expect(() =>
      sealForSafe({ keyId: 'imp_1', publicKey: 'AAAA' }, binding, 'value', random),
    ).toThrow(/unexpected length/u);
  });
});

describe('safeImportKeyFingerprint', () => {
  it('is the SHA-256 of the decoded key, not of its text', () => {
    const { publicKey } = safeKeyPair();
    expect(safeImportKeyFingerprint(publicKey)).toBe(
      createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex'),
    );
    expect(() => safeImportKeyFingerprint('AAAA')).toThrow();
  });
});

describe('safeSecretsClient', () => {
  it('sends the seen version and never a value in clear', async () => {
    const request = vi.fn<(path: string, init: unknown) => Promise<Response>>(async () =>
      Response.json({
        id: 'secret-1',
        name: 'TOKEN',
        usage: 'everyone',
        owner: 'project',
        ownedByYou: false,
        version: 2,
        reference: 'TOKEN',
        createdBy: 'anna',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedBy: 'anna',
        updatedAt: '2026-12-01T00:00:00.000Z',
      }),
    );
    const client = safeSecretsClient(request);
    await client.changeUsage('shop', 'secret-1', { version: 1, usage: 'everyone' });
    expect(request).toHaveBeenLastCalledWith(
      '/projects/shop/safe-secrets/secret-1/usage',
      expect.objectContaining({ method: 'PUT', body: '{"version":1,"usage":"everyone"}' }),
    );
    request.mockResolvedValueOnce(Response.json({ sharedWith: ['web'] }));
    await expect(client.share('shop', 'secret-1', 'web')).resolves.toEqual({
      sharedWith: ['web'],
    });
    expect(request).toHaveBeenLastCalledWith('/projects/shop/safe-secrets/secret-1/shares/web', {
      method: 'PUT',
    });
  });
});
