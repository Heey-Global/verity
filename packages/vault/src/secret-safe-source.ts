import {
  base64Schema,
  positiveVersionSchema,
  safeKeyOwnerSchema,
  safeSecretNameSchema,
  secretContractIdSchema,
} from '@verity/secret-contracts';
import { z } from 'zod';

const referenceSchema = z
  .string()
  .min(1)
  .max(64 + 1 + 64 + 1 + 128);
const nameSchema = z.string().min(1).max(256);
export const dopplerSourceSchema = z
  .object({
    reference: referenceSchema,
    dopplerProject: nameSchema,
    dopplerConfig: nameSchema,
    secretName: nameSchema,
    token: z.string().min(1).max(4096),
  })
  .strict();
export const wrappedOwnerKeySchema = z
  .object({ keyId: secretContractIdSchema, wrapped: base64Schema.min(1).max(128) })
  .strict();
/** A stored value as the Safe needs it; the record schema checks the rest when it is saved. */
export const builtinSecretSchema = z
  .object({
    id: secretContractIdSchema,
    projectId: secretContractIdSchema,
    name: safeSecretNameSchema,
    owner: safeKeyOwnerSchema,
    version: positiveVersionSchema,
    keyId: secretContractIdSchema,
    nonce: base64Schema.length(16),
    ciphertext: base64Schema.min(1).max(90_000),
  })
  .strict();
export const builtinSourceSchema = z
  .object({
    reference: referenceSchema,
    storage: z.literal('builtin'),
    secret: builtinSecretSchema,
    ownerKey: wrappedOwnerKeySchema,
  })
  .strict();
export const secretSourceSchema = z.union([dopplerSourceSchema, builtinSourceSchema]);

/** A Doppler config and the person's Doppler token to read one secret with. */
export type DopplerSecretSource = z.infer<typeof dopplerSourceSchema>;
/** A built-in secret: its stored ciphertext and wrapped owner key (ADR 0035). */
export type BuiltinSecretSource = z.infer<typeof builtinSourceSchema>;
/** Where one referenced secret is read from. */
export type SecretHttpSource = DopplerSecretSource | BuiltinSecretSource;
/** One value to release: a {@link SecretHttpSource} without the request's reference. */
export type SecretReleaseSource =
  Omit<DopplerSecretSource, 'reference'> | Omit<BuiltinSecretSource, 'reference'>;
