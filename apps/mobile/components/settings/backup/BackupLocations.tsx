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
  local,
  remote,
  onRemoteChange,
}: {
  /** Only with a second location switched on; otherwise this one has to stay. */
  local?: { value: boolean; onChange: (value: boolean) => void } | undefined;
  remote: { value: boolean; disabled?: boolean } | undefined;
  onRemoteChange?: (value: boolean) => void;
}) {
  return (
    <SettingsGroup title="Locations">
      <Group>
        <ToggleRow
          leading={{ icon: 'hard-drive' }}
          title="This server"
          subtitle={
            local === undefined
              ? 'Always on · backup folder on its disk'
              : local.value
                ? 'Backup folder on the server’s disk'
                : 'Keeps newest and pre-update backups'
          }
          value={local?.value ?? true}
          disabled={local === undefined}
          onValueChange={(value) => local?.onChange(value)}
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
  const [confirming, setConfirming] = useState<'local' | 'remote' | null>(null);
  // The sheet fades out after it closes; its wording stays until it is gone.
  const [asking, setAsking] = useState<'local' | 'remote'>('remote');
  const [failed, setFailed] = useState(false);
  const ask = (location: 'local' | 'remote'): void => {
    setAsking(location);
    setConfirming(location);
  };
  const save = async (change: () => Promise<void>): Promise<void> => {
    setFailed(false);
    try {
      await change();
      await reload();
    } catch {
      setFailed(true);
    } finally {
      setConfirming(null);
    }
  };
  return (
    <>
      <LocationSwitches
        local={
          remote?.enabled
            ? {
                value: remote.localHistory,
                onChange: (value) => {
                  if (value) void save(() => client.backupRemote.setLocalHistory(true));
                  else ask('local');
                },
              }
            : undefined
        }
        remote={remote && { value: remote.enabled }}
        onRemoteChange={(value) => {
          if (value) router.push('/settings/backup-remote' as Href);
          else ask('remote');
        }}
      />
      {failed ? (
        <HintBox
          title="Nothing was changed"
          message="Could not save the change. Check your connection and try again."
        />
      ) : null}
      <ConfirmSheet
        visible={confirming !== null}
        title={asking === 'local' ? 'Turn off This server?' : 'Turn off Verity Backup?'}
        message={
          asking === 'local'
            ? 'Older restore points on this server are deleted for good, also those that were never uploaded. The newest backup and those from before the last two server updates stay.'
            : 'New backups stay on this server only, which keeps its history again. Copies already uploaded are kept until their retention ends.'
        }
        confirmLabel="Turn off"
        destructive
        onConfirm={() =>
          save(() =>
            asking === 'local'
              ? client.backupRemote.setLocalHistory(false)
              : client.backupRemote.setEnabled(false),
          )
        }
        onCancel={() => setConfirming(null)}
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
