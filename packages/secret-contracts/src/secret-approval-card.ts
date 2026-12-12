import { z } from 'zod';
import { positiveVersionSchema, secretContractIdSchema, sha256HexSchema } from './common.js';
import { MAX_MANAGED_DEV_SERVER_SECRETS, secretProtectionSchema } from './device-approval.js';
import { brokeredHttpRequestAliases, type BrokeredHttpRequest } from './tool.js';

/**
 * What the Server writes onto an approval card about the built-in secrets a request names
 * (ADR 0038), as `secretApproval`. The app shows the card and, for a protected secret,
 * signs a statement built from exactly these entries, so the Safe refuses the use when
 * any of them no longer matches the secret it holds.
 *
 * The Server always sets the field on a card that names secrets, so an agent's input of
 * the same name never reaches the app. A Server could still misreport an entry; the Safe
 * compares every signed entry with its own record, so a wrong entry only makes the use
 * fail, and a missing `protected` mark only makes the app ask for the unsigned decision
 * the Safe then refuses.
 */
export const secretApprovalEntrySchema = z
  .object({
    /** The reference as the request names it. */
    alias: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[!-~]+$/u),
    secretId: secretContractIdSchema,
    version: positiveVersionSchema,
    /** The project that owns the secret; differs from the card's for a shared secret. */
    ownerProjectId: secretContractIdSchema,
    /** SHA-256 of the canonical JSON of the stored ciphertext, as the Safe fingerprints it. */
    valueSha256: sha256HexSchema,
    protection: secretProtectionSchema,
  })
  .strict();
export type SecretApprovalEntry = z.infer<typeof secretApprovalEntrySchema>;

export const secretApprovalCardSchema = z
  .object({
    /** The project the agent works in, which a use statement names. */
    projectId: secretContractIdSchema,
    secrets: z
      .array(secretApprovalEntrySchema)
      .max(MAX_MANAGED_DEV_SERVER_SECRETS)
      .refine(
        (list) => new Set(list.map((entry) => entry.alias)).size === list.length,
        'each alias appears once',
      ),
  })
  .strict();
export type SecretApprovalCard = z.infer<typeof secretApprovalCardSchema>;

/** A use of any secret on the card needs a statement signed on a registered device. */
export function secretApprovalNeedsDevice(card: SecretApprovalCard): boolean {
  return card.secrets.some((entry) => entry.protection !== 'none');
}

/**
 * The `secrets` of an `http` statement for `request`: one entry per alias the request
 * uses, as the Safe expects them. Throws when the card lacks one, since a statement that
 * leaves a secret out is refused and must not be signed.
 */
export function httpApprovalSecrets(card: SecretApprovalCard, request: BrokeredHttpRequest) {
  const byAlias = new Map(card.secrets.map((entry) => [entry.alias, entry]));
  return [...new Set(brokeredHttpRequestAliases(request))].map((alias) => {
    const entry = byAlias.get(alias);
    if (entry === undefined) throw new TypeError(`the card does not describe ${alias}`);
    // Only what the statement signs: the protection mark is not part of it.
    const { alias: name, secretId, version, ownerProjectId, valueSha256 } = entry;
    return { alias: name, secretId, version, ownerProjectId, valueSha256 };
  });
}
