// Settings › Connectors › Managed AI accounts: the Claude and Codex accounts the
// administrator signed in to hand to team members, one person each (ADR 0023
// §3a), and the OpenCode access shared with several (§3b). No credential
// reaches this screen.
import type {
  AgentLoginProvider,
  ManagedProviderAccounts,
  ProviderConnection,
  SharedOpenCode,
  VerityClient,
} from '@verity/mobile';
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

const models = (count: number) => (count === 1 ? '1 model' : `${String(count)} models`);

function ProviderMark({ provider }: { provider: AgentLoginProvider | 'opencode' }) {
  const { theme } = useUnistyles();
  return <AgentProviderIcon provider={provider} color={theme.colors.action} size={18} />;
}

export function ManagedAiAccountsView({ client }: { client: VerityClient }) {
  const [list, setList] = useState<ManagedProviderAccounts | null>(null);
  const [shared, setShared] = useState<SharedOpenCode | null>(null);
  const [instanceOpenCode, setInstanceOpenCode] = useState<ProviderConnection | undefined>();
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
    client.providerAccounts
      .getSharedOpenCode()
      .then(setShared)
      // An older server has no shared access; the managed accounts still show.
      .catch(() => setShared(null));
    // The older instance-wide OpenCode provider, listed only while it is set up.
    Promise.resolve()
      .then(() => client.listProviderConnections())
      .then((accounts) =>
        setInstanceOpenCode(
          // Only the instance owner is listed the instance logins, without an id.
          accounts.usesInstanceLogins
            ? accounts.connections.find(
                (connection) => connection.id === undefined && connection.provider === 'opencode',
              )
            : undefined,
        ),
      )
      .catch(() => setInstanceOpenCode(undefined));
  }, [client]);
  useFocusEffect(load);

  const signIn = (provider: AgentLoginProvider) => {
    setChoosing(false);
    router.push({
      pathname: '/settings/ai-accounts/connect',
      params: { provider, account: 'add', managed: '1' },
    });
  };
  const openShared = () => {
    setChoosing(false);
    router.push('/settings/services/managed-ai-accounts/shared-opencode');
  };
  const sharedAccess = shared?.access ?? null;
  const sharedMembers =
    sharedAccess === null
      ? 0
      : sharedAccess.allMembers
        ? (shared?.people.length ?? 0)
        : (shared?.people.filter((person) => sharedAccess.grantees.includes(person.id)).length ??
          0);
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
        Accounts you sign in and hand to team members. Members can still add their own.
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
      {sharedAccess !== null ? (
        <>
          <SectionHeader title="Shared" />
          <Group>
            <Row
              leading={{ element: <ProviderMark provider="opencode" /> }}
              title={sharedAccess.label === null ? 'OpenCode' : `OpenCode · ${sharedAccess.label}`}
              subtitle={`${sharedMembers === 1 ? '1 member' : `${sharedMembers} members`} · ${models(sharedAccess.models.length)}`}
              navigates
              onPress={openShared}
            />
          </Group>
        </>
      ) : null}
      {instanceOpenCode === undefined ? null : (
        <>
          <SectionHeader title="Instance" />
          <Group>
            <Row
              leading={{ element: <ProviderMark provider="opencode" /> }}
              title="OpenCode · Instance"
              subtitle={`Older setup for the whole server · ${models(instanceOpenCode.models.length)}`}
              navigates
              onPress={() => router.push('/settings/ai-accounts/opencode')}
            />
          </Group>
        </>
      )}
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
          {shared !== null && sharedAccess === null ? (
            <Row
              leading={{ element: <ProviderMark provider="opencode" /> }}
              title="OpenCode"
              subtitle="A provider key shared with the members you choose"
              navigates
              onPress={openShared}
            />
          ) : null}
        </Group>
      </Sheet>
    </SettingsScaffold>
  );
}
