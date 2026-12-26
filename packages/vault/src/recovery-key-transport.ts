import { createCipheriv, createDecipheriv, createHash, hkdfSync } from 'node:crypto';
import { ml_kem768_x25519 as XWing } from '@noble/post-quantum/hybrid.js';
import {
  recoveryKeyProofText,
  recoveryKeyTransportText,
  type RecoveryKeyTransportPurpose,
  type SealedRecoveryKey,
} from '@verity/secret-contracts';

/** The Server's side of the recovery key transfer (ADR 0041). */

const TAG_BYTES = 16;

/** Carries no detail: it must not tell which check an envelope failed. */
export class RecoveryKeyTransportError extends Error {
  constructor() {
    super('Recovery key transfer could not be opened');
    this.name = 'RecoveryKeyTransportError';
  }
}

export interface RecoveryKeyTransportKey {
  /** Base64 of the raw X-Wing public key. */
  publicKey: string;
  secretKey: Uint8Array;
}

/** A key pair for a single transfer; the caller wipes `secretKey` after use. */
export function createRecoveryKeyTransportKey(seed?: Uint8Array): RecoveryKeyTransportKey {
  const { publicKey, secretKey } = XWing.keygen(seed);
  return { publicKey: Buffer.from(publicKey).toString('base64'), secretKey };
}

function derive(shared: Uint8Array, enc: Uint8Array, recipient: Uint8Array, text: string): Buffer {
  return Buffer.from(hkdfSync('sha256', shared, Buffer.concat([enc, recipient]), text, 44));
}

/** `seed` makes the result reproducible for the shared test vector only. */
export function sealRecoveryKey(
  publicKey: string,
  purpose: RecoveryKeyTransportPurpose,
  id: string,
  recoveryKey: string,
  seed?: Uint8Array,
): SealedRecoveryKey {
  const recipient = Buffer.from(publicKey, 'base64');
  let encapsulated: { cipherText: Uint8Array; sharedSecret: Uint8Array };
  try {
    encapsulated = XWing.encapsulate(recipient, seed);
  } catch {
    throw new RecoveryKeyTransportError();
  }
  const { cipherText: enc, sharedSecret } = encapsulated;
  const text = recoveryKeyTransportText(purpose, id);
  const okm = derive(sharedSecret, enc, recipient, text);
  try {
    const cipher = createCipheriv('aes-256-gcm', okm.subarray(0, 32), okm.subarray(32));
    cipher.setAAD(Buffer.from(text, 'utf8'));
    const ciphertext = Buffer.concat([
      cipher.update(recoveryKey, 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    return {
      enc: Buffer.from(enc).toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
  } finally {
    sharedSecret.fill(0);
    okm.fill(0);
  }
}

export function openRecoveryKey(
  key: RecoveryKeyTransportKey,
  purpose: RecoveryKeyTransportPurpose,
  id: string,
  sealed: SealedRecoveryKey,
): string {
  const enc = Buffer.from(sealed.enc, 'base64');
  const ciphertext = Buffer.from(sealed.ciphertext, 'base64');
  let shared: Uint8Array | undefined;
  let okm: Buffer | undefined;
  try {
    // ML-KEM rejects a forged capsule implicitly; the tag below then does not match.
    shared = XWing.decapsulate(enc, key.secretKey);
    const text = recoveryKeyTransportText(purpose, id);
    okm = derive(shared, enc, Buffer.from(key.publicKey, 'base64'), text);
    const split = ciphertext.length - TAG_BYTES;
    if (split < 1) throw new RecoveryKeyTransportError();
    const decipher = createDecipheriv('aes-256-gcm', okm.subarray(0, 32), okm.subarray(32), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(text, 'utf8'));
    decipher.setAuthTag(ciphertext.subarray(split));
    return Buffer.concat([
      decipher.update(ciphertext.subarray(0, split)),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new RecoveryKeyTransportError();
  } finally {
    shared?.fill(0);
    okm?.fill(0);
  }
}

export function recoveryKeyProof(id: string, recoveryKey: string): string {
  return createHash('sha256').update(recoveryKeyProofText(id, recoveryKey), 'utf8').digest('hex');
}
