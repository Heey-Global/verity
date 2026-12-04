// One managed AI account from the administrator's side: its sign-in, its name,
// and the one person it belongs to (ADR 0023 §3a). Reassigning or removing it
// stops turns running on it for the previous holder.
import type { ManagedProviderAccounts, VerityClient } from '@verity/mobile';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { AgentProviderIcon } from '../../../../components/AgentProviderIcon';
import { accountSignInTag } from '../../../../components/settings/AccountSignInTag';
import { AdministratorOnly } from '../../../../components/settings/AdministratorOnly';
import {
  SettingsChoiceRow,
  SettingsGroup,
  SettingsListPanel,
  SettingsMessage,
  SettingsScaffold,
} from '../../../../components/settings/SettingsChrome';
import { Button, Group, Row, useConfirm, useTextPrompt } from '../../../../components/ui';
import { createVerityClient } from '../../../../lib/client';
import {
  holdingsLine,
  managedAccountTitle,
  personName,
  signedInLabel,
} from '../../../../lib/managedAccounts';

export default function ManagedAiAccountScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  return (
    <AdministratorOnly service="Managed AI accounts" screenTitle="Managed AI account">
      <ManagedAiAccountContent id={id} />
    </AdministratorOnly>
  );
}

function ManagedAiAccountContent({ id }: { id: string | undefined }) {
  const client = useMemo(() => createVerityClient(), []);
  return client && id !== undefined ? (
    <ManagedAiAccountView client={client} id={id} />
  ) : (
    <SettingsMessage
      title="Not available"
      subtitle="Open this from Managed AI accounts."
      screenTitle="Managed AI account"
    />
  );
}

export function ManagedAiAccountView({ client, id }: { client: VerityClient; id: string }) {
  const { theme } = useUnistyles();
  const [list, setList] = useState<ManagedProviderAccounts | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [confirm, confirmSheet] = useConfirm();
  const { prompt, dialog: promptDialog } = useTextPrompt();

  const load = useCallback(() => {
    setError(undefined);
    client.providerAccounts
      .listManaged()
      .then(setList)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'Could not load the account'),
      );
  }, [client]);
  useFocusEffect(load);

  const run = async (action: () => Promise<void>, failure: string): Promise<boolean> => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : failure);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const account = list?.accounts.find((entry) => entry.id === id);
  if (list !== null && account === undefined) {
    return (
      <SettingsMessage
        title="Account not found"
        subtitle="It was removed."
        screenTitle="Managed AI account"
      />
    );
  }
  const title = account === undefined ? 'Managed AI account' : managedAccountTitle(account);
  const holder = account?.assignee ?? null;

  const assign = (userId: string | null) => {
    if (account === undefined || userId === (holder?.id ?? null)) return;
    const change = () =>
      void run(() => client.providerAccounts.assignManaged(id, userId), 'Could not assign it').then(
        (done) => done && load(),
      );
    // Taking it from someone stops their running turns on it; say so first.
    if (holder === null) return change();
    confirm({
      title: userId === null ? 'Keep the account free?' : 'Reassign the account?',
      message: `${personName(holder.name)} can no longer use ${title}; turns running on it stop. Their own accounts stay.`,
      confirmLabel: userId === null ? 'Unassign' : 'Reassign',
      destructive: true,
      onConfirm: change,
    });
  };
  const rename = () =>
    prompt(
      'Rename account',
      'A name such as its plan, so you and its holder can tell accounts apart.',
      (value) => {
        const label = value.trim();
        void run(
          () => client.providerAccounts.renameManaged(id, label === '' ? null : label),
          'Could not rename the account',
        ).then((done) => done && load());
      },
      'plain-text',
      account?.label ?? '',
    );
  const remove = () =>
    confirm({
      title: `Remove ${title}?`,
      message:
        holder === null
          ? 'The sign-in is deleted from this server.'
          : `${personName(holder.name)} can no longer use it; turns running on it stop. The sign-in is deleted from this server.`,
      confirmLabel: 'Remove',
      destructive: true,
      onConfirm: async () => {
        if (await run(() => client.providerAccounts.removeManaged(id), 'Could not remove it'))
          router.back();
      },
    });

  const renameRow = <Row leading={{ icon: 'edit-2' }} title="Rename" onPress={rename} />;
  return (
    <SettingsScaffold
      title={title}
      detail
      state={{ error, saving: busy }}
      onRetry={load}
      footer={
        account !== undefined ? (
          <Button label="Remove account" variant="destructive" onPress={remove} fullWidth />
        ) : undefined
      }
    >
      {account === undefined || list === null ? null : (
        <>
          <Group>
            <Row
              leading={{
                element: (
                  <AgentProviderIcon
                    provider={account.provider}
                    color={theme.colors.action}
                    size={18}
                  />
                ),
              }}
              title={account.label ?? managedAccountTitle(account)}
              subtitle={signedInLabel(account.updatedAt)}
              trailing={accountSignInTag(account.signIn)}
            />
            {account.signIn === 'expired' ? null : renameRow}
            <Row
              leading={{ icon: 'refresh-cw' }}
              title="Sign in again"
              onPress={() =>
                router.push({
                  pathname: '/settings/ai-accounts/connect',
                  params: { provider: account.provider, account: id, managed: '1' },
                })
              }
            />
            {/* An expired account is signed in again first; renaming can wait. */}
            {account.signIn === 'expired' ? renameRow : null}
          </Group>
          <SettingsGroup
            title="Assigned to"
            description="One person at a time. Reassigning stops running turns on this account; the person keeps any account of their own."
          >
            <SettingsListPanel>
              {list.people.map((person) => (
                <SettingsChoiceRow
                  key={person.id}
                  title={personName(person.name)}
                  subtitle={holdingsLine(person.id, account, list.accounts)}
                  selected={holder?.id === person.id}
                  disabled={busy}
                  onPress={() => assign(person.id)}
                />
              ))}
              <SettingsChoiceRow
                title="Nobody"
                subtitle="Keep the account free"
                selected={holder === null}
                disabled={busy}
                onPress={() => assign(null)}
              />
            </SettingsListPanel>
          </SettingsGroup>
        </>
      )}
      {confirmSheet}
      {promptDialog}
    </SettingsScaffold>
  );
}
