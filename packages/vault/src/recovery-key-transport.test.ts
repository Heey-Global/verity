import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  RecoveryKeyTransportError,
  createRecoveryKeyTransportKey,
  openRecoveryKey,
  recoveryKeyProof,
  sealRecoveryKey,
} from './recovery-key-transport.js';

const vector = JSON.parse(
  readFileSync(
    new URL('../../secret-contracts/test-vectors/recovery-key-transport-v1.json', import.meta.url),
    'utf8',
  ),
) as {
  keySeed: string;
  sealSeed: string;
  id: string;
  recoveryKey: string;
  publicKey: string;
  enc: string;
  ciphertext: string;
  proof: string;
};
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
const id = randomUUID();

describe('recovery key transfer', () => {
  // The app checks the same file, so neither side can change the construction alone.
  it('matches the vector shared with the app', () => {
    const key = createRecoveryKeyTransportKey(bytes(vector.keySeed));
    expect(key.publicKey).toBe(vector.publicKey);
    const sealed = sealRecoveryKey(
      key.publicKey,
      'offer',
      vector.id,
      vector.recoveryKey,
      bytes(vector.sealSeed),
    );
    expect(sealed).toEqual({ enc: vector.enc, ciphertext: vector.ciphertext });
    expect(openRecoveryKey(key, 'offer', vector.id, sealed)).toBe(vector.recoveryKey);
    expect(recoveryKeyProof(vector.id, vector.recoveryKey)).toBe(vector.proof);
  });

  it('opens only for its key, purpose and ID, and only unchanged', () => {
    const key = createRecoveryKeyTransportKey();
    const sealed = sealRecoveryKey(key.publicKey, 'offer', id, 'recovery');
    const flipped = Buffer.from(sealed.ciphertext, 'base64');
    flipped[0]! ^= 1;
    const refused = [
      () => openRecoveryKey(createRecoveryKeyTransportKey(), 'offer', id, sealed),
      () => openRecoveryKey(key, 'probe', id, sealed),
      () => openRecoveryKey(key, 'offer', randomUUID(), sealed),
      () =>
        openRecoveryKey(key, 'offer', id, { ...sealed, ciphertext: flipped.toString('base64') }),
      () => openRecoveryKey(key, 'offer', id, { ...sealed, ciphertext: 'AAAA' }),
      () => sealRecoveryKey('AAAA', 'offer', id, 'recovery'),
    ];
    for (const attempt of refused) expect(attempt).toThrow(RecoveryKeyTransportError);
    expect(openRecoveryKey(key, 'offer', id, sealed)).toBe('recovery');
  });
});
