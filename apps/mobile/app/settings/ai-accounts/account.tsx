// One of the signed-in person's AI accounts (ADR 0023 §3a). A managed account
// was signed in by the administrator and handed to them: they can use it and
// make it their default, but signing it in again and removing it are the
// administrator's. Their own accounts they rename, sign in again or remove.
import {
  accountDisplayName,
  type ProviderConnectionKind,
  type ProviderConnections,
  type VerityClient,
} from '@verity/mobile';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { AgentProviderIcon } from '../../../components/AgentProviderIcon';
import { accountSignInTag } from '../../../components/settings/AccountSignInTag';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsMessage,
  SettingsScaffold,
} from '../../../components/settings/SettingsChrome';
import {
  Button,
  Group,
  Row,
  Text,
  Toggle,
  useConfirm,
  useTextPrompt,
} from '../../../components/ui';
import { OpenCodeModelList } from '../../../components/settings/OpenCodeProviderSections';
import { OwnOpenCodeAccount } from '../../../components/settings/OwnOpenCodeAccount';
import { createVerityClient } from '../../../lib/client';

const TITLES: Record<ProviderConnectionKind, string> = {
  claude: 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode',
};

export default function AiAccountScreen() {
  const client = useMemo(() => createVerityClient(), []);
  const { id } = useLocalSearchParams<{ id?: string }>();
  if (!client || id === undefined) {
    return (
      <SettingsMessage
        title="Not available"
        subtitle="Open this from AI Account."
        screenTitle="AI Account"
      />
    );
  }
  return <AiAccountView client={client} id={id} />;
}

