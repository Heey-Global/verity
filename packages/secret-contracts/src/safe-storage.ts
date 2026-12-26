import { z } from 'zod';
import {
  base64Schema,
  canonicalJson,
  isoUtcTimestampSchema,
  positiveVersionSchema,
  secretContractIdSchema,
} from './common.js';

/**
 * Built-in Safe storage (ADR 0035). These schemas describe what the Server stores and
 * forwards; none of them carries a secret value in plaintext.
 */

/** Where a project secret's value lives. */
export const secretStorageSchema = z.enum(['builtin', 'doppler']);
export type SecretStorage = z.infer<typeof secretStorageSchema>;

/** A built-in secret's name: the classic form of ADR 0031, never containing `/`. */
export const safeSecretNameSchema = z
  .string()
  .max(128)
  .regex(/^[A-Z][A-Z0-9_]*$/);

/**
 * Who may use a secret, evaluated at the moment of use against the person's current
 * rights in the project where the agent runs: anyone who can work with the agent,
 * members with Code, or only the person who chose this rule.
 */
export const safeSecretUsageSchema = z.enum(['everyone', 'code', 'owner']);
export type SafeSecretUsage = z.infer<typeof safeSecretUsageSchema>;

/** Whose data key encrypts a value: the project's, or one person's for `owner` secrets. */
export const safeKeyOwnerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('project'), projectId: secretContractIdSchema }).strict(),
  z.object({ kind: z.literal('person'), personId: secretContractIdSchema }).strict(),
]);
export type SafeKeyOwner = z.infer<typeof safeKeyOwnerSchema>;

/** The largest value the Safe stores. The schemas bound it to a base64 block; the Safe
 *  checks the exact size after decrypting. */
export const SAFE_SECRET_VALUE_MAX_BYTES = 64 * 1024;
/** AES-GCM adds a 16-byte tag; base64 bounds this to within one 3-byte block. */
const CIPHERTEXT_MAX_BASE64 = Math.ceil((SAFE_SECRET_VALUE_MAX_BYTES + 16) / 3) * 4;
/** Standard base64 of exactly `bytes` bytes; a length check alone admits neighbours. */
export function exactBase64(bytes: number) {
  const rest = bytes % 3;
  const body = `[A-Za-z0-9+/]{${Math.floor(bytes / 3) * 4 + rest}}`;
  const tail = rest === 0 ? '' : rest === 1 ? '[AQgw]==' : '[AEIMQUYcgkosw048]=';
  return z.string().regex(new RegExp(`^${body}${tail}$`));
}
const nonceSchema = exactBase64(12);
/** At least a one-byte value and its tag. */
const ciphertextSchema = base64Schema
  .max(CIPHERTEXT_MAX_BASE64)
  .refine(
    (value) => (value.length / 4) * 3 - (value.match(/=+$/)?.[0].length ?? 0) >= 17,
    'ciphertext shorter than a value and its tag',
  );
const x25519PublicKeySchema = exactBase64(32);
/** X-Wing (ML-KEM-768 and X25519) sizes, from the X-Wing draft. */
export const XWING_PUBLIC_KEY_BYTES = 1216;
export const XWING_CIPHERTEXT_BYTES = 1120;
const xwingPublicKeySchema = exactBase64(XWING_PUBLIC_KEY_BYTES);
const xwingCiphertextSchema = exactBase64(XWING_CIPHERTEXT_BYTES);

