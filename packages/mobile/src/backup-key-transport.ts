import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_kem768_x25519 as XWing } from '@noble/post-quantum/hybrid.js';
import {
  XWING_PUBLIC_KEY_BYTES,
  recoveryKeyProofText,
  recoveryKeyTransportText,
  type RecoveryKeyTransportPurpose,
  type SealedRecoveryKey,
} from '@verity/secret-contracts';

// The app's side of the recovery key transfer (docs/adr/0041-sealed-recovery-key-transfer.md).

/** A secure random source; the app passes expo-crypto's. */
export type RandomBytes = (length: number) => Uint8Array;

const utf8 = (text: string) => new TextEncoder().encode(text);

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function freshSeed(randomBytes: RandomBytes, length: number): Uint8Array {
  const seed = randomBytes(length);
  if (seed.length !== length || seed.every((byte) => byte === 0))
    throw new Error('This device could not create a random key.');
  return seed;
}

function derive(shared: Uint8Array, enc: Uint8Array, recipient: Uint8Array, text: string) {
  const salt = new Uint8Array(enc.length + recipient.length);
  salt.set(enc, 0);
  salt.set(recipient, enc.length);
  return hkdf(sha256, shared, salt, utf8(text), 44);
}

export interface RecoveryKeyTransportKey {
  publicKey: string;
  secretKey: Uint8Array;
}

export function createRecoveryKeyTransportKey(randomBytes: RandomBytes): RecoveryKeyTransportKey {
  const seed = freshSeed(randomBytes, 32);
  const { publicKey, secretKey } = XWing.keygen(seed);
  // The seed is the secret key itself, so only the copy the caller wipes may remain.
  const key = { publicKey: toBase64(publicKey), secretKey: Uint8Array.from(secretKey) };
  secretKey.fill(0);
  seed.fill(0);
  return key;
}

export function openRecoveryKey(
  key: RecoveryKeyTransportKey,
  purpose: RecoveryKeyTransportPurpose,
  id: string,
  sealed: SealedRecoveryKey,
): string {
  const enc = fromBase64(sealed.enc);
  const shared = XWing.decapsulate(enc, key.secretKey);
  const text = recoveryKeyTransportText(purpose, id);
  const okm = derive(shared, enc, fromBase64(key.publicKey), text);
  try {
    return new TextDecoder().decode(
      gcm(okm.subarray(0, 32), okm.subarray(32, 44), utf8(text)).decrypt(
        fromBase64(sealed.ciphertext),
      ),
    );
  } finally {
    shared.fill(0);
    okm.fill(0);
  }
}

export function sealRecoveryKey(
  publicKey: string,
  purpose: RecoveryKeyTransportPurpose,
  id: string,
  recoveryKey: string,
  randomBytes: RandomBytes,
): SealedRecoveryKey {
  const recipient = fromBase64(publicKey);
  if (recipient.length !== XWING_PUBLIC_KEY_BYTES)
    throw new Error('The restore test key has an unexpected length.');
  const seed = freshSeed(randomBytes, 64);
  const { cipherText: enc, sharedSecret: shared } = XWing.encapsulate(recipient, seed);
  const text = recoveryKeyTransportText(purpose, id);
  const okm = derive(shared, enc, recipient, text);
  try {
    const ciphertext = gcm(okm.subarray(0, 32), okm.subarray(32, 44), utf8(text)).encrypt(
      utf8(recoveryKey),
    );
    return { enc: toBase64(enc), ciphertext: toBase64(ciphertext) };
  } finally {
    seed.fill(0);
    shared.fill(0);
    okm.fill(0);
  }
}

/** Confirms an offer without sending the key back. */
export function recoveryKeyProof(id: string, recoveryKey: string): string {
  return Array.from(sha256(utf8(recoveryKeyProofText(id, recoveryKey))), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}
