// The signed-in person's own OpenCode provider: its address and API key. The
// server saves them only after the provider answered with its model list, and
// the key never comes back to the app.
import type { ProviderConnection, VerityClient } from '@verity/mobile';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';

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

/** Adding goes to the form; an existing account opens its own screen, where it is edited. */
function NamedOpenCodeAccount({ client, account }: { client: VerityClient; account: string }) {
  if (account === 'add') return <OpenCodeAccountView client={client} account="add" />;
  return <Redirect href={{ pathname: '/settings/ai-accounts/account', params: { id: account } }} />;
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
