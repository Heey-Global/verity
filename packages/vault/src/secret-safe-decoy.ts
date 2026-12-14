import { randomBytes, randomInt, randomUUID } from 'node:crypto';

import {
  SAFE_DECOY_CATALOG,
  base64Schema,
  safeDecoyNameSchema,
  secretContractIdSchema,
  type SafeDecoyName,
} from '@verity/secret-contracts';
import { z } from 'zod';

import { approvalTransaction, type ApprovalContext } from './secret-safe-emergency.js';
import { sealedValueFingerprint } from './secret-safe-protection.js';
import type { SafeKeyring, SealedValue, WrappedOwnerKey } from './safe-keyring.js';
import { wrappedOwnerKeySchema } from './secret-safe-source.js';

export const decoyFrameSchema = z
  .object({
    type: z.literal('decoy'),
    version: z.literal(1),
    projectId: secretContractIdSchema,
    name: safeDecoyNameSchema,
    /** The project's data key; omitted for a project without one yet. */
    ownerKey: wrappedOwnerKeySchema.optional(),
  })
  .strict();

export const decoyedFrameSchema = z
  .object({
    type: z.literal('decoyed'),
    /** Chosen by the Safe, so no caller can point a decoy at an existing secret. */
    secretId: secretContractIdSchema,
    ownerKey: wrappedOwnerKeySchema,
    keyId: secretContractIdSchema,
    nonce: base64Schema.length(16),
    ciphertext: base64Schema.min(1).max(1024),
  })
  .strict();

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A value shaped like the credential the name suggests, and worthless. */
function decoyValue(name: SafeDecoyName): Buffer {
  const shape = SAFE_DECOY_CATALOG.find((entry) => entry.name === name);
  if (shape === undefined) throw new RangeError('not a decoy name');
  let body = '';
  for (let index = 0; index < shape.length; index += 1)
    body += ALPHABET[randomInt(ALPHABET.length)];
  return Buffer.from(`${shape.prefix}${body}`, 'utf8');
}

/**
 * Creates a trap secret (ADR 0038): a value only the Safe ever holds, sealed like any
 * stored secret and marked as a canary in the same step. It needs no device, because it
 * touches no real secret and only adds a way to stop the project. The Safe picks a fresh
 * ID for it, so this cannot turn a real secret into a canary or clear a protection.
 */
export async function serveDecoy(
  frame: z.infer<typeof decoyFrameSchema>,
  keyring: SafeKeyring,
  context: ApprovalContext,
): Promise<z.infer<typeof decoyedFrameSchema>> {
  const owner = { kind: 'project', projectId: frame.projectId } as const;
  const secretId = randomUUID();
  const ownerKey = frame.ownerKey ?? keyring.createOwnerKey(owner);
  const value = decoyValue(frame.name);
  let sealed: SealedValue;
  try {
    sealed = keyring.sealValue(
      value,
      { id: secretId, projectId: frame.projectId, name: frame.name, owner, version: 1 },
      ownerKey,
    );
  } finally {
    value.fill(0);
  }
  await approvalTransaction(context, () => ({
    result: undefined,
    unsignedDecoy: true as const,
    protection: {
      projectId: frame.projectId,
      secretId,
      protection: 'canary' as const,
      version: 1,
      valueSha256: sealedValueFingerprint(sealed),
      revision: randomBytes(16).toString('base64url'),
    },
  }));
  return { type: 'decoyed', secretId, ownerKey, ...sealed };
}

export type SafeDecoy = { secretId: string; ownerKey: WrappedOwnerKey; sealed: SealedValue };
