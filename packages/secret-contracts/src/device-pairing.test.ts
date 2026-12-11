import { describe, expect, it } from 'vitest';
import {
  DEVICE_APPROVAL_MAX_SECONDS,
  DEVICE_PAIRING_MAX_SECONDS,
  devicePairingCommitmentPreimage,
  devicePairingDigits,
  devicePairingDigitsPreimage,
  devicePairingNonceSchema,
  devicePairingSchema,
  devicePairingStartSchema,
} from './index.js';

/**
 * `test-vectors/device-pairing-v1.json`, restated because this package has no file
 * access. The server hashes the same preimages from the file: if this encoding drifts,
 * two releases of the app show different digits for the same request and no device can
 * ever be added between them.
 */
const VECTOR = {
  publicKey:
    'BDycC-Md16yhl-yFA6-ohSeeU5VSMRm6Boi8WI0yiHDVPh7ZLlTwsKgZXyID0zamZ_mv_FQKU7HSkFWo9fdt4vY',
  newNonce: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
  confirmerKeyId: '76273516a125541e9f8f48cdaa5b632f80db8b0c92cb43fa56e1efc408dc3cbd',
  confirmerNonce: 'ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8',
  commitmentPreimage:
    'verity-device-pairing-v1\ncommit\n' +
    '{"nonce":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",' +
    '"publicKey":"BDycC-Md16yhl-yFA6-ohSeeU5VSMRm6Boi8WI0yiHDVPh7ZLlTwsKgZXyID0zamZ_mv_FQKU7HSkFWo9fdt4vY"}',
  digitsPreimage:
    'verity-device-pairing-v1\ndigits\n' +
    '{"confirmerKeyId":"76273516a125541e9f8f48cdaa5b632f80db8b0c92cb43fa56e1efc408dc3cbd",' +
    '"confirmerNonce":"ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8",' +
    '"newNonce":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",' +
    '"publicKey":"BDycC-Md16yhl-yFA6-ohSeeU5VSMRm6Boi8WI0yiHDVPh7ZLlTwsKgZXyID0zamZ_mv_FQKU7HSkFWo9fdt4vY"}',
  digitsSha256: '9413700ffffd4a2214af7169c073be9dda526f45226ef76bcec6013793d3a8ac',
  digits: '301839',
};

const reveal = { publicKey: VECTOR.publicKey, nonce: VECTOR.newNonce };
const response = { keyId: VECTOR.confirmerKeyId, nonce: VECTOR.confirmerNonce };

describe('device pairing', () => {
  it('reproduces the fixed vector', () => {
    expect(devicePairingCommitmentPreimage(reveal)).toBe(VECTOR.commitmentPreimage);
    expect(devicePairingDigitsPreimage({ reveal, response })).toBe(VECTOR.digitsPreimage);
    expect(devicePairingDigits(VECTOR.digitsSha256)).toBe(VECTOR.digits);
  });

  it('pads the digits to six places and reads only the first four bytes', () => {
    expect(devicePairingDigits('000f4240' + 'f'.repeat(56))).toBe('000000');
    expect(devicePairingDigits('000003e7' + '0'.repeat(56))).toBe('000999');
    expect(() => devicePairingDigits('9413700f')).toThrow();
  });

  // Each input the Server could change on its way between the devices has to reach the
  // digits; one that did not would let it swap that value without the person noticing.
  it('binds the digits to the key, both nonces and the confirming device', () => {
    const otherNonce = 'QEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaW1xdXl8';
    const variants = [
      { reveal: { ...reveal, publicKey: 'BA' + VECTOR.publicKey.slice(2) }, response },
      { reveal: { ...reveal, nonce: otherNonce }, response },
      { reveal, response: { ...response, nonce: otherNonce } },
      { reveal, response: { ...response, keyId: 'b'.repeat(64) } },
    ];
    for (const variant of variants)
      expect(devicePairingDigitsPreimage(variant)).not.toBe(VECTOR.digitsPreimage);
    expect(devicePairingCommitmentPreimage({ ...reveal, nonce: otherNonce })).not.toBe(
      VECTOR.commitmentPreimage,
    );
  });

  it('refuses malformed steps instead of hashing them', () => {
    expect(() => devicePairingCommitmentPreimage({ ...reveal, nonce: 'short' })).toThrow();
    expect(devicePairingNonceSchema.safeParse(VECTOR.newNonce + 'A').success).toBe(false);
    expect(
      devicePairingStartSchema.safeParse({ label: 'iPad', commitment: 'x', extra: 1 }).success,
    ).toBe(false);
    expect(
      devicePairingSchema.safeParse({
        id: 'AAECAwQFBgcICQoLDA0ODw',
        personId: 'holger',
        label: 'Holger iPad',
        commitment: 'a'.repeat(64),
        expiresAt: '2026-12-11T10:05:00Z',
        state: 'revealed',
        response,
      }).success,
    ).toBe(false);
  });

  it('relays a request no longer than the device-add it leads to stays valid', () => {
    expect(DEVICE_PAIRING_MAX_SECONDS).toBeLessThanOrEqual(
      DEVICE_APPROVAL_MAX_SECONDS['device-add'],
    );
  });
});