/** A stored built-in secret: metadata and the value's ciphertext under its owner's data key. */
export const safeSecretRecordSchema = z
  .object({
    id: secretContractIdSchema,
    /** The project the secret was created in; shares point back to it. */
    projectId: secretContractIdSchema,
    name: safeSecretNameSchema,
    usage: safeSecretUsageSchema,
    owner: safeKeyOwnerSchema,
    /** History only; an `owner` secret belongs to `owner.personId`, who chose the rule. */
    createdBy: secretContractIdSchema,
    /** Further projects the secret is available in, by "Use in other projects". */
    sharedWith: z.array(secretContractIdSchema).max(64),
    version: positiveVersionSchema,
    /** The data key that encrypted this version. */
    keyId: secretContractIdSchema,
    nonce: nonceSchema,
    ciphertext: ciphertextSchema,
    createdAt: isoUtcTimestampSchema,
    updatedAt: isoUtcTimestampSchema,
    updatedBy: secretContractIdSchema,
  })
  .strict()
  .superRefine((record, ctx) => {
    // The key owner follows the rule: an `owner` secret is encrypted for the person who
    // chose "Only me", every other secret for its project. A mismatch would let a rule
    // change skip the re-encryption that moves the value to the right key.
    const owned =
      record.usage === 'owner'
        ? record.owner.kind === 'person'
        : record.owner.kind === 'project' && record.owner.projectId === record.projectId;
    if (!owned) {
      ctx.addIssue({ code: 'custom', path: ['owner'], message: 'owner does not match usage' });
    }
    if (new Set(record.sharedWith).size !== record.sharedWith.length) {
      ctx.addIssue({ code: 'custom', path: ['sharedWith'], message: 'duplicate project' });
    }
    if (record.sharedWith.includes(record.projectId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['sharedWith'],
        message: 'a secret is not shared with its own project',
      });
    }
  });
export type SafeSecretRecord = z.infer<typeof safeSecretRecordSchema>;

/** Only the owner's own fields, so a caller's extra properties never change the bytes. */
function ownerFields(owner: SafeKeyOwner): SafeKeyOwner {
  switch (owner.kind) {
    case 'project':
      return { kind: 'project', projectId: owner.projectId };
    case 'person':
      return { kind: 'person', personId: owner.personId };
    default: {
      // A new owner kind must choose its bound fields here, not fall into another's.
      const unknown: never = owner;
      throw new TypeError(`unknown key owner ${JSON.stringify(unknown)}`);
    }
  }
}

/** The fields a value's ciphertext is bound to. */
export interface SafeSecretBinding {
  id: string;
  /** The project the secret was created in. */
  projectId: string;
  name: string;
  owner: SafeKeyOwner;
  version: number;
  keyId: string;
}

/**
 * Authenticated data of a stored value, encoded as UTF-8 by the Safe. Ciphertext copied
 * to another secret, project, owner or version, or re-labelled with another data key,
 * fails to decrypt.
 */
export function safeSecretAad(binding: SafeSecretBinding): string {
  return `verity-safe-secret/v1\n${canonicalJson({
    id: binding.id,
    keyId: binding.keyId,
    name: binding.name,
    owner: ownerFields(binding.owner),
    projectId: binding.projectId,
    version: binding.version,
  })}`;
}

/**
 * The Safe's public import key. It carries no fingerprint on purpose: the app pins the
 * SHA-256 it computes over the decoded key, never a value the Server could send along.
 */
export const safeImportKeySchema = z
  .object({
    keyId: secretContractIdSchema,
    /** Raw X25519 public key, standard base64. */
    publicKey: x25519PublicKeySchema,
  })
  .strict();
export type SafeImportKey = z.infer<typeof safeImportKeySchema>;

/**
 * The Safe's hybrid import key (ADR 0037): an X-Wing public key derived from the master
 * key. The app pins the SHA-256 over the decoded key, as for the X25519 key.
 */
export const safeHybridImportKeySchema = z
  .object({
    keyId: secretContractIdSchema,
    /** Raw X-Wing public key (ML-KEM-768 ‖ X25519), standard base64. */
    publicKey: xwingPublicKeySchema,
  })
  .strict();
export type SafeHybridImportKey = z.infer<typeof safeHybridImportKeySchema>;

/** The app's request for the hybrid key: a fresh X25519 public key, the challenge. */
export const safeHybridImportKeyRequestSchema = z
  .object({ challenge: x25519PublicKeySchema })
  .strict();

/**
 * The hybrid key with the Safe's proof that it holds the X25519 import key's private
 * half: HMAC-SHA256 over {@link safeImportUpgradeProofText}, keyed by
 * HKDF-SHA256(X25519(import key, challenge), salt `challenge ‖ pkR`,
 * info {@link SAFE_IMPORT_UPGRADE_LABEL}). An app that pinned the X25519 key moves its
 * pin to the hybrid key only with a valid proof.
 */
