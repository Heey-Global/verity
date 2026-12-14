import { gcm } from '@noble/ciphers/aes.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_kem768_x25519 as XWing } from '@noble/post-quantum/hybrid.js';
import { z } from 'zod';

import type { DeviceSignedApproval } from '@verity/secret-contracts';

import type { TransportRequestInit } from './api.js';
import { VerityApiError } from './api-error.js';
import { safeApprovalDevicesClient } from './safe-approval-devices-api.js';
import { safeDecoyClient } from './safe-decoy-api.js';
import { safeEmergencyStopClient } from './safe-emergency-api.js';

// Secrets stored in Verity (docs/adr/0035-built-in-safe-storage.md). The app encrypts
// a value on the device for the Safe's import key; the Server forwards only the
// envelope and never returns a value. `VerityClient` carries these calls as
// `safeSecrets` (docs/adr/0029-module-boundaries-and-file-size.md).

export type SafeSecretUsage = 'everyone' | 'code' | 'owner';

export const safeSecretSchema = z.object({
  id: z.string(),
  name: z.string(),
  usage: z.enum(['everyone', 'code', 'owner']),
  /** Whose key encrypts it: the project's, or a person's for "Only me". */
  owner: z.enum(['project', 'person']),
  ownedByYou: z.boolean(),
  version: z.number().int().positive(),
  reference: z.string(),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedBy: z.string(),
  updatedAt: z.string(),
  /** The further projects the project's own secret is used in. */
  sharedWith: z.array(z.string()).optional(),
  /** Set when another project shares the secret into this one. */
  sharedFrom: z.string().optional(),
  /** Hosts the secret may reach over HTTPS (ADR 0036); absent from older servers. */
  destinations: z.array(z.string()).optional(),
  /** The trap secret Verity set up in the project (ADR 0038). */
  decoy: z.literal(true).optional(),
});
export type SafeSecret = z.infer<typeof safeSecretSchema>;

export const safeSecretListSchema = z.object({
  viewerId: z.string(),
  secrets: z.array(safeSecretSchema),
});
export type SafeSecretList = z.infer<typeof safeSecretListSchema>;

const destinationsSchema = z.object({ destinations: z.array(z.string()) });

export const safeImportKeySchema = z.object({ keyId: z.string(), publicKey: z.string() });
export type SafeImportKey = z.infer<typeof safeImportKeySchema>;

/** The Safe's hybrid import key (ADR 0037) and its proof for this device's challenge. */
export const safeHybridImportKeyAnswerSchema = z.object({
  key: safeImportKeySchema,
  proof: z.string(),
});
export type SafeHybridImportKeyAnswer = z.infer<typeof safeHybridImportKeyAnswerSchema>;

export type SafeKeyOwner =
  { kind: 'project'; projectId: string } | { kind: 'person'; personId: string };

/** What an imported value is for; the Safe accepts it only for exactly this. */
export interface SafeImportBinding {
  projectId: string;
  secretId: string;
  name: string;
  owner: SafeKeyOwner;
  version: number;
  importKeyId: string;
}

export type SafeImportEnvelope =
  | { version: 1; suite: 'X25519-HKDF-SHA256-AES256GCM'; enc: string; ciphertext: string }
  | { version: 2; suite: 'XWING-HKDF-SHA256-AES256GCM'; enc: string; ciphertext: string };

const SAFE_IMPORT_LABEL = 'verity-safe-import/v1';
const SAFE_IMPORT_HYBRID_LABEL = 'verity-safe-import/v2';
const SAFE_IMPORT_UPGRADE_LABEL = 'verity-safe-import-upgrade/v1';
const XWING_PUBLIC_KEY_BYTES = 1216;

/** JSON with keys sorted at every level, as `canonicalJson` in `@verity/secret-contracts`. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/** The binding both sides authenticate: `safeImportBindingText` in the contracts. */
export function safeImportBindingText(binding: SafeImportBinding): string {
  return canonical({
    importKeyId: binding.importKeyId,
    name: binding.name,
    owner:
      binding.owner.kind === 'project'
        ? { kind: 'project', projectId: binding.owner.projectId }
        : { kind: 'person', personId: binding.owner.personId },
    projectId: binding.projectId,
    secretId: binding.secretId,
    version: binding.version,
  });
}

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

