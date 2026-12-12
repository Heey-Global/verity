// Project settings › Secrets › one secret › Protection (docs/adr/0038-device-signed-approvals.md).
// A protected secret is used and replaced only with Face ID on a device that approves
// secrets. Switching it either way is itself signed on this device.
import {
  secretProtectionStatement,
  type SafeSecret,
  type SafeSecretProtection,
  type VerityClient,
} from '@verity/mobile';
import { useEffect, useRef, useState } from 'react';

import { useDeviceSignature } from '../../hooks/useDeviceSignature';
import { signWithThisDevice } from '../../lib/approvalDevices';
import { safeSecretErrorMessage } from '../../lib/safeSecrets';
import { ToggleRow, type ConfirmRequest } from '../ui';
import { SettingsGroup, SettingsListPanel } from './SettingsChrome';

export function SecretProtection({
  client,
  projectId,
  secret,
  confirm,
  onProtection,
  onError,
}: {
  client: VerityClient;
  projectId: string;
  secret: Pick<SafeSecret, 'id' | 'name' | 'version'>;
  confirm: (request: ConfirmRequest) => void;
  /** Reports whether the secret is protected, once read and after each change. */
  onProtection: (protectedOn: boolean) => void;
  onError: (message: string | undefined) => void;
}) {
  const [state, setState] = useState<SafeSecretProtection>();
  const signature = useDeviceSignature(projectId);
  const { run } = signature;
  // Kept current without reloading: a caller may pass new callbacks on every render.
  const report = useRef({ onProtection, onError });
  report.current = { onProtection, onError };

  // Read from the Safe again whenever the value changes: the statement names it.
  useEffect(() => {
    let current = true;
    client.safeSecrets.protection.get(projectId, secret.id).then(
      (next) => {
        if (!current) return;
        setState(next);
        report.current.onProtection(next.protection !== 'none');
      },
      (caught: unknown) => {
        if (current)
          report.current.onError(safeSecretErrorMessage(caught, 'Could not read its protection'));
      },
    );
    return () => {
      current = false;
    };
  }, [client, projectId, secret.id, secret.version]);

  // Also cleared when a further attempt starts, so a stale message does not stay; an
  // error of the page is left alone until this section has reported one.
  const reported = useRef(false);
  useEffect(() => {
    if (signature.error === undefined && !reported.current) return;
    reported.current = true;
    report.current.onError(signature.error);
  }, [signature.error]);

  const protectedOn = state !== undefined && state.protection !== 'none';
  const change = (turnOn: boolean) => {
    if (state === undefined) return;
    const apply = () =>
      run(async () => {
        const approval = await signWithThisDevice(client, projectId, (context) =>
          secretProtectionStatement(
            {
              projectId,
              secretId: secret.id,
              protection: turnOn ? 'device' : 'none',
              current: state.current,
              ...(turnOn ? {} : { revision: state.revision }),
            },
            context,
          ),
        );
        try {
          const next = await client.safeSecrets.protection.set(projectId, secret.id, approval);
          setState(next);
          report.current.onProtection(next.protection !== 'none');
        } catch (caught) {
          throw new Error(safeSecretErrorMessage(caught, 'Could not change its protection'));
        }
      });
    confirm(
      turnOn
        ? {
            title: `Protect ${secret.name}?`,
            message:
              'From now on, every use by an agent and every new value needs Face ID on a device that approves secrets. "Allow for this session" and "Allow for 30 days" no longer apply to it. You confirm this change with Face ID.',
            confirmLabel: 'Protect',
            onConfirm: apply,
          }
        : {
            title: `Remove protection from ${secret.name}?`,
            message:
              'Agents can then use it with an ordinary approval again, without a device signature. You confirm this change with Face ID.',
            confirmLabel: 'Remove',
            destructive: true,
            onConfirm: apply,
          },
    );
  };

  const unavailable = signature.unavailable !== undefined;
  return (
    <SettingsGroup
      title="Protection"
      description={
        unavailable
          ? 'Turn protection on or off in the Verity app on a device that approves secrets.'
          : 'Each use and each new value needs Face ID on a device that approves secrets.'
      }
    >
      <SettingsListPanel>
        <ToggleRow
          leading={{ icon: 'shield' }}
          title="Approve every use on a device"
          subtitle={protectedOn ? 'On · the Safe checks the signature' : 'Off'}
          value={protectedOn}
          disabled={state === undefined || unavailable || signature.deciding}
          onValueChange={change}
        />
      </SettingsListPanel>
      {signature.sheet}
    </SettingsGroup>
  );
}
