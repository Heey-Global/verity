// Switching on Verity Backup: what the service can and cannot see. Someone whose
// recovery key is from before sealed transfers creates a new one first; nobody
// else gets to see that step (docs/adr/0041-sealed-recovery-key-transfer.md).
import { VerityApiError, type VerityClient } from '@verity/mobile';
import { router, type Href } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useBackupStatus } from '../../components/settings/backup/useBackupStatus';
import {
  SettingsGroup,
  SettingsMessage,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { Button, Card, CardHead, Group, Row, StepIntro } from '../../components/ui';
import { createVerityClient } from '../../lib/client';

export default function BackupRemoteScreen() {
  const client = useMemo(() => createVerityClient(), []);
  if (!client)
    return (
      <SettingsMessage
        title="Not connected"
        subtitle="Configure your Verity server address in setup to manage backups."
        screenTitle="Verity Backup"
      />
    );
  return <BackupRemoteView client={client} />;
}

function BackupRemoteView({ client }: { client: VerityClient }) {
  const { theme } = useUnistyles();
  const { state, reload } = useBackupStatus(client);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const remote = state.kind === 'ready' && state.status.available ? state.status.remote : undefined;

  const turnOn = (): void => {
    setBusy(true);
    setError(undefined);
    void client.backupRemote
      .setEnabled(true)
      .then(() => router.back())
      .catch((failure: unknown) => {
        // The key or the subscription changed meanwhile: show what applies now.
        if (failure instanceof VerityApiError && failure.status === 409) void reload();
        setError('Could not turn on Verity Backup. Try again.');
      })
      .finally(() => setBusy(false));
  };
  const banner = {
    error: error ?? (state.kind === 'error' ? state.message : undefined),
    saving: false,
  };
  const retry = (): void => {
    setError(undefined);
    void reload();
  };

  if (state.kind !== 'ready')
    return (
      <SettingsScaffold title="Verity Backup" detail state={banner} onRetry={retry}>
        {state.kind === 'loading' ? <ActivityIndicator color={theme.colors.text} /> : null}
      </SettingsScaffold>
    );
  if (!remote)
    return (
      <SettingsScaffold title="Verity Backup" detail state={banner} onRetry={retry}>
        <Card stacked>
          <CardHead
            title="Not included in your subscription"
            subtitle="Verity Backup is part of Verity Premium."
          />
          <Button label="Verity Premium" onPress={() => router.push('/settings/premium' as Href)} />
        </Card>
      </SettingsScaffold>
    );
  if (remote.blocked === 'server-update-required')
    return (
      <SettingsScaffold title="Verity Backup" detail state={banner} onRetry={retry}>
        <Card stacked>
          <CardHead
            title="Server preparation needed"
            subtitle="This server cannot create a quantum-safe recovery key yet. Update it, then try again."
          />
          <Button label="Server updates" onPress={() => router.push('/settings/server-update')} />
        </Card>
      </SettingsScaffold>
    );
  if (remote.blocked !== null)
    return (
      <SettingsScaffold
        title="Verity Backup"
        detail
        state={banner}
        onRetry={retry}
        footer={
          <Button
            label="Create new recovery key"
            icon="key"
            fullWidth
            onPress={() => router.push('/settings/backup-new-key' as Href)}
          />
        }
      >
        <StepIntro
          headline="First, a new"
          accent="recovery key."
          lead="Your current key was sent without quantum-safe encryption. Verity Backup needs a new one."
        />
        <SettingsGroup title="What changes">
          <Group>
            <Row
              leading={{ icon: 'hard-drive' }}
              title="One full backup"
              subtitle="Takes longer and needs more space once"
            />
            <Row
              leading={{ icon: 'key', signature: true }}
              title="Keep your old key"
              subtitle="Older backups on this server still need it"
            />
            <Row
              leading={{ icon: 'cloud' }}
              title="Only new backups are uploaded"
              subtitle="Older ones stay on this server"
            />
          </Group>
        </SettingsGroup>
      </SettingsScaffold>
    );
  return (
    <SettingsScaffold
      title="Verity Backup"
      detail
      state={banner}
      onRetry={retry}
      footer={
        // Already on after a new key made for a failed copy: uploads go on by themselves.
        remote.enabled ? (
          <Button label="Done" fullWidth onPress={() => router.back()} />
        ) : (
          <Button label="Turn on Verity Backup" loading={busy} fullWidth onPress={turnOn} />
        )
      }
    >
      <StepIntro
        headline="A second copy,"
        accent="only you can open."
        lead="Survives a broken disk or a lost server. Encrypted here before upload, also against future quantum computers."
      />
      <SettingsGroup title="Uplink cannot see">
        <Group>
          <Row
            leading={{ icon: 'lock', signature: true }}
            title="Your data and names"
            subtitle="Projects, files, sessions, secrets"
          />
          <Row
            leading={{ icon: 'key', signature: true }}
            title="Your recovery key"
            subtitle="If you lose it, nobody can open the backup"
          />
        </Group>
      </SettingsGroup>
      <SettingsGroup title="Uplink can see">
        <Group>
          <Row
            leading={{ icon: 'eye' }}
            title="Size, number and time of uploads"
            subtitle="Also your subscription and server address"
          />
        </Group>
      </SettingsGroup>
    </SettingsScaffold>
  );
}
