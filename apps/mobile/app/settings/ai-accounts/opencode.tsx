// The signed-in person's own OpenCode provider: its address and API key. The
// server saves them only after the provider answered with its model list, and
// the key never comes back to the app.
import type { ProviderConnection, VerityClient } from '@verity/mobile';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';

import { SettingsMessage, SettingsScaffold } from '../../../components/settings/SettingsChrome';
import { Button, Card, TextField } from '../../../components/ui';
import { AdministratorOpenCodeSettingsView } from '../../../components/settings/AdministratorOpenCodeSettings';
import { PersonalAiProviderBoundary } from '../../../components/settings/PersonalAiProviderBoundary';
import { createVerityClient } from '../../../lib/client';

export default function OpenCodeAccountScreen() {
  const client = useMemo(() => createVerityClient(), []);
  const { account } = useLocalSearchParams<{ account?: string }>();
  if (!client) {
    return (
      <SettingsMessage
        title="Not connected"
        subtitle="Configure your Verity server address in setup first."
        screenTitle="OpenCode"
      />
    );
  }
  if (account !== undefined)
    return <NamedOpenCodeAccount key={account} client={client} account={account} />;
  return (
    <PersonalAiProviderBoundary
      client={client}
      provider="opencode"
      personal={<OpenCodeAccountView client={client} />}
    >
      <AdministratorOpenCodeSettingsView client={client} />
    </PersonalAiProviderBoundary>
  );
}

function NamedOpenCodeAccount({ client, account }: { client: VerityClient; account: string }) {
  const [connection, setConnection] = useState<ProviderConnection>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (account === 'add') return;
    let active = true;
    void client.listProviderConnections().then(
      ({ connections }) => {
        if (!active) return;
        const found = connections.find(
          (item) => item.id === account && item.provider === 'opencode' && !item.managed,
        );
        if (found === undefined) setError('This OpenCode account is no longer available.');
        else setConnection(found);
      },
      (error: unknown) => {
        if (active) setError(error instanceof Error ? error.message : 'Could not load the account');
      },
    );
    return () => {
      active = false;
    };
  }, [account, client]);

  if (account !== 'add' && connection === undefined)
    return error === undefined ? (
      <SettingsMessage title="Loading account…" screenTitle="OpenCode" />
    ) : (
      <SettingsMessage
        title="OpenCode account unavailable"
        subtitle={error}
        screenTitle="OpenCode"
      />
    );
  return <OpenCodeAccountView client={client} account={account} connection={connection} />;
}

export function OpenCodeAccountView({
  client,
  account,
  connection,
  onDone = () => router.back(),
}: {
  client: VerityClient;
  account?: string | undefined;
  connection?: ProviderConnection | undefined;
  onDone?: () => void;
}) {
  const [label, setLabel] = useState(connection?.label ?? '');
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const keepsAddress = connection !== undefined && baseUrl.trim() === connection.baseUrl;
  const ready = baseUrl.trim() !== '' && (keepsAddress || apiKey.trim() !== '');

  const save = () => {
    if (!ready) return;
    setSaving(true);
    setError(undefined);
    client
      .setOpenCodeConnection({
        baseUrl: baseUrl.trim(),
        ...(apiKey.trim() === '' ? {} : { apiKey: apiKey.trim() }),
        ...(account === undefined ? {} : { account, label: label.trim() || null }),
      })
      .then(() => onDone())
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'Could not connect OpenCode'),
      )
      .finally(() => setSaving(false));
  };

  return (
    <SettingsScaffold
      title="OpenCode"
      detail
      state={{ error, saving }}
      footer={
        <Button
          label={connection === undefined ? 'Connect' : 'Save changes'}
          onPress={save}
          disabled={!ready}
          loading={saving}
          fullWidth
        />
      }
    >
      <Card stacked>
        {account === undefined ? null : (
          <TextField label="Name" value={label} onChangeText={setLabel} />
        )}
        <TextField
          label="Provider address"
          value={baseUrl}
          onChangeText={setBaseUrl}
          placeholder="https://api.example.com/v1"
          keyboardType="url"
          literal
        />
        <TextField
          label="API key"
          value={apiKey}
          onChangeText={setApiKey}
          {...(keepsAddress ? { placeholder: 'Leave blank to keep the current key' } : {})}
          secret
          literal
        />
      </Card>
    </SettingsScaffold>
  );
}