export const safeHybridImportKeyAnswerSchema = z
  .object({ key: safeHybridImportKeySchema, proof: exactBase64(32) })
  .strict();
export type SafeHybridImportKeyAnswer = z.infer<typeof safeHybridImportKeyAnswerSchema>;

export const SAFE_IMPORT_UPGRADE_LABEL = 'verity-safe-import-upgrade/v1' as const;

/** What the upgrade proof authenticates: the whole hybrid key, as UTF-8. */
export function safeImportUpgradeProofText(key: SafeHybridImportKey): string {
  return `${SAFE_IMPORT_UPGRADE_LABEL}\n${canonicalJson({ keyId: key.keyId, publicKey: key.publicKey })}`;
}

/** What an imported value is for. The app and the Safe both bind it. */
export const safeImportBindingSchema = z
  .object({
    projectId: secretContractIdSchema,
    secretId: secretContractIdSchema,
    name: safeSecretNameSchema,
    owner: safeKeyOwnerSchema,
    /** 1 for a new secret, the current version plus one for a replacement. */
    version: positiveVersionSchema,
    importKeyId: secretContractIdSchema,
  })
  .strict()
  .superRefine((binding, ctx) => {
    // As in the stored record: a project key is only ever the secret's own project's.
    if (binding.owner.kind === 'project' && binding.owner.projectId !== binding.projectId) {
      ctx.addIssue({ code: 'custom', path: ['owner'], message: 'owner is another project' });
    }
  });
export type SafeImportBinding = z.infer<typeof safeImportBindingSchema>;

export const SAFE_IMPORT_SUITE = 'X25519-HKDF-SHA256-AES256GCM' as const;
export const SAFE_IMPORT_LABEL = 'verity-safe-import/v1' as const;
export const SAFE_IMPORT_HYBRID_SUITE = 'XWING-HKDF-SHA256-AES256GCM' as const;
export const SAFE_IMPORT_HYBRID_LABEL = 'verity-safe-import/v2' as const;

/**
 * A value encrypted on the device for one of the Safe's import keys: version 1 for the
 * X25519 key (ADR 0035), version 2 for the hybrid X-Wing key (ADR 0037).
 */
export const safeImportEnvelopeSchema = z.discriminatedUnion('version', [
  z
    .object({
      version: z.literal(1),
      suite: z.literal(SAFE_IMPORT_SUITE),
      /** The device's ephemeral X25519 public key. */
      enc: x25519PublicKeySchema,
      ciphertext: ciphertextSchema,
    })
    .strict(),
  z
    .object({
      version: z.literal(2),
      suite: z.literal(SAFE_IMPORT_HYBRID_SUITE),
      /** The X-Wing ciphertext the device encapsulated for the hybrid key. */
      enc: xwingCiphertextSchema,
      ciphertext: ciphertextSchema,
    })
    .strict(),
]);
export type SafeImportEnvelope = z.infer<typeof safeImportEnvelopeSchema>;

/**
 * The text both sides bind an import to, encoded as UTF-8: the AES-GCM authenticated
 * data. The HKDF info is {@link safeImportKdfInfo}; the salt is `enc ‖ pkR`, the raw
 * ephemeral public key followed by the raw import public key.
 */
export function safeImportBindingText(binding: SafeImportBinding): string {
  return canonicalJson({
    importKeyId: binding.importKeyId,
    name: binding.name,
    owner: ownerFields(binding.owner),
    projectId: binding.projectId,
    secretId: binding.secretId,
    version: binding.version,
  });
}

/**
 * The HKDF info of an import: the envelope version's label, a newline and the binding
 * text, as UTF-8. Both versions share the construction; the label keeps their keys apart.
 */
export function safeImportKdfInfo(binding: SafeImportBinding, version: 1 | 2 = 1): string {
  const label = version === 1 ? SAFE_IMPORT_LABEL : SAFE_IMPORT_HYBRID_LABEL;
  return `${label}\n${safeImportBindingText(binding)}`;
}
