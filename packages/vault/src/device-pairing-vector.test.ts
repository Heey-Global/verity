import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  devicePairingCommitmentPreimage,
  devicePairingDigits,
  devicePairingDigitsPreimage,
} from '@verity/secret-contracts';

/**
 * The pairing vector of ADR 0038, hashed with real SHA-256. The contracts package cannot
 * hash and restates the vector; this test ties the file, the preimage builders and the
 * hashes together, so neither copy can drift without failing here.
 */
const vector = JSON.parse(
  readFileSync(
    new URL('../../secret-contracts/test-vectors/device-pairing-v1.json', import.meta.url),
    'utf8',
  ),
) as {
  label: string;
  personId: string;
  publicKey: string;
  newNonce: string;
  confirmerKeyId: string;
  confirmerNonce: string;
  commitmentPreimage: string;
  commitment: string;
  digitsPreimage: string;
  digitsSha256: string;
  digits: string;
};

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

describe('device pairing vector', () => {
  const reveal = { publicKey: vector.publicKey, nonce: vector.newNonce };
  const response = { keyId: vector.confirmerKeyId, nonce: vector.confirmerNonce };
  const device = { label: vector.label, personId: vector.personId };

  it('reproduces the commitment and the digits with SHA-256', () => {
    expect(devicePairingCommitmentPreimage(reveal)).toBe(vector.commitmentPreimage);
    expect(sha256(vector.commitmentPreimage)).toBe(vector.commitment);
    expect(devicePairingDigitsPreimage({ device, reveal, response })).toBe(vector.digitsPreimage);
    expect(sha256(vector.digitsPreimage)).toBe(vector.digitsSha256);
    expect(devicePairingDigits(vector.digitsSha256)).toBe(vector.digits);
  });

  // A relaying Server that answers the new device with another nonce, or the confirming
  // device with another key, has to hit the same six digits by chance.
  it('shows different digits when the Server changes what it relays', () => {
    const digits = (input: Parameters<typeof devicePairingDigitsPreimage>[0]) =>
      devicePairingDigits(sha256(devicePairingDigitsPreimage(input)));
    const otherNonce = Buffer.alloc(32, 7).toString('base64url');
    expect(digits({ device, reveal, response: { ...response, nonce: otherNonce } })).not.toBe(
      vector.digits,
    );
    expect(digits({ device: { ...device, label: 'Other' }, reveal, response })).not.toBe(
      vector.digits,
    );
  });
});
