import { openCodeConnectionLabels } from '../../../lib/openCodeConnectionLabels';
// AI Account: the signed-in person's Claude, Codex and OpenCode accounts —
// several per provider, their own and those an administrator handed them. Their
// turns run only on these (ADR 0023 §3, §3a); no credential ever reaches this
// screen, only which accounts are connected and which one is the default.
import {
  accountDisplayName,
  type ProviderConnectionKind,
  type ProviderConnections,
  type VerityClient,
} from '@verity/mobile';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AgentProviderIcon } from '../../../components/AgentProviderIcon';
import { accountSignInTag } from '../../../components/settings/AccountSignInTag';
import { SettingsMessage, SettingsScaffold } from '../../../components/settings/SettingsChrome';
import { Button, Group, Row, SectionHeader, StatusTag, useConfirm } from '../../../components/ui';
import { createVerityClient } from '../../../lib/client';

const PROVIDERS: { provider: ProviderConnectionKind; title: string; connect: string }[] = [
  { provider: 'claude', title: 'Claude', connect: 'Sign in with your Claude account' },
  { provider: 'codex', title: 'Codex', connect: 'Sign in with your ChatGPT account' },
  {
    provider: 'opencode',
    title: 'OpenCode',
    connect: 'Connect with a provider address and API key',
  },
];

export default function AiAccountsScreen() {
  const client = useMemo(() => createVerityClient(), []);
  if (!client) {
    return (
      <SettingsMessage
        title="Not connected"
        subtitle="Configure your Verity server address in setup first."
        screenTitle="AI Account"
      />
    );
  }
  return <AiAccountsView client={client} />;
}

function ProviderMark({ provider }: { provider: ProviderConnectionKind }) {
  const { theme } = useUnistyles();
  return <AgentProviderIcon provider={provider} color={theme.colors.action} size={18} />;
}

type Connection = ProviderConnections['connections'][number];

/**
 * What a row says about an account: whose it is. An expired one also says what
 * to do — a managed one is signed in again by the administrator — and, as its
 * tag then reads "Expired", whether it is the default.
 */
function accountSubtitle(connection: Connection, several: boolean): string | undefined {
  if (connection.id === undefined)
    return connection.provider === 'opencode' ? (connection.baseUrl ?? undefined) : undefined;
  // The same two words for every provider: the shared OpenCode access is
  // managed for them like an assigned account (ADR 0023 §3b).
  const whose = connection.managed ? 'Managed' : 'Personal';
  if (connection.signIn !== 'expired') return whose;
  const marked =
    several && connection.isDefault && whose !== undefined ? `${whose} · Default` : whose;
  return connection.managed ? `${marked} · ask your administrator` : marked;
}

export function AiAccountsView({ client }: { client: VerityClient }) {
  const [accounts, setAccounts] = useState<ProviderConnections | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [confirm, confirmSheet] = useConfirm();

  const load = useCallback(() => {
    setError(undefined);
    client
      .listProviderConnections()
      .then(setAccounts)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'Could not load your accounts'),
      );
  }, [client]);
  useFocusEffect(load);

  // An older server names no accounts: a member there has one per provider to disconnect.
  const disconnect = (provider: ProviderConnectionKind, title: string) =>
    confirm({
      title: `Disconnect ${title}?`,
      message: `Your turns can no longer use ${title} until you connect it again.`,
      confirmLabel: 'Disconnect',
      destructive: true,
      onConfirm: async () => {
        setBusy(true);
        try {
          await client.disconnectProviderConnection(provider);
          load();
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : 'Could not disconnect');
        } finally {
          setBusy(false);
        }
      },
    });
  const open = (connection: Connection, title: string) =>
    connection.id !== undefined
      ? router.push({ pathname: '/settings/ai-accounts/account', params: { id: connection.id } })
      : accounts?.usesInstanceLogins
        ? // The administrator's instance sign-in keeps its own controls.
          router.push(`/settings/ai-accounts/${connection.provider}`)
        : disconnect(connection.provider, title);
  const connect = (provider: ProviderConnectionKind, another: boolean) =>
    provider === 'opencode'
      ? router.push(
          accounts?.openCodeNamedAccounts === true
            ? { pathname: '/settings/ai-accounts/opencode', params: { account: 'add' } }
            : '/settings/ai-accounts/opencode',
        )
      : router.push({
          pathname: '/settings/ai-accounts/connect',
          params: another ? { provider, account: 'add' } : { provider },
        });

  return (
    <SettingsScaffold title="AI Account" detail state={{ error, saving: busy }} onRetry={load}>
      {accounts === null
        ? null
        : PROVIDERS.map(({ provider, title, connect: connectText }) => {
            const own = accounts.connections.filter((c) => c.provider === provider);
            const openCodeLabels = provider === 'opencode' ? openCodeConnectionLabels(own) : [];
            const namedAccounts =
              provider === 'opencode'
                ? accounts.openCodeNamedAccounts === true
                : own.some((c) => c.id !== undefined) || accounts.namesAccounts === true;
            const canAdd =
              (provider !== 'opencode' ||
                accounts.openCodeNamedAccounts !== false ||
                accounts.usesInstanceLogins) &&
              (namedAccounts || own.length === 0 || own.every((connection) => connection.shared));
            return (
              <View key={provider} style={styles.section}>
                <SectionHeader title={title} />
                <Group>
                  {own.map((connection, index) => (
                    <Row
                      key={connection.id ?? `instance-${provider}`}
                      leading={{ element: <ProviderMark provider={provider} /> }}
                      title={
                        openCodeLabels[index]?.name ??
                        accountDisplayName(connection, title, own.length > 1)
                      }
                      subtitle={accountSubtitle(connection, own.length > 1)}
                      trailing={accountSignInTag(
                        connection.signIn,
                        own.length > 1 && connection.isDefault ? (
                          <StatusTag intent="action" label="Default" />
                        ) : undefined,
                      )}
                      navigates
                      onPress={() => open(connection, title)}
                    />
                  ))}
                  {provider === 'opencode' &&
                  (namedAccounts || own.length > 0) &&
                  accounts.usesInstanceLogins &&
                  own.every((connection) => connection.id !== undefined) ? (
                    <Row
                      leading={{ icon: 'settings', quiet: true }}
                      title="Instance OpenCode settings"
                      navigates
                      onPress={() => router.push('/settings/ai-accounts/opencode')}
                    />
                  ) : null}
                  {canAdd ? (
                    <Row
                      leading={{ icon: 'plus', quiet: true }}
                      title={`Add ${title} account`}
                      subtitle={connectText}
                      trailing={
                        <Button
                          label="Add"
                          size="small"
                          variant="secondary"
                          onPress={() => connect(provider, own.length > 0)}
                        />
                      }
                    />
                  ) : null}
                </Group>
              </View>
            );
          })}
      {confirmSheet}
    </SettingsScaffold>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing.sm },
}));
