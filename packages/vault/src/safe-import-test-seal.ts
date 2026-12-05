import {
  createCipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
} from 'node:crypto';

import {
  safeImportBindingText,
  safeImportKdfInfo,
  type SafeImportBinding,
  type SafeImportEnvelope,
} from '@verity/secret-contracts';

const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');

/**
 * The app's side of ADR 0035's import, written from the ADR rather than from the Safe's
 * code: fresh X25519 key, HKDF-SHA256 with salt `enc ‖ pkR`, AES-256-GCM with the tag
 * appended. If the two drift apart, this fails before any device does.
 */
export function sealForSafe(
  importPublicKey: string,
  binding: SafeImportBinding,
  value: Uint8Array,
): SafeImportEnvelope {
  const ephemeral = generateKeyPairSync('x25519');
  const enc = Buffer.from(
    ephemeral.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32),
  );
  const recipient = Buffer.from(importPublicKey, 'base64');
  const shared = diffieHellman({
    privateKey: ephemeral.privateKey,
    publicKey: createPublicKey({
      key: Buffer.concat([SPKI_X25519, recipient]),
      format: 'der',
      type: 'spki',
    }),
  });
  const okm = Buffer.from(
    hkdfSync('sha256', shared, Buffer.concat([enc, recipient]), safeImportKdfInfo(binding), 44),
  );
  const cipher = createCipheriv('aes-256-gcm', okm.subarray(0, 32), okm.subarray(32));
  cipher.setAAD(Buffer.from(safeImportBindingText(binding), 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(value), cipher.final(), cipher.getAuthTag()]);
  return {
    version: 1,
    suite: 'X25519-HKDF-SHA256-AES256GCM',
    enc: enc.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}
