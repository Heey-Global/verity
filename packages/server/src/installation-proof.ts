// Proof that a pairing request comes from a known app installation or browser
// profile.
//
// The app keeps one Ed25519 key per server (the browser one per origin) and sends
// its public half when it pairs, signed over the one-time pairing request: the
// server's id, the client's random enrollment id and a hash of the single-use
// invitation code. A captured proof therefore cannot be replayed for another
// pairing, and a name or an id alone never makes two entries one device. A
// device paired before this existed binds its key later, signed over its own
// device id, and only while it holds a valid credential.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';

const DOMAIN = 'verity-installation-proof-v1';
const BASE64URL = /^[A-Za-z0-9_-]+$/u;

export const installationProofSchema = z
  .object({
    // 32-byte raw Ed25519 public key and 64-byte signature, base64url without padding.
    publicKey: z.string().length(43).regex(BASE64URL),
    signature: z.string().length(86).regex(BASE64URL),
  })
  .strict();
export type InstallationProof = z.infer<typeof installationProofSchema>;

/** What a pairing signs. `browser` keeps an app proof from enrolling a browser and back. */
export function enrollmentProofMessage(input: {
  serverId: string;
  enrollmentId: string;
  code: string;
  browser: boolean;
}): string {
  const codeHash = createHash('sha256').update(input.code).digest('base64url');
  const purpose = input.browser ? 'enroll-browser' : 'enroll-app';
  return [DOMAIN, purpose, input.serverId, input.enrollmentId, codeHash].join('\n');
}

/** What an already paired device signs to bind its key to its own entry. */
export function bindingProofMessage(input: { serverId: string; deviceId: string }): string {
  return [DOMAIN, 'bind', input.serverId, input.deviceId].join('\n');
}

/** True only for a well-formed key whose signature over `message` verifies. */
export function verifyInstallationProof(proof: InstallationProof, message: string): boolean {
  try {
    const key = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: proof.publicKey },
      format: 'jwk',
    });
    return verify(
      null,
      Buffer.from(message, 'utf8'),
      key,
      Buffer.from(proof.signature, 'base64url'),
    );
  } catch {
    return false;
  }
}
