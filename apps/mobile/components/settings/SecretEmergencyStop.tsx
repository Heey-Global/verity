// Project settings › Secrets: the project's Secret Safe emergency stop
// (docs/adr/0038-device-signed-approvals.md). Anyone with Manage stops every secret of
// the project at once without a signature; resuming is signed with Face ID on a device
// that approves secrets and names the stop the person saw, so a canary that fires
// meanwhile keeps the project stopped.
import {
  emergencyResumeStatement,
  type EmergencyStopState,
  type VerityClient,
} from '@verity/mobile';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import { Platform } from 'react-native';

import { useDeviceSignature } from '../../hooks/useDeviceSignature';
import { signWithThisDevice } from '../../lib/approvalDevices';
import { deviceLabel } from '../../lib/deviceLabel';
import {
  emergencyResumeMessage,
  emergencyStopNotice,
  type StopNames,
} from '../../lib/safeEmergencyStop';
import { Button, HintBox, useConfirm } from '../ui';
import { SettingsGroup } from './SettingsChrome';

/**
 * The project's stop as the Safe reports it, read whenever the screen gains focus.
 * `undefined` while unread, for people without Manage, and when the Server or its
 * Safe offers no stop: then nothing about it is shown. A later failed read keeps the
 * last state.
 */
export function useEmergencyStop(client: VerityClient, projectId: string, enabled: boolean) {
  const [held, setState] = useState<EmergencyStopState>();
  // Every state names its project; one kept from another project is never shown here.
  const state = held?.projectId === projectId ? held : undefined;
  useFocusEffect(
    useCallback(() => {
      if (!enabled) {
        setState(undefined);
        return undefined;
      }
      let active = true;
      // A failed read keeps what was shown: a stop must not vanish on a network blip.
      client.safeSecrets.emergencyStop.get(projectId).then(
        (next) => active && setState(next),
        () => undefined,
      );
      return () => {
        active = false;
      };
    }, [client, enabled, projectId]),
  );
  return [state, setState] as const;
}

/** The notice at the top of the page while the project's secrets are stopped. */
export function EmergencyStopNotice({
  client,
  projectId,
  state,
  names,
  onState,
}: {
  client: VerityClient;
  projectId: string;
  state: EmergencyStopState | undefined;
  names: StopNames;
  onState: (next: EmergencyStopState) => void;
}) {
  const signature = useDeviceSignature(state?.stopped ? projectId : undefined);
  const [confirm, sheet] = useConfirm();
  if (state === undefined || !state.stopped) return null;
  const stop = state;
  const notice = emergencyStopNotice(stop, names);
  const resume = () =>
    confirm({
      title: 'Resume all secrets?',
      message: emergencyResumeMessage(stop, names),
      confirmLabel: 'Resume',
      onConfirm: () =>
        signature.run(async () => {
          try {
            const approval = await signWithThisDevice(client, projectId, (context) =>
              emergencyResumeStatement(stop, context),
            );
            onState(await client.safeSecrets.emergencyStop.resume(projectId, approval));
          } catch (caught) {
            // The Safe refuses a resume for a stop that is no longer current, such as after
            // another canary fired: read the stop again so the notice names that one.
            client.safeSecrets.emergencyStop.get(projectId).then(onState, () => undefined);
            throw caught;
          }
        }),
    });
  // A browser holds no approval key; the app on a device that approves secrets does.
  const browser = Platform.OS === 'web';
  return (
    <>
      <HintBox
        title={notice.title}
        message={
          // A refusal is shown with the cause of the stop that is current now.
          signature.error !== undefined
            ? `${signature.error} ${notice.message}`
            : browser || signature.unavailable === undefined
              ? notice.message
              : `${notice.message} ${signature.unavailable}`
        }
      >
        {browser ? (
          <Button
            label="Resume in the Verity app"
            variant="secondary"
            size="small"
            disabled
            onPress={() => undefined}
          />
        ) : signature.needsAdding ? (
          <Button
            label={`Set up this ${deviceLabel()}`}
            variant="secondary"
            size="small"
            onPress={() => router.push('/settings/secret-approvals' as Href)}
          />
        ) : (
          <Button
            label="Resume with Face ID"
            size="small"
            loading={signature.deciding}
            disabled={signature.unavailable !== undefined}
            onPress={resume}
          />
        )}
      </HintBox>
      {sheet}
      {signature.sheet}
    </>
  );
}

/** The group at the end of the page that stops every secret of the project. */
export function EmergencyStopGroup({
  client,
  projectId,
  state,
  onState,
  onError,
}: {
  client: VerityClient;
  projectId: string;
  state: EmergencyStopState | undefined;
  onState: (next: EmergencyStopState) => void;
  onError: (message: string | undefined) => void;
}) {
  const [confirm, sheet] = useConfirm();
  if (state === undefined || state.stopped) return null;
  const stop = () =>
    confirm({
      title: 'Stop all secrets?',
      message:
        'Agents get no secret from now on, not even with an approval. Resuming needs Face ID.',
      confirmLabel: 'Stop',
      destructive: true,
      onConfirm: async () => {
        try {
          onState(await client.safeSecrets.emergencyStop.stop(projectId));
          onError(undefined);
        } catch (caught) {
          onError(caught instanceof Error ? caught.message : 'Could not stop the secrets.');
        }
      },
    });
  return (
    <SettingsGroup
      title="Emergency stop"
      description="Blocks every secret of this project at once, for example when an agent behaves unexpectedly. Resuming needs Face ID on a device that approves secrets."
    >
      <Button label="Stop all secrets" variant="destructive" onPress={stop} fullWidth />
      {sheet}
    </SettingsGroup>
  );
}
