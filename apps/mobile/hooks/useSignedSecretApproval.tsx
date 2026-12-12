import {
  secretDeliveryOf,
  shownRequest,
  trustedCliSummary,
  type DeviceSignedApproval,
  type SecretApprovalCard,
  type SecretUse,
} from '@verity/mobile';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { useConfirm } from '../components/ui';
import {
  enrollFirstApprovalDevice,
  secretSigningReadiness,
  signSecretUse,
  type SecretSigningReadiness,
} from '../lib/approvalDevices';
import { createVerityClient } from '../lib/client';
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
  const client = useMemo(() => createVerityClient(), []);
  const [readiness, setReadiness] = useState<SecretSigningReadiness>();
  const [error, setError] = useState<string>();
  const [deciding, setDeciding] = useState(false);
  const busy = useRef(false);
  const [confirm, sheet] = useConfirm();
  const projectId = card?.projectId;

  useEffect(() => {
    setReadiness(undefined);
    if (projectId === undefined || client === null) return;
    let current = true;
    secretSigningReadiness(client, projectId).then(
      (next) => current && setReadiness(next),
      () => current && setReadiness(undefined),
    );
    return () => {
      current = false;
    };
  }, [client, projectId]);

  const allow = useCallback(
    (options: { plaintext?: boolean } = {}) => {
      if (card === undefined || submit === undefined || client === null || busy.current) return;
      // Held from the tap on, so a second tap cannot start a second signature or sheet.
      const hold = () => {
        busy.current = true;
        setDeciding(true);
      };
      const release = () => {
        busy.current = false;
        setDeciding(false);
      };
      const fail = (cause: unknown) =>
        setError(cause instanceof Error ? cause.message : 'Could not approve. Nothing ran.');
      const signAndDecide = async () => {
        const deviceApproval = await signSecretUse(client, card.projectId, card, use());
        await submit(deviceApproval, options);
      };
      hold();
      setError(undefined);
      void (async () => {
        try {
          // Asked again unless ready: the device may have been added meanwhile.
          const now =
            readiness?.state === 'ready'
              ? readiness
              : await secretSigningReadiness(client, card.projectId);
          if (now.state === 'unavailable') throw new Error(now.message);
          if (now.state === 'add-device')
            throw new Error(
              'Add this device in Settings › App & Server › Secret approvals first. A device ' +
                'that already approves secrets confirms it.',
            );
          if (now.state === 'ready') {
            await signAndDecide();
            release();
            return;
          }
        } catch (cause) {
          fail(cause);
          release();
          return;
        }
        // The sheet can be dismissed without an answer; only its confirm holds again.
        release();
        confirm({
          title: 'Use this device to approve secrets?',
          message:
            'Protected secrets on this server are approved with Face ID on this device. You ' +
            'can add more devices later in Secret approvals.',
          confirmLabel: 'Use this device',
          onConfirm: async () => {
            if (busy.current) return;
            hold();
            try {
              await enrollFirstApprovalDevice(client, card.projectId);
              setReadiness({ state: 'ready' });
              await signAndDecide();
            } catch (cause) {
              fail(cause);
            } finally {
              release();
            }
          },
        });
      })();
    },
    [card, client, confirm, readiness, submit, use],
  );

  return {
    card,
    unavailable:
      submit === undefined
        ? 'This request cannot be approved here.'
        : client === null
          ? 'Connect to a server first.'
          : readiness?.state === 'unavailable'
            ? readiness.message
            : undefined,
    error,
    deciding,
    allow,
    sheet,
  };
}
