import {
  secretDeliveryOf,
  shownRequest,
  trustedCliSummary,
  type DeviceSignedApproval,
  type SecretApprovalCard,
  type SecretUse,
} from '@verity/mobile';
import { useCallback, type ReactNode } from 'react';

import { signSecretUse } from '../lib/approvalDevices';
import { useDeviceSignature } from './useDeviceSignature';
export { protectedSecretCard } from '../lib/protectedSecrets';

/** The use a permission card shows, as the statement names it. */
export function secretUseOf(tool: string, input: unknown): SecretUse {
  const request = shownRequest(input);
  if (tool === 'verity_http_request') return { kind: 'http', request };
  const aliases = trustedCliSummary(input)?.secrets.map((secret) => secret.secretAlias) ?? [];
  const delivery = secretDeliveryOf(
    (input as { secretDelivery?: unknown }).secretDelivery,
    aliases,
  );
  if (delivery === null || delivery === 'unreadable')
    throw new Error('This app cannot read how the secrets reach the program. Nothing ran.');
  return { kind: 'cli', request, delivery };
}

export interface SignedSecretApproval {
  /** Undefined for a card without protected secrets: allow as usual. */
  card: SecretApprovalCard | undefined;
  /** Why this device cannot approve, such as in a browser; Deny still works. */
  unavailable: string | undefined;
  /** The last attempt's failure, shown on the card. */
  error: string | undefined;
  /** Signing or sending is under way; a second tap would sign a second statement. */
  deciding: boolean;
  /** Signs, after the biometric check, and decides; sets up this device first if needed. */
  allow: (options?: { plaintext?: boolean }) => void;
  /** The confirmation for setting up this device; render it once. */
  sheet: ReactNode;
}

/**
 * The allow of a card with a protected secret (ADR 0038): one use, signed on this device.
 * The first approval on an instance with no approval device asks once to use this device;
 * a device that another device has to add first is sent to Secret approvals.
 */
export function useSignedSecretApproval(
  card: SecretApprovalCard | undefined,
  /** The use to sign, read when the person approves. */
  use: () => SecretUse,
  /** Sends the signed approval; undefined where nothing can be decided. */
  submit:
    | ((deviceApproval: DeviceSignedApproval, options: { plaintext?: boolean }) => unknown)
    | undefined,
): SignedSecretApproval {
  const signature = useDeviceSignature(card?.projectId);
  const { client, run } = signature;
  const allow = useCallback(
    (options: { plaintext?: boolean } = {}) => {
      if (card === undefined || submit === undefined || client === null) return;
      run(async () => {
        const deviceApproval = await signSecretUse(client, card.projectId, card, use());
        await submit(deviceApproval, options);
      });
    },
    [card, client, run, submit, use],
  );
  return {
    card,
    unavailable:
      submit === undefined ? 'This request cannot be approved here.' : signature.unavailable,
    error: signature.error,
    deciding: signature.deciding,
    allow,
    sheet: signature.sheet,
  };
}
