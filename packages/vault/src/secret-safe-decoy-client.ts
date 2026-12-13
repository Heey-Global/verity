import { SAFE_DECOY_OPERATION, type SafeDecoyName } from '@verity/secret-contracts';

import { decoyedFrameSchema, type SafeDecoy } from './secret-safe-decoy.js';
import {
  approvalExchange,
  assertSecretSafeOperation,
  throwApprovalFailure,
} from './secret-http-service.js';
import { SafeKeyringError, type WrappedOwnerKey } from './safe-keyring.js';

export function assertSafeDecoyCapability(socketPath: string) {
  return assertSecretSafeOperation(socketPath, SAFE_DECOY_OPERATION);
}

/**
 * Has the Safe create a trap secret in a project and mark it as a canary. Returns the
 * value sealed for storage like any imported secret; its plaintext never leaves the Safe.
 */
export async function createSafeDecoy(options: {
  socketPath: string;
  projectId: string;
  secretId: string;
  name: SafeDecoyName;
  ownerKey?: WrappedOwnerKey | undefined;
}): Promise<SafeDecoy> {
  const answer = await approvalExchange(options.socketPath, {
    type: 'decoy',
    version: 1,
    projectId: options.projectId,
    secretId: options.secretId,
    name: options.name,
    ...(options.ownerKey === undefined ? {} : { ownerKey: options.ownerKey }),
  });
  const frame = decoyedFrameSchema.safeParse(answer);
  if (!frame.success) return throwApprovalFailure(answer);
  const { ownerKey, keyId, nonce, ciphertext } = frame.data;
  // A Safe that kept a given owner key must hand back that very key.
  if (
    keyId !== ownerKey.keyId ||
    (options.ownerKey !== undefined && ownerKey.keyId !== options.ownerKey.keyId)
  ) {
    throw new SafeKeyringError();
  }
  return { ownerKey: options.ownerKey ?? ownerKey, sealed: { keyId, nonce, ciphertext } };
}
