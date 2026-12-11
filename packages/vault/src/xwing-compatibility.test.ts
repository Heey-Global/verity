import { readFileSync } from 'node:fs';
import { ml_kem768_x25519 as XWing } from '@noble/post-quantum/hybrid.js';
import { describe, expect, it } from 'vitest';

const vector = JSON.parse(
  readFileSync(
    new URL('../../secret-contracts/test-vectors/xwing-reference.json', import.meta.url),
    'utf8',
  ),
) as { seed: string; eseed: string; sk: string; pk: string; ct: string; ss: string };
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));

describe('X-Wing dependency compatibility', () => {
  // A new library can roundtrip its own incompatible format: pin independent bytes instead.
  it('retains the reference key, capsule and secret after the legacy alias is removed', () => {
    const keys = XWing.keygen(bytes(vector.seed));
    expect(keys.secretKey).toEqual(bytes(vector.sk));
    expect(keys.publicKey).toEqual(bytes(vector.pk));
    expect(XWing.getPublicKey(bytes(vector.sk))).toEqual(bytes(vector.pk));
    const sealed = XWing.encapsulate(keys.publicKey, bytes(vector.eseed));
    expect(sealed.cipherText).toEqual(bytes(vector.ct));
    expect(sealed.sharedSecret).toEqual(bytes(vector.ss));
    expect(XWing.decapsulate(bytes(vector.ct), bytes(vector.sk))).toEqual(bytes(vector.ss));
  });

  // Envelope authentication also rejects a changed capsule, so test the KEM boundary directly.
  it('refuses a low-order X25519 component before envelope authentication', () => {
    const capsule = bytes(vector.ct);
    capsule.fill(0, capsule.length - 32);
    expect(() => XWing.decapsulate(capsule, bytes(vector.sk))).toThrow();
  });
});