export function AiAccountView({ client, id }: { client: VerityClient; id: string }) {
  const { theme } = useUnistyles();
  const [accounts, setAccounts] = useState<ProviderConnections | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [confirm, confirmSheet] = useConfirm();
  const { prompt, dialog: promptDialog } = useTextPrompt();

  const refresh = useCallback(() => client.listProviderConnections().then(setAccounts), [client]);
  const load = useCallback(() => {
    setError(undefined);
    refresh().catch((caught: unknown) =>
      setError(caught instanceof Error ? caught.message : 'Could not load the account'),
    );
  }, [refresh]);
  useFocusEffect(load);

  const run = (action: () => Promise<void>, failure: string) => {
    setBusy(true);
    setError(undefined);
    action()
      .then(load)
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : failure))
      .finally(() => setBusy(false));
  };

  const account = accounts?.connections.find((connection) => connection.id === id);
  if (accounts !== null && account === undefined) {
    return (
      <SettingsMessage
        title="Account not found"
        subtitle="It was removed, or it went to someone else."
        screenTitle="AI Account"
      />
    );
  }
  const provider = account?.provider ?? 'claude';
  const providerTitle = TITLES[provider];
  const others = accounts?.connections.filter((c) => c.provider === provider && c.id !== id) ?? [];
  const name =
    account === undefined
      ? providerTitle
      : accountDisplayName(account, providerTitle, others.length > 0);
  // The administrator's default falls back to the instance sign-in; anyone
  // else always has one of their accounts as the default.
  const canUnsetDefault = provider !== 'opencode' && accounts?.usesInstanceLogins === true;
  const instanceOpenCodeDefault =
    provider === 'opencode' &&
    accounts?.usesInstanceLogins === true &&
    others.some((connection) => connection.id === undefined);

  const toggleDefault = () => {
    if (account === undefined || busy) return;
    if (!account.isDefault) {
      run(() => client.providerAccounts.setDefault(provider, id), 'Could not change the default');
    } else if (canUnsetDefault) {
      run(() => client.providerAccounts.setDefault(provider, null), 'Could not change the default');
    }
  };
  const rename = () =>
    prompt(
      'Rename account',
      'A name such as its plan, so you can tell your accounts apart.',
      (value) => {
        const label = value.trim();
        run(
          () => client.providerAccounts.renameOwn(id, label === '' ? null : label),
          'Could not rename the account',
        );
      },
      'plain-text',
      account?.label ?? '',
    );
  const remove = () =>
    confirm({
      title: `Remove ${name}?`,
      message:
        provider === 'opencode' && accounts?.openCodeNamedAccounts === true
          ? 'Sessions using this account will need another model selected under Switch model.'
          : others.length > 0
            ? `Your turns stop using this account. Sessions on it continue on your default ${providerTitle} account.`
            : `Your turns can no longer use ${providerTitle} until you connect an account again.`,
      confirmLabel: 'Remove',
      destructive: true,
      onConfirm: async () => {
        setBusy(true);
        try {
          await client.providerAccounts.removeOwn(id);
          router.back();
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : 'Could not remove the account');
        } finally {
          setBusy(false);
        }
      },
    });

  const managed = account?.managed === true;
  const shared = account?.shared === true;
  // An expired account is signed in again first; renaming can wait.
  const expired = account?.signIn === 'expired';
  const renameRow = <Row leading={{ icon: 'edit-2' }} title="Rename" onPress={rename} />;
  // The person's own OpenCode provider is edited in place, models included;
  // older servers, and servers without named accounts, keep the separate form.
  const ownOpenCode =
    account !== undefined &&
    !managed &&
    provider === 'opencode' &&
    accounts?.openCodeNamedAccounts === true &&
    account.catalogModels !== undefined
      ? { ...account, id }
      : undefined;
  return (
    <SettingsScaffold
      title={providerTitle}
      detail
      state={{ error, saving: busy }}
      onRetry={load}
      footer={
        account !== undefined && !managed ? (
          <Button label="Remove account" variant="destructive" onPress={remove} fullWidth />
        ) : undefined
      }
    >
      {account === undefined ? null : (
        <>
          <Group>
            <Row
              leading={{
                element: (
                  <AgentProviderIcon provider={provider} color={theme.colors.action} size={18} />
                ),
              }}
              title={name}
              subtitle={managed ? 'Managed by the server administrator' : 'Personal'}
              trailing={accountSignInTag(account.signIn)}
            />
            {managed || ownOpenCode !== undefined ? null : (
              <>
                {expired || (provider === 'opencode' && accounts?.openCodeNamedAccounts === true)
                  ? null
                  : renameRow}
                {provider === 'opencode' ? (
                  accounts?.openCodeNamedAccounts === false ? null : (
                    <Row
                      leading={{ icon: 'refresh-cw' }}
                      title="Change address and key"
                      onPress={() =>
                        router.push(
                          accounts?.openCodeNamedAccounts === true
                            ? {
                                pathname: '/settings/ai-accounts/opencode',
                                params: { account: id },
                              }
                            : '/settings/ai-accounts/opencode',
                        )
                      }
                    />
                  )
                ) : (
                  <Row
                    leading={{ icon: 'refresh-cw' }}
                    title="Sign in again"
                    onPress={() =>
                      router.push({
                        pathname: '/settings/ai-accounts/connect',
                        params: { provider, account: id },
                      })
                    }
                  />
                )}
                {expired ? renameRow : null}
              </>
            )}
          </Group>
          {ownOpenCode === undefined ? null : (
            <OwnOpenCodeAccount
              // Its fields start from one account; another account starts afresh.
              key={id}
              client={client}
              account={ownOpenCode}
              refresh={refresh}
              onError={setError}
            />
          )}
          {shared ? (
            <OpenCodeModelList
              intro="The administrator shares this provider with you and chooses its models. Your use is counted for you."
              models={account.models}
            />
          ) : managed ? (
            <Text variant="bodySmall" tone="muted">
              {expired
                ? 'Its sign-in expired. Ask your administrator to sign it in again; until then your turns cannot use it.'
                : 'The administrator signed this account in for you. Signing in again and removing it happen there; you can use it and make it your default.'}
            </Text>
          ) : null}
          {shared || instanceOpenCodeDefault ? null : (
            <SettingsGroup title="Use">
              <SettingsListPanel>
                <Row
                  title={`Default for ${providerTitle}`}
                  subtitle="New sessions start on this account"
                  trailing={
                    <Toggle
                      value={account.isDefault}
                      disabled={busy || (account.isDefault && !canUnsetDefault)}
                    />
                  }
                  onPress={toggleDefault}
                />
              </SettingsListPanel>
            </SettingsGroup>
          )}
        </>
      )}
      {confirmSheet}
      {promptDialog}
    </SettingsScaffold>
  );
}
