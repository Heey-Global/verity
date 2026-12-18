// The client half of an installation proof (server: installation-proof.ts).
//
// An app installation, or a browser profile, keeps one Ed25519 secret per server.
// When it pairs it sends the public key signed over that one pairing attempt, so
// the server can tell a re-pair of the same installation from a new device and
// replace the old entry instead of adding one. The message format must match the
// server's byte for byte; both sides pin it with the same test vector.
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';

const DOMAIN = 'verity-installation-proof-v1';

export interface InstallationProof {
  /** Raw 32-byte Ed25519 public key, base64url without padding. */
  publicKey: string;
  /** 64-byte Ed25519 signature over the message, base64url without padding. */
  signature: string;
}

export function base64Url(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += alphabet[(n >> 18) & 63]! + alphabet[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) out += alphabet[(n >> 6) & 63]!;
    if (i + 2 < bytes.length) out += alphabet[n & 63]!;
  }
  return out;
}

/** What a pairing signs: this server, this attempt and a hash of the one-time code. */
export function enrollmentProofMessage(input: {
  serverId: string;
  enrollmentId: string;
  code: string;
  browser: boolean;
}): string {
  const codeHash = base64Url(sha256(new TextEncoder().encode(input.code)));
  const purpose = input.browser ? 'enroll-browser' : 'enroll-app';
  return [DOMAIN, purpose, input.serverId, input.enrollmentId, codeHash].join('\n');
}

/** What an already paired device signs to bind its key to its own entry. */
export function bindingProofMessage(input: { serverId: string; deviceId: string }): string {
  return [DOMAIN, 'bind', input.serverId, input.deviceId].join('\n');
}

/** Sign `message` with a 32-byte installation secret. */
export function installationProof(secretKey: Uint8Array, message: string): InstallationProof {
  if (secretKey.length !== 32) throw new Error('An installation secret is 32 bytes.');
  return {
    publicKey: base64Url(ed25519.getPublicKey(secretKey)),
    signature: base64Url(ed25519.sign(new TextEncoder().encode(message), secretKey)),
  };
}
