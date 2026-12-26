import { verifyMetadata, type BackupHostKeys } from '../crypto.js';

const SIGNATURE_BYTES = 64;
/** The hybrid stanza's header is about 1.7 KB; no other recipient belongs beside it. */
const MAX_HEADER_BYTES = 8192;
const VERSION = 'age-encryption.org/v1\n';

export class UnsealedUploadError extends Error {
  constructor() {
    super('Refusing to upload data that is not sealed for a post-quantum recipient');
    this.name = 'UnsealedUploadError';
  }
}

/**
 * The last check before a byte leaves the host: signed by this installation and encrypted
 * by age for exactly one recipient, of the hybrid ML-KEM-768 and X25519 kind. It reads
 * the envelope itself rather than trusting what the caller believes it wrote.
 */
export function assertPostQuantumEnvelope(host: BackupHostKeys, envelope: Uint8Array): void {
  if (!host.recipient.startsWith('age1pq1')) throw new UnsealedUploadError();
  try {
    verifyMetadata(host.verificationKey, envelope);
  } catch {
    throw new UnsealedUploadError();
  }
  const header = Buffer.from(
    envelope.buffer,
    envelope.byteOffset + SIGNATURE_BYTES,
    Math.min(envelope.byteLength - SIGNATURE_BYTES, MAX_HEADER_BYTES),
  ).toString('latin1');
  const end = header.indexOf('\n--- ');
  if (!header.startsWith(VERSION) || end < 0) throw new UnsealedUploadError();
  const stanzas = header
    .slice(VERSION.length, end)
    .split('\n')
    .filter((line) => line.startsWith('->'));
  if (stanzas.length !== 1 || !/^-> mlkem768x25519 [A-Za-z0-9+/]+$/.test(stanzas[0]!))
    throw new UnsealedUploadError();
}
