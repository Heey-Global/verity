// MCP connections: remote HTTP MCP servers configured once here, then enabled
// explicitly per project. Credentials stay on the Verity server — the app sends
// them, and never reads them back.
import { type HttpMcpConnection, type VerityClient } from '@verity/mobile';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';

import {
  SettingsGroup,
  SettingsListPanel,
  SettingsMessage,
  SettingsNavRow,
  SettingsScaffold,
} from '../../../../components/settings/SettingsChrome';
import { settingsStyles as styles } from '../../../../components/settings/settingsStyles';
import { createVerityClient } from '../../../../lib/client';
import { runMcpOAuth } from '../../../../lib/mcpOAuth';
import {
  Button,
  Card,
  CardHead,
  ConfirmSheet,
  HintBox,
  StatusDot,
  StatusTag,
  Text,
} from '../../../../components/ui';
import { AdministratorOnly } from '../../../../components/settings/AdministratorOnly';

function McpConnectionsScreenContent() {
  const client = useMemo(() => createVerityClient(), []);
  if (!client) {
    return (
      <SettingsMessage
        title="Not connected"
        subtitle="Configure your Verity server address in setup to manage MCP connections."
        screenTitle="MCP connections"
      />
    );
  }
  return <McpConnectionsView client={client} />;
}

function McpConnectionsView({ client }: { client: VerityClient }) {
  const [connections, setConnections] = useState<HttpMcpConnection[] | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ title: string; message: string } | undefined>(undefined);
  const [removing, setRemoving] = useState<HttpMcpConnection | null>(null);
  // The sheet fades out after it closes; its wording stays until it is gone.
  const [asked, setAsked] = useState<HttpMcpConnection | null>(null);
  const ask = (connection: HttpMcpConnection) => {
    setAsked(connection);
    setRemoving(connection);
  };
  const supported = typeof (client as Partial<VerityClient>).listHttpMcpConnections === 'function';
  // Only the newest list response may land: a remove and a refocus can race.
  const revision = useRef(0);
  const mutationInFlight = useRef(false);

  const load = useCallback(async (): Promise<boolean> => {
    if (!supported) {
      // An older server that predates MCP connections. Nothing to show, and
      // nothing wrong either — an error banner here would be a lie.
      setConnections([]);
      return false;
    }
    const generation = ++revision.current;
    return client
      .listHttpMcpConnections()
      .then((loaded) => {
        if (revision.current === generation) {
          setConnections(loaded);
          setError(undefined);
        }
        return true;
      })
      .catch(() => {
        if (revision.current === generation) {
          setConnections((current) => current ?? []);
          setError({
            title: 'Connections unavailable',
            message: 'Could not load MCP connections.',
          });
        }
        return false;
      });
  }, [client, supported]);

  // Reload on focus, not just on mount: the operator gets here again by popping
  // the Add screen, and a connection they just created has to be on the list.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const connectOAuth = useCallback(
    (connection: HttpMcpConnection) => {
      if (mutationInFlight.current) return;
      mutationInFlight.current = true;
      setBusy(true);
      setError(undefined);
      void runMcpOAuth(connection, client)
        .then(async (result) => {
          if (result.kind === 'cancelled') return;
          await client.completeHttpMcpOAuth(connection.id, result);
          await load();
        })
        .catch((caught: unknown) =>
          setError({
            title: 'Authorization failed',
            message:
              caught instanceof Error ? caught.message : 'Could not authorize the MCP connection.',
          }),
        )
        .finally(() => {
          mutationInFlight.current = false;
          setBusy(false);
        });
    },
    [client, load],
  );

  const confirmRemove = useCallback(
    async (connection: HttpMcpConnection) => {
      if (mutationInFlight.current) return;
      mutationInFlight.current = true;
      revision.current += 1;
      setBusy(true);
      setError(undefined);
      await client
        .deleteHttpMcpConnection(connection.id)
        .then(() => load())
        .catch(() =>
          setError({ title: 'Not removed', message: 'Could not remove the MCP connection.' }),
        )
        .finally(() => {
          mutationInFlight.current = false;
          setBusy(false);
        });
    },
    [client, load],
  );

  return (
    <SettingsScaffold title="MCP connections" detail onRetry={() => void load()}>
      <SettingsGroup
        title="Connectors"
        description="Configure remote HTTP MCP servers once, then enable them explicitly per project. Credentials stay on the Verity server."
      >
        {connections === undefined ? (
          <StatusDot intent="transient" label="Loading connections" />
        ) : null}
        {connections?.length === 0 ? <Text variant="subtitle">No MCP connections yet.</Text> : null}
        {connections?.map((connection) => (
          <Card key={connection.id} stacked>
            <CardHead
              title={connection.name}
              subtitle={connection.url}
              {...(connection.authType === 'oauth'
                ? {
                    trailing: (
                      <StatusTag
                        intent={connection.oauthConnected ? 'ready' : 'needsSetup'}
                        label={connection.oauthConnected ? 'Authorized' : 'Not authorized'}
                      />
                    ),
                  }
                : {})}
            />
            <View style={styles.updateLinks}>
              {connection.authType === 'oauth' ? (
                <Button
                  label={connection.oauthConnected ? 'Reconnect OAuth' : 'Connect OAuth'}
                  accessibilityLabel={`${connection.oauthConnected ? 'Reconnect' : 'Connect'} OAuth for ${connection.name}`}
                  variant="secondary"
                  size="compact"
                  disabled={busy}
                  onPress={() => connectOAuth(connection)}
                />
              ) : null}
              <Button
                label="Remove"
                accessibilityLabel={`Remove ${connection.name} MCP connection`}
                variant="destructive"
                size="compact"
                disabled={busy}
                onPress={() => ask(connection)}
              />
            </View>
          </Card>
        ))}
        {error !== undefined ? <HintBox title={error.title} message={error.message} /> : null}
        {supported ? (
          <SettingsListPanel>
            <SettingsNavRow
              icon="plus"
              title="Add connection"
              onPress={() => router.push('/settings/services/mcp/new')}
            />
          </SettingsListPanel>
        ) : null}
      </SettingsGroup>
      <ConfirmSheet
        visible={removing !== null}
        title="Remove MCP connection?"
        message={`This also removes ${asked?.name ?? 'it'} from every project.`}
        confirmLabel="Remove connection"
        destructive
        onConfirm={async () => {
          if (removing !== null) await confirmRemove(removing);
          setRemoving(null);
        }}
        onCancel={() => setRemoving(null)}
      />
    </SettingsScaffold>
  );
}

export default function McpConnectionsScreen() {
  return (
    <AdministratorOnly service="MCP" screenTitle="MCP connections">
      <McpConnectionsScreenContent />
    </AdministratorOnly>
  );
}