/**
 * The fingerprint the app pins per Verity instance: SHA-256 over the raw public key it
 * decoded itself, as lowercase hex. The Server never sends a fingerprint.
 */
export function safeImportKeyFingerprint(publicKey: string): string {
  const raw = fromBase64(publicKey);
  if (raw.length !== 32 && raw.length !== XWING_PUBLIC_KEY_BYTES)
    throw new Error('The secret storage key has an unexpected length.');
  return Array.from(sha256(raw), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Encrypts a value for the Safe's import key (ADR 0035, "Value transfer from the app"):
 * a fresh X25519 key for every envelope, HKDF-SHA256 over the shared secret with salt
 * `enc ‖ pkR` and the label and binding as info, then AES-256-GCM with the binding as
 * authenticated data. `randomBytes` supplies the ephemeral key; it must be secure.
 */
export function sealForSafe(
  importKey: SafeImportKey,
  binding: SafeImportBinding,
  value: string,
  randomBytes: (length: number) => Uint8Array,
): SafeImportEnvelope {
  const recipient = fromBase64(importKey.publicKey);
  if (recipient.length !== 32) throw new Error('The secret storage key has an unexpected length.');
  const ephemeral = randomBytes(32);
  if (ephemeral.length !== 32 || ephemeral.every((byte) => byte === 0))
    throw new Error('This device could not create a random key.');
  const enc = x25519.getPublicKey(ephemeral);
  const shared = x25519.getSharedSecret(ephemeral, recipient);
  const salt = new Uint8Array(64);
  salt.set(enc, 0);
  salt.set(recipient, 32);
  const bindingText = safeImportBindingText(binding);
  const okm = hkdf(sha256, shared, salt, utf8(`${SAFE_IMPORT_LABEL}\n${bindingText}`), 44);
  const ciphertext = gcm(okm.subarray(0, 32), okm.subarray(32, 44), utf8(bindingText)).encrypt(
    utf8(value),
  );
  ephemeral.fill(0);
  shared.fill(0);
  okm.fill(0);
  return {
    version: 1,
    suite: 'X25519-HKDF-SHA256-AES256GCM',
    enc: toBase64(enc),
    ciphertext: toBase64(ciphertext),
  };
}

/**
 * Encrypts a value for the Safe's hybrid import key (ADR 0037): X-Wing encapsulation with
 * 64 bytes from `randomBytes`, then the construction of {@link sealForSafe} with the
 * X-Wing ciphertext as `enc` and the label `verity-safe-import/v2`.
 */
export function sealForSafeHybrid(
  importKey: SafeImportKey,
  binding: SafeImportBinding,
  value: string,
  randomBytes: (length: number) => Uint8Array,
): SafeImportEnvelope {
  const recipient = fromBase64(importKey.publicKey);
  if (recipient.length !== XWING_PUBLIC_KEY_BYTES)
    throw new Error('The secret storage key has an unexpected length.');
  const seed = randomBytes(64);
  if (seed.length !== 64 || seed.every((byte) => byte === 0))
    throw new Error('This device could not create a random key.');
  const { cipherText: enc, sharedSecret: shared } = XWing.encapsulate(recipient, seed);
  const salt = new Uint8Array(enc.length + recipient.length);
  salt.set(enc, 0);
  salt.set(recipient, enc.length);
  const bindingText = safeImportBindingText(binding);
  const okm = hkdf(sha256, shared, salt, utf8(`${SAFE_IMPORT_HYBRID_LABEL}\n${bindingText}`), 44);
  const ciphertext = gcm(okm.subarray(0, 32), okm.subarray(32, 44), utf8(bindingText)).encrypt(
    utf8(value),
  );
  seed.fill(0);
  shared.fill(0);
  okm.fill(0);
  return {
    version: 2,
    suite: 'XWING-HKDF-SHA256-AES256GCM',
    enc: toBase64(enc),
    ciphertext: toBase64(ciphertext),
  };
}

/** A fresh X25519 key pair whose public half the Safe answers with its upgrade proof. */
export function createSafeImportChallenge(randomBytes: (length: number) => Uint8Array): {
  challenge: string;
  secret: Uint8Array;
} {
  const secret = randomBytes(32);
  if (secret.length !== 32 || secret.every((byte) => byte === 0))
    throw new Error('This device could not create a random key.');
  return { challenge: toBase64(x25519.getPublicKey(secret)), secret };
}

/**
 * Whether the Safe that holds the X25519 import key `classicKey` vouched for
 * `answer.key` (ADR 0037): the proof is HMAC-SHA256 over the whole hybrid key, keyed by
 * HKDF-SHA256 over X25519(challenge secret, classic key) with salt `challenge ‖ pkR`.
 * Only the holder of the classic key's private half computes it. Wipes `secret`.
 */
export function verifySafeImportUpgrade(
  classicKey: SafeImportKey,
  secret: Uint8Array,
  answer: SafeHybridImportKeyAnswer,
): boolean {
  try {
    const recipient = fromBase64(classicKey.publicKey);
    const proof = fromBase64(answer.proof);
    const hybrid = fromBase64(answer.key.publicKey);
    if (recipient.length !== 32 || proof.length !== 32 || hybrid.length !== XWING_PUBLIC_KEY_BYTES)
      return false;
    const challenge = x25519.getPublicKey(secret);
    const shared = x25519.getSharedSecret(secret, recipient);
    if (shared.every((byte) => byte === 0)) return false;
    const salt = new Uint8Array(64);
    salt.set(challenge, 0);
    salt.set(recipient, 32);
    const macKey = hkdf(sha256, shared, salt, utf8(SAFE_IMPORT_UPGRADE_LABEL), 32);
    const expected = hmac(
      sha256,
      macKey,
      utf8(
        `${SAFE_IMPORT_UPGRADE_LABEL}\n${canonical({ keyId: answer.key.keyId, publicKey: answer.key.publicKey })}`,
      ),
    );
    shared.fill(0);
    macKey.fill(0);
    let difference = 0;
    for (let index = 0; index < 32; index += 1) difference |= expected[index]! ^ proof[index]!;
    return difference === 0;
  } catch {
    return false;
  } finally {
    secret.fill(0);
  }
}

type Request = (path: string, init: TransportRequestInit) => Promise<Response>;
const json = (method: string, body: unknown): TransportRequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const project = (projectId: string) => `/projects/${encodeURIComponent(projectId)}`;
const safeSecretProtectionSchema = z.object({
  protection: z.enum(['none', 'device', 'canary']),
  /** The activation a removal names; absent while unprotected. */
  revision: z.string().optional(),
  /** The stored value the next protection statement names. */
  current: z.object({ version: z.number().int().positive(), valueSha256: z.string() }),
});
export type SafeSecretProtection = z.infer<typeof safeSecretProtectionSchema>;

const secret = (projectId: string, secretId: string) =>
  `${project(projectId)}/safe-secrets/${encodeURIComponent(secretId)}`;

/** The calls behind Project settings › Secrets, bound to the client's `request`. */
export function safeSecretsClient(request: Request) {
  return {
    /** The Safe's approval devices and requests to add one (ADR 0038). */
    approvalDevices: safeApprovalDevicesClient(request),
    /** The project's emergency stop: state, a manual stop, a signed resume. */
    emergencyStop: safeEmergencyStopClient(request),
    /** The trap secret Verity sets up in the project. */
    decoy: safeDecoyClient(request),
    /** The project's own secrets and those shared into it; never a value. */
    list: async (projectId: string): Promise<SafeSecretList> => {
      const res = await request(`${project(projectId)}/safe-secrets`, { method: 'GET' });
      return safeSecretListSchema.parse(await res.json());
    },
    /** The Safe's import key; the caller checks it against the pinned fingerprint. */
    importKey: async (projectId: string): Promise<SafeImportKey> => {
      const res = await request(`${project(projectId)}/safe-secrets/import-key`, {
        method: 'GET',
      });
      return safeImportKeySchema.parse(await res.json());
    },
    /**
     * The Safe's hybrid key with its proof for `challenge`, or `undefined` when the
     * Server or its Safe predates ADR 0037 (or refuses this person, see below).
     */
    hybridImportKey: async (
      projectId: string,
      challenge: string,
    ): Promise<SafeHybridImportKeyAnswer | undefined> => {
      try {
        const res = await request(
          `${project(projectId)}/safe-secrets/import-key/hybrid`,
          json('POST', { challenge }),
        );
        return safeHybridImportKeyAnswerSchema.parse(await res.json());
      } catch (error) {
        // An older Server has no such route: 404, or 403 for a paired member, since it
        // keeps unknown routes for administrators. A real lack of rights shows on the
        // X25519 key's request, which the caller makes next.
        if (error instanceof VerityApiError && (error.status === 404 || error.status === 403))
          return undefined;
        throw error;
      }
    },
    create: async (
      projectId: string,
      input: {
        id: string;
        name: string;
        usage: SafeSecretUsage;
        importKeyId: string;
        envelope: SafeImportEnvelope;
      },
    ): Promise<SafeSecret> => {
      const res = await request(`${project(projectId)}/safe-secrets`, json('POST', input));
      return safeSecretSchema.parse(await res.json());
    },
    /** `version` is the next one, which the envelope is bound to. */
    replace: async (
      projectId: string,
      secretId: string,
      input: {
        version: number;
        importKeyId: string;
        envelope: SafeImportEnvelope;
        /** For a protected secret: the new value signed on this device (ADR 0038). */
        approval?: DeviceSignedApproval;
      },
    ): Promise<SafeSecret> => {
      const res = await request(`${secret(projectId, secretId)}/value`, json('PUT', input));
      return safeSecretSchema.parse(await res.json());
    },
    /** Whether each use needs a device signature (ADR 0038), read from the Safe. */
    protection: {
      get: async (projectId: string, secretId: string): Promise<SafeSecretProtection> => {
        const res = await request(`${secret(projectId, secretId)}/protection`, { method: 'GET' });
        return safeSecretProtectionSchema.parse(await res.json());
      },
      /** Applies a signed `protection` statement; returns the Safe's resulting state. */
      set: async (
        projectId: string,
        secretId: string,
        approval: DeviceSignedApproval,
      ): Promise<SafeSecretProtection> => {
        const res = await request(
          `${secret(projectId, secretId)}/protection`,
          json('PUT', { approval }),
        );
        return safeSecretProtectionSchema.parse(await res.json());
      },
    },
    /** `version` is the one the person saw. */
    changeUsage: async (
      projectId: string,
      secretId: string,
      input: { version: number; usage: SafeSecretUsage },
    ): Promise<SafeSecret> => {
      const res = await request(`${secret(projectId, secretId)}/usage`, json('PUT', input));
      return safeSecretSchema.parse(await res.json());
    },
    remove: async (projectId: string, secretId: string, version: number): Promise<void> => {
      await request(secret(projectId, secretId), json('DELETE', { version }));
    },
    /** Makes the project's secret available in `targetProjectId` too. */
    share: async (projectId: string, secretId: string, targetProjectId: string) => {
      const res = await request(
        `${secret(projectId, secretId)}/shares/${encodeURIComponent(targetProjectId)}`,
        { method: 'PUT' },
      );
      return z.object({ sharedWith: z.array(z.string()) }).parse(await res.json());
    },
    unshare: async (projectId: string, secretId: string, targetProjectId: string) => {
      await request(
        `${secret(projectId, secretId)}/shares/${encodeURIComponent(targetProjectId)}`,
        { method: 'DELETE' },
      );
    },
    /** Adds a host the secret may reach (ADR 0036); returns the secret's destinations. */
    addDestination: async (projectId: string, secretId: string, destination: string) => {
      const res = await request(
        `${secret(projectId, secretId)}/destinations`,
        json('POST', { destination }),
      );
      return destinationsSchema.parse(await res.json()).destinations;
    },
    removeDestination: async (projectId: string, secretId: string, destination: string) => {
      const res = await request(
        `${secret(projectId, secretId)}/destinations/${encodeURIComponent(destination)}`,
        { method: 'DELETE' },
      );
      return destinationsSchema.parse(await res.json()).destinations;
    },
    /** The target's side: stops using a secret another project shares into this one. */
    leave: async (projectId: string, secretId: string) => {
      await request(`${project(projectId)}/shared-safe-secrets/${encodeURIComponent(secretId)}`, {
        method: 'DELETE',
      });
    },
  };
}
