import { z } from 'zod';
import { base64Schema } from './common.js';
import { XWING_CIPHERTEXT_BYTES, XWING_PUBLIC_KEY_BYTES, exactBase64 } from './safe-storage.js';

/**
 * How a backup recovery key travels between the app and the Server (ADR 0041). The
 * receiving side creates an X-Wing key pair for one transfer; the sender encapsulates for
 * it, derives an AES-256-GCM key and nonce with HKDF-SHA256 (salt `enc ‖ pkR`, info
 * {@link recoveryKeyTransportText}) and authenticates the same text. This runs inside the
 * pinned TLS connection, whose key exchange a relay could have recorded.
 */
export const RECOVERY_KEY_TRANSPORT_LABEL = 'verity-backup-key-transport/v1';
export const RECOVERY_KEY_PROOF_LABEL = 'verity-backup-key-proof/v1';

/** `offer`: a new key on its way to the app. `probe`: a saved key for a restore test. */
export type RecoveryKeyTransportPurpose = 'offer' | 'probe';

/** `id` is the offer's or the probe transport key's ID, so an envelope fits only one. */
export function recoveryKeyTransportText(purpose: RecoveryKeyTransportPurpose, id: string): string {
  return `${RECOVERY_KEY_TRANSPORT_LABEL}\n${purpose}\n${id}`;
}

/** SHA-256 over this text confirms an offer without sending the key back. */
export function recoveryKeyProofText(id: string, recoveryKey: string): string {
  return `${RECOVERY_KEY_PROOF_LABEL}\n${id}\n${recoveryKey}`;
}

export const recoveryKeyTransportPublicKeySchema = exactBase64(XWING_PUBLIC_KEY_BYTES);
export const recoveryKeyProofSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const sealedRecoveryKeySchema = z
  .object({
    enc: exactBase64(XWING_CIPHERTEXT_BYTES),
    /** At most a 4096-character key and its 16-byte tag. */
    ciphertext: base64Schema.min(24).max(5484),
  })
  .strict();
export type SealedRecoveryKey = z.infer<typeof sealedRecoveryKeySchema>;
