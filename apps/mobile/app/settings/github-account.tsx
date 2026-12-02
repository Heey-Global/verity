// The signed-in person's own GitHub account (ADR 0023 §3), laid out like the
// GitHub connection in Verity settings: one disclosure, one action.
import type { VerityClient } from '@verity/mobile';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import {
  SettingsDisclosure,
  SettingsGroup,
  SettingsMessage,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { useMyGitHub } from '../../components/settings/MyGitHub';
import { settingsStyles as styles } from '../../components/settings/settingsStyles';
import { Button, Text } from '../../components/ui';
import { createVerityClient } from '../../lib/client';
import { connectMyGitHub } from '../../lib/myGitHub';

export default function GitHubAccountScreen() {
  const client = useMemo(() => createVerityClient(), []);
  if (!client)
    return (
      <SettingsMessage
        title="Not connected"
        subtitle="Configure your Verity server address in setup first."
        screenTitle="GitHub account"
      />
    );
  return <GitHubAccountView client={client} />;
}

function GitHubAccountView({ client }: { client: VerityClient }) {
  const { status, error, setStatus, setError, reload } = useMyGitHub(client);
  const [busy, setBusy] = useState(false);
  const login = status?.connected === true ? (status.login ?? undefined) : undefined;
  const run = async (action: () => Promise<void>, failure: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : failure);
    } finally {
      setBusy(false);
    }
  };
  const connect = () =>
    run(async () => {
      const connected = await connectMyGitHub(client);
      if (connected !== undefined)
        setStatus({ configured: true, connected: true, login: connected });
    }, 'Could not connect GitHub');
  const disconnect = () =>
    run(async () => {
      await client.people.disconnectMyGitHub();
      setStatus({ configured: status?.configured ?? true, connected: false, login: null });
    }, 'Could not disconnect GitHub');
  return (
    <SettingsScaffold
      title="GitHub account"
      detail
      state={{ error, saving: busy }}
      onRetry={() => reload()}
    >
      <SettingsGroup title="Your account">
        <SettingsDisclosure
          title="GitHub account"
          icon="github"
          summary={
            status === undefined
              ? 'Loading…'
              : status.connected
                ? `Connected as @${status.login ?? ''}`
                : 'Not connected'
          }
          defaultExpanded
        >
          <Text style={styles.reproSubtitle}>
            Pushes and pull requests from your sessions use your own GitHub account, never another
            member&apos;s.
          </Text>
          {status?.configured === false ? (
            <Text style={styles.reproSubtitle}>
              An administrator has to finish GitHub setup for this server before you can connect.
            </Text>
          ) : login === undefined ? (
            <Text style={styles.reproSubtitle}>
              Connect GitHub to push your changes and open pull requests.
            </Text>
          ) : null}
          {status !== undefined && status.configured ? (
            <View style={styles.actionRow}>
              <Button
                label={login !== undefined ? 'Disconnect GitHub' : 'Connect GitHub'}
                variant={login !== undefined ? 'destructive' : 'secondary'}
                size="compact"
                loading={busy}
                onPress={() => void (login !== undefined ? disconnect() : connect())}
              />
            </View>
          ) : null}
        </SettingsDisclosure>
      </SettingsGroup>
    </SettingsScaffold>
  );
}
