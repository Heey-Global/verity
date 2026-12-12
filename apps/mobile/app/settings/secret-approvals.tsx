// Settings › App & Server › Secret approvals: the devices that approve protected secrets
// (docs/adr/0038-device-signed-approvals.md). It lists the person's own devices, removes
// one, adds this device by comparing digits, and confirms another device's request.
import type { DevicePairing, RegisteredApprovalDevice, VerityClient } from '@verity/mobile';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';

import {
  AddThisDeviceSheet,
  ConfirmDeviceSheet,
  useBiometricName,
} from '../../components/settings/ApprovalDeviceSheets';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsMessage,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { settingsStyles } from '../../components/settings/settingsStyles';
import { Button, ConfirmSheet, Row, StatusDot, Text } from '../../components/ui';
import {
  loadApprovalDevices,
  removeApprovalDevice,
  type ApprovalDevicesState,
} from '../../lib/approvalDevices';
import { approvalSignerAvailability } from '../../lib/approvalSigner';
import { createVerityClient } from '../../lib/client';
import { deviceLabel } from '../../lib/deviceLabel';

/** How often a device that approves looks for requests to confirm while this screen is open. */
const REQUEST_POLL_MS = 3000;

export default function SecretApprovalsScreen() {
  const client = useMemo(() => createVerityClient(), []);
  if (!client)
    return (
      <SettingsMessage
        title="Not connected"
        subtitle="Connect to your Verity server to manage secret approvals."
        screenTitle="Secret approvals"
      />
    );
  return <SecretApprovalsView client={client} />;
}

type Loaded = ApprovalDevicesState & { projectId: string };

function deviceIcon(label: string): 'tablet' | 'smartphone' {
  return /ipad|tablet/iu.test(label) ? 'tablet' : 'smartphone';
}

/**
 * The text under the list. It names the next useful step: a second device while only one
 * approves, and where this device gets confirmed while it does not approve yet.
 */
export function approvalsFootnote(input: {
  own: RegisteredApprovalDevice[];
  anyDevice: boolean;
  registered: boolean;
  thisDevice: string;
  signer: { available: true } | { available: false; message: string };
}): string {
  const { own, anyDevice, registered, thisDevice, signer } = input;
  if (Platform.OS === 'web')
    return 'A web browser cannot approve protected secrets. Manage these devices in the Verity app on your iPhone or iPad.';
  if (registered)
    return own.length > 1
      ? 'Lost a device? Remove it here. The last device cannot be removed.'
      : `Only this ${thisDevice} approves. Add another device too, so you can still approve if you lose this one: open Secret approvals there and tap “Add this device”.`;
  if (!signer.available) return signer.message;
  if (!anyDevice)
    return `No device approves secrets yet. The first time you allow a protected secret, Verity asks to use this ${thisDevice}.`;
  const confirmer = own[0];
  return confirmer !== undefined
    ? `This ${thisDevice} does not approve yet. You confirm it on ${confirmer.label}.`
    : `This ${thisDevice} does not approve yet. A device that already approves secrets on this server confirms it.`;
}

