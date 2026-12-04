import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Authenticated encryption for the gateway's local recovery caches.
 *
 * The format is the `enc:v1:` envelope of `@verity/store`'s secret cipher —
 * base64 of `iv(12) || authTag(16) || ciphertext`, AES-256-GCM — so cache files
 * written before the gateway moved into this package still decrypt. The gateway
 * owns its copy so the Safe service carries no dependency on the Server's
 * database layer; `spill-cipher.test.ts` pins the format against envelopes the
 * store wrote.
 */

const PREFIX = 'enc:v1:';
const IV_LEN = 12;
const TAG_LEN = 16;

export interface SpillCipher {
  encrypt(plaintext: string): string;
  /** Decrypt an `enc:v1:` value; values without the envelope pass through unchanged. */
  decrypt(stored: string): string;
}

/** Key material must decode to 32 bytes: 64 hex characters, or base64 of 32 bytes. */
export function createSpillCipher(keyMaterial: string): SpillCipher {
  const key = decodeKey(keyMaterial);
  return {
    encrypt(plaintext) {
      const iv = randomBytes(IV_LEN);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
    },
    decrypt(stored) {
      if (!stored.startsWith(PREFIX)) return stored;
      const raw = Buffer.from(stored.slice(PREFIX.length), 'base64');
      if (raw.length < IV_LEN + TAG_LEN) {
        throw new Error('verity: malformed encrypted secret envelope (too short)');
      }
      const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, IV_LEN));
      decipher.setAuthTag(raw.subarray(IV_LEN, IV_LEN + TAG_LEN));
      return Buffer.concat([
        decipher.update(raw.subarray(IV_LEN + TAG_LEN)),
        decipher.final(),
      ]).toString('utf8');
    },
  };
}

function decodeKey(keyMaterial: string): Buffer {
  const trimmed = keyMaterial.trim();
  // Hex first: 64 hex characters are also valid base64 (of 48 bytes).
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, 'hex');
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32) return b64;
  throw new Error(
    'verity: the encryption key must be 32 bytes — 64 hex chars, or base64 of 32 bytes',
  );
}
