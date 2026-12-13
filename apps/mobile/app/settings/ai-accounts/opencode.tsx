// The signed-in person's own OpenCode provider: its address and API key. The
// server saves them only after the provider answered with its model list, and
// the key never comes back to the app.
import type { ProviderConnection, VerityClient } from '@verity/mobile';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';

import { SettingsMessage, SettingsScaffold } from '../../../components/settings/SettingsChrome';
import { Button } from '../../../components/ui';
import {
  OpenCodeConnectionSection,
  OpenCodeModelsPending,
  type OpenCodeConnectionValues,
} from '../../../components/settings/OpenCodeProviderSections';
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

/**
 * Adding goes to the form. An existing account is edited on its own screen; an
 * older server sends no model catalog, and its accounts keep this form.
 */
function NamedOpenCodeAccount({ client, account }: { client: VerityClient; account: string }) {
  const [connection, setConnection] = useState<ProviderConnection>();
  const [named, setNamed] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (account === 'add') return;
    let active = true;
    void client.listProviderConnections().then(
      ({ connections, openCodeNamedAccounts }) => {
        if (!active) return;
        setNamed(openCodeNamedAccounts === true);
        const found = connections.find(
          (item) => item.id === account && item.provider === 'opencode' && !item.managed,
        );
        if (found === undefined) setError('This OpenCode account is no longer available.');
        else setConnection(found);
      },
      (caught: unknown) => {
        if (active)
          setError(caught instanceof Error ? caught.message : 'Could not load the account');
      },
    );
    return () => {
      active = false;
    };
  }, [account, client]);

  if (account === 'add') return <OpenCodeAccountView client={client} account="add" />;
  // Edited in place only where the account screen offers it.
  if (named && connection?.catalogModels !== undefined)
    return (
      <Redirect href={{ pathname: '/settings/ai-accounts/account', params: { id: account } }} />
    );
  if (connection === undefined)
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

const INTRO =
  'Connect any provider that offers an OpenAI-compatible API, such as OpenRouter or DeepInfra. Only your own sessions use this account.';

/**
 * Connecting a provider: the server saves it only after the provider answered
 * with its model list. A named account then opens on its own screen, where its
 * models are chosen.
 */
export function OpenCodeAccountView({
  client,
  account,
  connection,
  onDone,
}: {
  client: VerityClient;
  account?: string | undefined;
  connection?: ProviderConnection | undefined;
  onDone?: () => void;
}) {
  const [values, setValues] = useState<OpenCodeConnectionValues>({
    label: connection?.label ?? '',
    baseUrl: connection?.baseUrl ?? '',
    apiKey: '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const baseUrl = values.baseUrl.trim();
  const apiKey = values.apiKey.trim();
  const keepsAddress = connection !== undefined && baseUrl === connection.baseUrl;
  const ready = baseUrl !== '' && (keepsAddress || apiKey !== '');

  const save = () => {
    if (!ready) return;
    setSaving(true);
    setError(undefined);
    client
      .setOpenCodeConnection({
        baseUrl,
        ...(apiKey === '' ? {} : { apiKey }),
        ...(account === undefined ? {} : { account, label: values.label.trim() || null }),
      })
      .then((saved) => {
        if (onDone) onDone();
        else if (saved.id !== undefined)
          router.replace({ pathname: '/settings/ai-accounts/account', params: { id: saved.id } });
        else router.back();
      })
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
      <OpenCodeConnectionSection
        intro={INTRO}
        values={values}
        onChange={setValues}
        keepsKey={keepsAddress}
        withName={account !== undefined}
      />
      <OpenCodeModelsPending />
    </SettingsScaffold>
  );
}
