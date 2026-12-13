import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { useConfirm } from '../components/ui';
import {
  enrollFirstApprovalDevice,
  secretSigningReadiness,
  type SecretSigningReadiness,
} from '../lib/approvalDevices';
import { createVerityClient } from '../lib/client';

/**
 * Something this device signs for protected secrets (ADR 0038): a use, a new value or a
 * change of protection. `run` makes sure this device approves first. The first signature
 * on an instance without an approval device asks once to use this device; a device that
 * another one has to add first is sent to Secret approvals.
 */
export interface DeviceSignature {
  client: ReturnType<typeof createVerityClient>;
  /** Why this device cannot sign, such as in a browser. */
  unavailable: string | undefined;
  /** Another device that approves secrets has to add this one first. */
  needsAdding: boolean;
  /** The last attempt's failure. */
  error: string | undefined;
  /** Signing or sending is under way; a second tap would sign a second statement. */
  deciding: boolean;
  /** Runs `act`, which signs and sends, once this device approves secrets. */
  run: (act: () => Promise<unknown>) => void;
  /** The confirmation for setting up this device; render it once. */
  sheet: ReactNode;
}

export function useDeviceSignature(projectId: string | undefined): DeviceSignature {
  const client = useMemo(() => createVerityClient(), []);
  const [readiness, setReadiness] = useState<SecretSigningReadiness>();
  const [error, setError] = useState<string>();
  const [deciding, setDeciding] = useState(false);
  const busy = useRef(false);
  const [confirm, sheet] = useConfirm();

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

  const run = useCallback(
    (act: () => Promise<unknown>) => {
      if (projectId === undefined || client === null || busy.current) return;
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
      hold();
      setError(undefined);
      void (async () => {
        try {
          // Asked again unless ready: the device may have been added meanwhile.
          const now =
            readiness?.state === 'ready'
              ? readiness
              : await secretSigningReadiness(client, projectId);
          if (now.state === 'unavailable') throw new Error(now.message);
          if (now.state === 'add-device')
            throw new Error(
              'Add this device in Settings › App & Server › Secret approvals first. A device ' +
                'that already approves secrets confirms it.',
            );
          if (now.state === 'ready') {
            await act();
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
              await enrollFirstApprovalDevice(client, projectId);
              setReadiness({ state: 'ready' });
              await act();
            } catch (cause) {
              fail(cause);
            } finally {
              release();
            }
          },
        });
      })();
    },
    [client, confirm, projectId, readiness],
  );

  return {
    client,
    unavailable:
      client === null
        ? 'Connect to a server first.'
        : readiness?.state === 'unavailable'
          ? readiness.message
          : undefined,
    needsAdding: readiness?.state === 'add-device',
    error,
    deciding,
    run,
    sheet,
  };
}
