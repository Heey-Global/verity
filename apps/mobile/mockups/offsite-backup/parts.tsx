import { LocationSwitches } from '../../components/settings/backup/BackupLocations';
import { SettingsGroup, SettingsScaffold } from '../../components/settings/SettingsChrome';
import {
  Button,
  Card,
  CardHead,
  Group,
  HintBox,
  Row,
  StatusDot,
  StatusTag,
  Text,
} from '../../components/ui';

export const ignore = () => undefined;

/** `no-premium` hides the remote location; the others show it. */
export type RemoteState = 'no-premium' | 'off' | 'uploading' | 'current' | 'problem';

/** The app's own switches; Verity Backup appears only with Premium. */
export function Locations({ premium, remote }: { premium: boolean; remote: boolean }) {
  return (
    <LocationSwitches
      local={premium && remote ? { value: true, onChange: ignore } : undefined}
      remote={premium ? { value: remote } : undefined}
      onRemoteChange={ignore}
    />
  );
}

function RemoteStatus({ state }: { state: RemoteState }) {
  if (state === 'uploading')
    return (
      <Row
        title="Verity Backup"
        subtitle="1.2 GB of 3.4 GB"
        trailing={<StatusDot intent="transient" label="Uploading" />}
      />
    );
  if (state === 'current')
    return (
      <Row
        title="Verity Backup"
        subtitle="18.6 GB used"
        trailing={<StatusDot intent="ready" label="Today 08:12" />}
      />
    );
  if (state === 'problem')
    return (
      <Row
        title="Verity Backup"
        subtitle="18.6 GB used"
        trailing={<StatusDot intent="needsSetup" label="23 Dec, 14:00" />}
      />
    );
  return null;
}

/** Today's backup status page with a switch per location. */
export function BackupStatusPage({ remote }: { remote: RemoteState }) {
  return (
    <SettingsScaffold title="Backup" detail>
      {remote === 'problem' ? (
        <Card stacked attention>
          <CardHead
            title="Verity Backup is out of date"
            subtitle="Backups on this server still work"
            trailing={<StatusTag intent="needsSetup" label="Failed" />}
          />
          <HintBox
            title="Uplink not reachable"
            message="No connection since 23 Dec. The server keeps trying and then uploads the newest backup."
          />
          <Button label="Try now" size="compact" onPress={ignore} />
        </Card>
      ) : null}
      <Locations
        premium={remote !== 'no-premium'}
        remote={remote !== 'no-premium' && remote !== 'off'}
      />
      <SettingsGroup title="Last full backup">
        <Group>
          <Row title="This server" trailing={<StatusDot intent="ready" label="Today 08:00" />} />
          {remote === 'no-premium' || remote === 'off' ? null : <RemoteStatus state={remote} />}
        </Group>
      </SettingsGroup>
      <SettingsGroup title="Status">
        <Group>
          <Row
            title="Next backup"
            trailing={
              <Text variant="body" tone="muted">
                About today 14:00
              </Text>
            }
          />
          <Row title="Restore test" trailing={<StatusDot intent="ready" label="20 Dec, 10:15" />} />
        </Group>
      </SettingsGroup>
      <SettingsGroup title="Actions">
        <Group>
          <Row
            leading={{ icon: 'check-square' }}
            title="Test restore"
            subtitle="Checks that your backup and key work"
            navigates
            onPress={ignore}
          />
          <Row
            leading={{ icon: 'sliders' }}
            title="Options"
            subtitle="Schedule, pause, recovery key"
            navigates
            onPress={ignore}
          />
        </Group>
      </SettingsGroup>
    </SettingsScaffold>
  );
}
