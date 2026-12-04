// Settings › Connectors › Managed AI accounts: the Claude and Codex accounts the
// administrator signed in to hand to team members, one person each (ADR 0023
// §3a). No credential reaches this screen.
import type { AgentLoginProvider, ManagedProviderAccounts, VerityClient } from '@verity/mobile';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { AgentProviderIcon } from '../../../../components/AgentProviderIcon';
import { AdministratorOnly } from '../../../../components/settings/AdministratorOnly';
import { accountSignInTag } from '../../../../components/settings/AccountSignInTag';
import { SettingsMessage, SettingsScaffold } from '../../../../components/settings/SettingsChrome';
import { Button, Group, Row, SectionHeader, Sheet, Text } from '../../../../components/ui';
import { createVerityClient } from '../../../../lib/client';
import { managedAccountTitle, personName, signedInLabel } from '../../../../lib/managedAccounts';

export default function ManagedAiAccountsScreen() {
  return (
    <AdministratorOnly service="Managed AI accounts" screenTitle="Managed AI accounts">
      <ManagedAiAccountsContent />
    </AdministratorOnly>
  );
}

function ManagedAiAccountsContent() {
  const client = useMemo(() => createVerityClient(), []);
  return client ? (
    <ManagedAiAccountsView client={client} />
  ) : (
    <SettingsMessage
      title="Not connected"
      subtitle="Connect to your Verity server first."
      screenTitle="Managed AI accounts"
    />
  );
}

function ProviderMark({ provider }: { provider: AgentLoginProvider }) {
  const { theme } = useUnistyles();
  return <AgentProviderIcon provider={provider} color={theme.colors.action} size={18} />;
}

export function ManagedAiAccountsView({ client }: { client: VerityClient }) {
  const [list, setList] = useState<ManagedProviderAccounts | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [choosing, setChoosing] = useState(false);

  const load = useCallback(() => {
    setError(undefined);
    client.providerAccounts
      .listManaged()
      .then(setList)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'Could not load the accounts'),
      );
  }, [client]);
  useFocusEffect(load);

  const signIn = (provider: AgentLoginProvider) => {
    setChoosing(false);
    router.push({
      pathname: '/settings/ai-accounts/connect',
      params: { provider, account: 'add', managed: '1' },
    });
  };
  const open = (id: string) =>
    router.push({ pathname: '/settings/services/managed-ai-accounts/[id]', params: { id } });

  const assigned = list?.accounts.filter((account) => account.assignee !== null) ?? [];
  const free = list?.accounts.filter((account) => account.assignee === null) ?? [];
  return (
    <SettingsScaffold
      title="Managed AI accounts"
      detail
      state={{ error, saving: false }}
      onRetry={load}
      footer={<Button label="Add account" onPress={() => setChoosing(true)} fullWidth />}
    >
      <Text variant="bodySmall" tone="muted">
        Accounts you sign in and hand to team members. Each belongs to one person at a time; members
        can still add their own.
      </Text>
      {assigned.length > 0 ? (
        <>
          <SectionHeader title="Assigned" />
          <Group>
            {assigned.map((account) => (
              <Row
                key={account.id}
                leading={{ element: <ProviderMark provider={account.provider} /> }}
                title={managedAccountTitle(account)}
                subtitle={personName(account.assignee?.name ?? null)}
                trailing={accountSignInTag(account.signIn)}
                navigates
                onPress={() => open(account.id)}
              />
            ))}
          </Group>
        </>
      ) : null}
      {free.length > 0 ? (
        <>
          <SectionHeader title="Not assigned" />
          <Group>
            {free.map((account) => (
              <Row
                key={account.id}
                leading={{ element: <ProviderMark provider={account.provider} /> }}
                title={managedAccountTitle(account)}
                subtitle={
                  account.signIn === 'expired'
                    ? 'Sign-in expired'
                    : signedInLabel(account.updatedAt)
                }
                trailing={
                  <Button
                    label="Assign"
                    size="small"
                    variant="secondary"
                    onPress={() => open(account.id)}
                  />
                }
                onPress={() => open(account.id)}
              />
            ))}
          </Group>
        </>
      ) : null}
      <Sheet visible={choosing} title="Add account" onClose={() => setChoosing(false)}>
        <Group>
          <Row
            leading={{ element: <ProviderMark provider="claude" /> }}
            title="Claude"
            subtitle="Sign in with the Claude account to hand out"
            navigates
            onPress={() => signIn('claude')}
          />
          <Row
            leading={{ element: <ProviderMark provider="codex" /> }}
            title="Codex"
            subtitle="Sign in with the ChatGPT account to hand out"
            navigates
            onPress={() => signIn('codex')}
          />
        </Group>
      </Sheet>
    </SettingsScaffold>
  );
}
