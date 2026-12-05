// Settings › Connectors › Managed AI accounts › Shared OpenCode › Token usage:
// what each member used through the shared OpenCode access, by model (ADR 0023
// §3b). Verity knows no provider prices, so this reads tokens, not amounts.
import { modelDisplayName, type SharedOpenCodeUsage, type VerityClient } from '@verity/mobile';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { View } from 'react-native';

import { AdministratorOnly } from '../../../../components/settings/AdministratorOnly';
import { SettingsMessage, SettingsScaffold } from '../../../../components/settings/SettingsChrome';
import { FilterChips, Group, Row, SectionHeader, Text } from '../../../../components/ui';
import { createVerityClient } from '../../../../lib/client';
import { personName } from '../../../../lib/managedAccounts';

const TITLE = 'Token usage';
const PERIODS = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
] as const;

export default function SharedOpenCodeUsageScreen() {
  return (
    <AdministratorOnly service="Shared OpenCode" screenTitle={TITLE}>
      <SharedOpenCodeUsageContent />
    </AdministratorOnly>
  );
}

function SharedOpenCodeUsageContent() {
  const client = useMemo(() => createVerityClient(), []);
  return client ? (
    <SharedOpenCodeUsageView client={client} />
  ) : (
    <SettingsMessage
      title="Not connected"
      subtitle="Connect to your Verity server first."
      screenTitle={TITLE}
    />
  );
}

const count = (tokens: number) => tokens.toLocaleString('en-US');

export function SharedOpenCodeUsageView({ client }: { client: VerityClient }) {
  const [period, setPeriod] = useState<'7' | '30'>('7');
  const [usage, setUsage] = useState<SharedOpenCodeUsage | null>(null);
  const [error, setError] = useState<string | undefined>();

  const load = useCallback(() => {
    setError(undefined);
    client.providerAccounts
      .sharedOpenCodeUsage(period === '7' ? 7 : 30)
      .then(setUsage)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'Could not load the usage'),
      );
  }, [client, period]);
  useFocusEffect(load);

  return (
    <SettingsScaffold title={TITLE} detail state={{ error, saving: false }} onRetry={load}>
      <FilterChips
        options={PERIODS}
        value={period}
        onChange={setPeriod}
        accessibilityLabel="Period"
        fill
      />
      {usage === null ? null : (
        <>
          <Group>
            <Row
              title="Total tokens"
              trailing={<Text variant="body">{count(usage.tokens)}</Text>}
            />
          </Group>
          {usage.people.length === 0 ? (
            <Text variant="bodySmall" tone="muted">
              Nobody used the shared access in this period.
            </Text>
          ) : null}
          {usage.people.map((person) => (
            <View key={person.id}>
              <SectionHeader
                title={`${personName(person.name)} · ${count(person.tokens)} tokens`}
              />
              <Group>
                {person.models.map((model) => (
                  <Row
                    key={model.model}
                    title={modelDisplayName(model.model)}
                    trailing={<Text variant="body">{count(model.tokens)}</Text>}
                  />
                ))}
              </Group>
            </View>
          ))}
        </>
      )}
    </SettingsScaffold>
  );
}
