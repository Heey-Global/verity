// Where backups are stored: this server, and Verity Backup once the subscription
// includes it. The switch for Verity Backup exists only here; Verity Premium links
// to it (docs/adr/0042-remote-backup-through-uplink.md).
import { type BackupStatus, type VerityClient } from '@verity/mobile';
import { router, type Href } from 'expo-router';
import { useState } from 'react';

import { formatBytes } from '../../../lib/auditLabels';
import {
  Button,
  Card,
  CardHead,
  ConfirmSheet,
  Group,
  HintBox,
  Row,
  StatusDot,
  StatusTag,
  ToggleRow,
} from '../../ui';
import { SettingsGroup } from '../SettingsChrome';
import { formatBackupTime, remoteFailureText } from './backupText';

type Available = Extract<BackupStatus, { available: true }>;
export type RemoteCopy = NonNullable<Available['remote']>;

/** `remote` undefined hides Verity Backup: the subscription does not include it. */
export function LocationSwitches({
  remote,
  onRemoteChange,
}: {
  remote: { value: boolean; disabled?: boolean } | undefined;
  onRemoteChange?: (value: boolean) => void;
}) {
  return (
    <SettingsGroup title="Locations">
      <Group>
        {/* Every copy starts here, and an update can only be undone from here. */}
        <ToggleRow
          leading={{ icon: 'hard-drive' }}
          title="This server"
          subtitle="Always on · backup folder on its disk"
          value
          disabled
          onValueChange={() => undefined}
        />
        {remote !== undefined && onRemoteChange !== undefined ? (
          <ToggleRow
            leading={{ icon: 'cloud' }}
            title="Verity Backup"
            subtitle="Remote copy only you can open"
            value={remote.value}
            disabled={remote.disabled === true}
            onValueChange={onRemoteChange}
          />
        ) : null}
      </Group>
    </SettingsGroup>
  );
}

/** The switches of a server that is set up. Switching on explains itself first. */
export function BackupLocations({
  remote,
  client,
  reload,
}: {
  remote: RemoteCopy | undefined;
  client: VerityClient;
  reload: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);
  const turnOff = async (): Promise<void> => {
    setFailed(false);
    try {
      await client.backupRemote.setEnabled(false);
      await reload();
    } catch {
      setFailed(true);
    } finally {
      setConfirming(false);
    }
  };
  return (
    <>
      <LocationSwitches
        remote={remote && { value: remote.enabled }}
        onRemoteChange={(value) => {
          if (value) router.push('/settings/backup-remote' as Href);
          else setConfirming(true);
        }}
      />
      {failed ? (
        <HintBox
          title="Verity Backup is still on"
          message="Could not save the change. Check your connection and try again."
        />
      ) : null}
      <ConfirmSheet
        visible={confirming}
        title="Turn off Verity Backup?"
        message="New backups stay on this server only. Copies already uploaded are kept until their retention ends."
        confirmLabel="Turn off"
        destructive
        onConfirm={turnOff}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}

/** The Verity Backup row beside this server's last full backup. */
export function RemoteCopyRow({ remote }: { remote: RemoteCopy }) {
  const { uploading, lastCopy, failure } = remote;
  if (uploading) {
    const sent = formatBytes(uploading.uploadedBytes);
    return (
      <Row
        title="Verity Backup"
        subtitle={
          uploading.totalBytes === null
            ? 'Checking what is new'
            : `${sent} of ${formatBytes(uploading.totalBytes)}`
        }
        trailing={<StatusDot intent="transient" label="Uploading" />}
      />
    );
  }
  return (
    <Row
      title="Verity Backup"
      {...(lastCopy?.usedBytes != null
        ? { subtitle: `${formatBytes(lastCopy.usedBytes)} used` }
        : {})}
      trailing={
        <StatusDot
          intent={failure ? 'needsSetup' : lastCopy ? 'ready' : 'unknown'}
          label={lastCopy ? formatBackupTime(lastCopy.at) : 'Not yet'}
        />
      }
    />
  );
}

/** Copying has a problem; local backups are unaffected, and the card says so. */
export function RemoteProblemCard({
  failure,
  client,
  reload,
}: {
  failure: NonNullable<RemoteCopy['failure']>;
  client: VerityClient;
  reload: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const text = remoteFailureText(failure);
  const retry = (): void => {
    setBusy(true);
    void client.backupRemote
      .retry()
      .then(reload)
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };
  return (
    <Card stacked attention>
      <CardHead
        title="Verity Backup is out of date"
        subtitle="Backups on this server still work"
        trailing={<StatusTag intent="needsSetup" label="Failed" />}
      />
      <HintBox title={text.title} message={text.message} />
      {text.action === 'new-key' ? (
        <Button
          label="Create new recovery key"
          size="compact"
          onPress={() => router.push('/settings/backup-remote' as Href)}
        />
      ) : (
        <Button label="Try now" size="compact" loading={busy} onPress={retry} />
      )}
    </Card>
  );
}
