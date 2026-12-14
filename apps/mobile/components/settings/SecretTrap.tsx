// Project settings › Secrets › Advanced (docs/adr/0038-device-signed-approvals.md): the
// trap secret Verity sets up on its own. A normal agent never touches it; one that does
// stops all secrets of the project. Turning it off is signed on this device and removes
// it; turning it on again needs no signature, as it only adds a way to stop.
import { secretProtectionStatement, type SafeDecoyState, type VerityClient } from '@verity/mobile';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { useDeviceSignature } from '../../hooks/useDeviceSignature';
import { signWithThisDevice } from '../../lib/approvalDevices';
import { deviceLabel } from '../../lib/deviceLabel';
import { safeSecretErrorMessage } from '../../lib/safeSecrets';
import { ToggleRow, useConfirm } from '../ui';
import { SettingsGroup, SettingsListPanel } from './SettingsChrome';

/** The trap's state for people with Manage; `undefined` while unread or for others. */
function useTrap(client: VerityClient, projectId: string, enabled: boolean) {
  const [state, setState] = useState<{ projectId: string; trap: SafeDecoyState }>();
  useFocusEffect(
    useCallback(() => {
      if (!enabled) return undefined;
      let active = true;
      // A failed read keeps what was shown; a Server without traps answers nothing useful.
      client.safeSecrets.decoy.get(projectId).then(
        (trap) => active && setState({ projectId, trap }),
        () => undefined,
      );
      return () => {
        active = false;
      };
    }, [client, enabled, projectId]),
  );
  const trap = enabled && state?.projectId === projectId ? state.trap : undefined;
  return [trap, (next: SafeDecoyState) => setState({ projectId, trap: next })] as const;
}

export function SecretTrapGroup({
  client,
  projectId,
  manage,
  onChanged,
  onError,
}: {
  client: VerityClient;
  projectId: string;
  manage: boolean;
  /** The trap secret came or went, so the list is read again. */
  onChanged: () => void;
  onError: (message: string | undefined) => void;
}) {
  const [trap, setTrap] = useTrap(client, projectId, manage);
  // Only someone who manages the project can turn the trap off.
  const signature = useDeviceSignature(manage ? projectId : undefined);
  const [confirm, sheet] = useConfirm();
  // A failed signature is reported like the page's other errors; kept current without
  // reloading, as a caller may pass a new callback on every render.
  const report = useRef(onError);
  report.current = onError;
  useEffect(() => {
    if (signature.error !== undefined) report.current(signature.error);
  }, [signature.error]);
  if (trap === undefined || trap.state === 'none') return null;

  const on = trap.state === 'on';
  const unsignable = signature.unavailable !== undefined || signature.needsAdding;
  const turnOn = async () => {
    try {
      setTrap(await client.safeSecrets.decoy.turnOn(projectId));
      onError(undefined);
      onChanged();
    } catch (caught) {
      onError(safeSecretErrorMessage(caught, 'Could not turn the trap on'));
    }
  };
  const turnOff = (secretId: string, name: string) =>
    confirm({
      title: 'Turn off the trap?',
      message: `Verity removes ${name}. You confirm with Face ID.`,
      confirmLabel: 'Turn off',
      destructive: true,
      onConfirm: () =>
        signature.run(async () => {
          const current = await client.safeSecrets.protection.get(projectId, secretId);
          const approval = await signWithThisDevice(client, projectId, (context) =>
            secretProtectionStatement(
              {
                projectId,
                secretId,
                protection: 'none',
                current: current.current,
                ...(current.revision === undefined ? {} : { revision: current.revision }),
              },
              context,
            ),
          );
          try {
            setTrap(await client.safeSecrets.decoy.turnOff(projectId, approval));
          } catch (caught) {
            throw new Error(safeSecretErrorMessage(caught, 'Could not turn the trap off'));
          }
          onError(undefined);
          onChanged();
        }),
    });

  return (
    <SettingsGroup
      title="Advanced"
      description={
        on && unsignable
          ? Platform.OS === 'web'
            ? 'Turn the trap off in the Verity app.'
            : (signature.unavailable ??
              `Set up this ${deviceLabel()} under Secret approvals to turn the trap off.`)
          : 'A fake secret that catches hijacked agents. A normal agent never touches it. If one does, Verity stops all secrets.'
      }
    >
      <SettingsListPanel>
        <ToggleRow
          leading={{ icon: 'shield' }}
          title="Trap secret"
          subtitle={on ? 'On' : 'Off'}
          value={on}
          disabled={(on && unsignable) || signature.deciding}
          onValueChange={(next) => {
            if (next) void turnOn();
            else if (trap.state === 'on') turnOff(trap.secretId, trap.name);
          }}
        />
      </SettingsListPanel>
      {sheet}
      {signature.sheet}
    </SettingsGroup>
  );
}