function SecretApprovalsView({ client }: { client: VerityClient }) {
  const thisDevice = deviceLabel();
  const biometrics = useBiometricName();
  const [loaded, setLoaded] = useState<Loaded | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [signer, setSigner] = useState<{ available: true } | { available: false; message: string }>(
    { available: true },
  );
  const [removing, setRemoving] = useState<RegisteredApprovalDevice | undefined>(undefined);
  const [adding, setAdding] = useState(false);
  const [request, setRequest] = useState<DevicePairing | undefined>(undefined);
  // Requests this device denied or finished; the relay may list them a moment longer.
  const [handled] = useState(() => new Set<string>());
  const reloadTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const mounted = useRef(true);
  const project = useRef<string | undefined>(undefined);
  useEffect(
    () => () => {
      mounted.current = false;
      reloadTimers.current.forEach(clearTimeout);
    },
    [],
  );

  const load = useCallback(async () => {
    try {
      // The Safe and its import key serve the whole server; any visible project reaches them.
      // Kept once chosen: a running request must not restart because a reload listed
      // the projects in another order.
      const projectId = (project.current ??= (await client.listProjects())[0]?.id);
      if (!mounted.current) return;
      if (projectId === undefined) {
        setError('Secret approvals are available once you have a project.');
        return;
      }
      const state = await loadApprovalDevices(client, projectId);
      if (!mounted.current) return;
      setLoaded({ ...state, projectId });
      setError(undefined);
    } catch (cause) {
      if (mounted.current)
        setError(cause instanceof Error ? cause.message : 'Could not load the devices.');
    }
  }, [client]);

  useEffect(() => {
    void load();
    void approvalSignerAvailability().then(setSigner);
  }, [load]);

  // A device that approves picks up requests to confirm, such as the one a push announced.
  const approves = loaded?.thisDevice !== undefined;
  const personId = loaded?.personId;
  const devices = loaded?.devices;
  useEffect(() => {
    // Not over another dialog: a request would otherwise open on top of a removal.
    if (!approves || personId === undefined || devices === undefined) return;
    if (request !== undefined || adding || removing !== undefined || busy) return;
    let stopped = false;
    const look = async () => {
      const pairings: DevicePairing[] = await client.safeSecrets.approvalDevices.pairings
        .list()
        .catch(() => []);
      // Another account's request reaches this device only while that account has no
      // device of its own; the registry this screen read says whether that holds.
      const open = pairings.find(
        (p) =>
          p.state === 'waiting' &&
          !handled.has(p.id) &&
          (p.personId === personId || !devices.some((d) => d.personId === p.personId)),
      );
      if (stopped) return;
      if (open !== undefined) setRequest(open);
      // The next read only after this one: a slow relay gets one request at a time.
      else timer = setTimeout(() => void look(), REQUEST_POLL_MS);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    void look();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [approves, personId, devices, request, adding, removing, busy, client, handled]);

  const own =
    loaded === undefined
      ? []
      : loaded.devices
          .filter((device) => device.personId === loaded.personId)
          // This device first.
          .sort(
            (a, b) =>
              Number(b.keyId === loaded.thisDevice?.keyId) -
              Number(a.keyId === loaded.thisDevice?.keyId),
          );
  const native = Platform.OS !== 'web';
  const canAdd =
    native &&
    signer.available &&
    loaded !== undefined &&
    loaded.thisDevice === undefined &&
    loaded.devices.length > 0;
  const confirmer = own.length === 1 ? `your ${own[0]!.label}` : 'a device that approves';

  return (
    <>
      <SettingsScaffold
        title="Secret approvals"
        detail
        onRetry={() => void load()}
        state={{ error, saving: busy }}
        {...(canAdd
          ? {
              footer: (
                <Button
                  label={`Add this ${thisDevice}`}
                  fullWidth
                  onPress={() => setAdding(true)}
                />
              ),
            }
          : {})}
      >
        <SettingsGroup
          title="Devices that approve"
          description={`Protected secrets are used only after one of these devices allows it with ${Platform.OS === 'ios' ? 'Face ID or Touch ID' : 'biometrics'}.`}
        >
          {own.length > 0 ? (
            <SettingsListPanel>
              {own.map((device) => {
                const current = device.keyId === loaded?.thisDevice?.keyId;
                return (
                  <Row
                    key={device.keyId}
                    leading={{ icon: deviceIcon(device.label) }}
                    title={device.label}
                    trailing={
                      current ? (
                        <StatusDot intent="ready" label="This device" />
                      ) : approves && native && own.length > 1 ? (
                        <Button
                          label="Remove"
                          variant="destructive"
                          size="compact"
                          onPress={() => setRemoving(device)}
                        />
                      ) : undefined
                    }
                  />
                );
              })}
            </SettingsListPanel>
          ) : null}
          {loaded !== undefined ? (
            <Text style={settingsStyles.groupFootnote}>
              {approvalsFootnote({
                own,
                anyDevice: loaded.devices.length > 0,
                registered: loaded.thisDevice !== undefined,
                thisDevice,
                signer,
              })}
            </Text>
          ) : null}
        </SettingsGroup>
      </SettingsScaffold>
      <ConfirmSheet
        visible={removing !== undefined}
        title={`Remove ${removing?.label ?? 'this device'}?`}
        message={`It can no longer approve protected secrets. You confirm with ${biometrics}.`}
        confirmLabel="Remove"
        destructive
        onCancel={() => setRemoving(undefined)}
        onConfirm={async () => {
          const target = removing;
          setRemoving(undefined);
          if (target === undefined || loaded === undefined) return;
          setBusy(true);
          try {
            await removeApprovalDevice(client, loaded.projectId, target.keyId);
            await load();
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'Could not remove the device.');
          } finally {
            setBusy(false);
          }
        }}
      />
      {adding && loaded !== undefined ? (
        <AddThisDeviceSheet
          client={client}
          projectId={loaded.projectId}
          thisDevice={thisDevice}
          confirmer={confirmer}
          onClose={() => {
            setAdding(false);
            void load();
          }}
          onAdded={() => void load()}
        />
      ) : null}
      {request !== undefined && loaded !== undefined ? (
        <ConfirmDeviceSheet
          client={client}
          projectId={loaded.projectId}
          request={request}
          ownPersonId={loaded.personId}
          onClose={() => {
            handled.add(request.id);
            setRequest(undefined);
          }}
          onConfirmed={() => {
            handled.add(request.id);
            setRequest(undefined);
            // The new device registers itself next, after its own biometric check; show
            // it once it did.
            reloadTimers.current.forEach(clearTimeout);
            if (!mounted.current) return;
            reloadTimers.current = [3, 8, 15, 30].map((seconds) =>
              setTimeout(() => void load(), seconds * 1000),
            );
          }}
        />
      ) : null}
    </>
  );
}
