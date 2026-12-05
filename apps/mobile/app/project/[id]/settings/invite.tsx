// Inviting a person to one project: who is invited and the inviter's own name
// (asked once), their rights (reading always, sending messages and working with
// code as chosen) and, with Edit, what their agents may do in each of the
// project's network folders. An administrator may give a free managed AI
// account with it. Invitations never grant managing.
import type {
  ManagedProviderAccount,
  NetworkShareAccessMode,
  ProjectNetworkShareFolder,
  SafeSecret,
  TeamRights,
  VerityClient,
} from '@verity/mobile';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';

import { NetworkShareAccessRow } from '../../../../components/settings/NetworkShareAccess';
import {
  SettingsChoiceRow,
  SettingsGroup,
  SettingsListPanel,
  SettingsMessage,
  SettingsScaffold,
} from '../../../../components/settings/SettingsChrome';
import { TeamRightsGroup } from '../../../../components/settings/TeamRightsGroup';
import { Button, Group, Row, SectionHeader, Text, TextField } from '../../../../components/ui';
import { createVerityClient } from '../../../../lib/client';
import { managedAccountTitle } from '../../../../lib/managedAccounts';
import { usableSecretCount } from '../../../../lib/safeSecrets';
import { projectIdParam, useProjectDetail } from '../../../../lib/useProjectDetail';

export default function InviteScreen() {
  const { id, code } = useLocalSearchParams<{ id: string | string[]; code?: string }>();
  const projectId = projectIdParam(id);
  const client = useMemo(() => createVerityClient(), []);
  if (!client || projectId.length === 0) {
    return (
      <SettingsMessage
        title="Project unavailable"
        subtitle="This project could not be opened. Go back and pick it again."
        screenTitle="Invite"
      />
    );
  }
  return <InviteView client={client} projectId={projectId} code={code === '1'} />;
}

export function InviteView({
  client,
  projectId,
  code = false,
}: {
  client: VerityClient;
  projectId: string;
  /** The server knows the Code right; the team page tells from its members. */
  code?: boolean;
}) {
  const { detail } = useProjectDetail(client, projectId);
  const [inviterName, setInviterName] = useState('');
  const [inviteeName, setInviteeName] = useState('');
  // Edit is offered by default; Code is a deliberate choice.
  const [rights, setRights] = useState<TeamRights>({
    canExecute: true,
    canCode: false,
    canManage: false,
  });
  const { canExecute, canCode } = rights;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const projectName = detail?.project.name ?? 'this project';
  const ready = inviteeName.trim() !== '';
  const invitee = inviteeName.trim() === '' ? 'They' : inviteeName.trim();
  /** The project's network folders; none while loading or when it has none. */
  const [folders, setFolders] = useState<ProjectNetworkShareFolder[]>([]);
  /** Levels chosen per folder; a folder not here gives no access. */
  const [folderAccess, setFolderAccess] = useState<Record<string, NetworkShareAccessMode>>({});
  useEffect(() => {
    let current = true;
    client.networkShares
      .listProjectFolders(projectId)
      .then((list) => {
        if (current) setFolders(list.filter((folder) => !folder.stale));
      })
      // Without the folders the invitation simply gives none, as by default.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [client, projectId]);
  /** The project's secrets stored in Verity, for the line under the rights (ADR 0035). */
  const [secrets, setSecrets] = useState<SafeSecret[]>([]);
  useEffect(() => {
    let current = true;
    Promise.resolve()
      .then(() => client.safeSecrets.list(projectId))
      .then((list) => {
        if (current) setSecrets(list.secrets);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [client, projectId]);
  // "Only me" secrets are never counted: they stay their owner's.
  const usableSecrets = usableSecretCount(secrets, { canExecute, canCode: canCode ?? false });
  const named = inviteeName.trim();
  /** Free managed accounts; only an administrator gets any, and only they can give one. */
  const [freeAccounts, setFreeAccounts] = useState<ManagedProviderAccount[]>([]);
  const [managedAccount, setManagedAccount] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    Promise.resolve()
      .then(() => client.providerAccounts.listManaged())
      .then(({ accounts }) => {
        if (current) setFreeAccounts(accounts.filter((account) => account.assignee === null));
      })
      // A manager who is not an administrator brings no account to give.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [client]);
  // An account runs turns, which need Edit; without it none is given.
  const givenAccount = canExecute ? managedAccount : null;
  const networkShareAccess = canExecute
    ? folders
        .map((folder) => ({ folderId: folder.id, accessMode: folderAccess[folder.id] ?? 'none' }))
        .filter((entry) => entry.accessMode !== 'none')
    : [];

  const create = () => {
    if (!ready) return;
    setSaving(true);
    setError(undefined);
    client
      .createProjectInvitation(projectId, {
        inviteeName: inviteeName.trim(),
        canExecute,
        // Only when chosen: a server that predates Code refuses the field.
        ...(canCode ? { canCode } : {}),
        // Only when given: a server that predates folder levels refuses the field.
        ...(networkShareAccess.length > 0 ? { networkShareAccess } : {}),
        ...(inviterName.trim() === '' ? {} : { inviterName: inviterName.trim() }),
        ...(givenAccount === null ? {} : { managedConnectionId: givenAccount }),
      })
      .then(({ invitation }) =>
        router.replace({
          pathname: '/project/[id]/settings/invitation',
          params: { id: projectId, invitationId: invitation.id },
        }),
      )
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'Could not create the invitation'),
      )
      .finally(() => setSaving(false));
  };

  return (
    <SettingsScaffold
      title={`Invite to “${projectName}”`}
      detail
      state={{ error, saving }}
      footer={
        <Button
          label="Create invitation"
          onPress={create}
          disabled={!ready}
          loading={saving}
          fullWidth
        />
      }
    >
      <SectionHeader title="Who" />
      <TextField label="Who are you inviting?" value={inviteeName} onChangeText={setInviteeName} />
      <TextField
        label={`Your name, as ${inviteeName.trim() === '' ? 'invited people' : inviteeName.trim()} see${inviteeName.trim() === '' ? '' : 's'} it`}
        value={inviterName}
        onChangeText={setInviterName}
      />
      <SectionHeader title="Rights in the project" />
      <TeamRightsGroup rights={rights} onChange={setRights} code={code} />
      {secrets.length > 0 ? (
        <Text variant="bodySmall" tone="muted">
          {usableSecrets === 0
            ? `With these rights, ${named === '' ? 'their' : `${named}’s`} agents cannot use this project’s secrets.`
            : `With these rights, ${named === '' ? 'their' : `${named}’s`} agents can use ${usableSecrets} ${usableSecrets === 1 ? 'secret' : 'secrets'} of this project after approval. ${named === '' ? 'They never see' : `${named} never sees`} the values.`}
        </Text>
      ) : null}
      {folders.length > 0 ? (
        <>
          <SectionHeader title="Network folders" />
          {canExecute ? (
            <>
              <Group>
                {folders.map((folder) => (
                  <NetworkShareAccessRow
                    key={folder.id}
                    icon="folder"
                    title={folder.name}
                    subtitle={[
                      folder.connectionLabel,
                      ...folder.path.split('/').filter(Boolean),
                    ].join(' › ')}
                    value={folderAccess[folder.id] ?? 'none'}
                    disabled={saving}
                    onChange={(mode) => setFolderAccess({ ...folderAccess, [folder.id]: mode })}
                  />
                ))}
              </Group>
              <Text variant="bodySmall" tone="muted">
                {`What ${invitee === 'They' ? 'their' : `${invitee}’s`} agents may do in each folder. Before changing existing files they always ask in the chat. You can change this later in the folder’s settings.`}
              </Text>
            </>
          ) : (
            <Text variant="bodySmall" tone="muted">
              {`Needs Edit. Without it, ${invitee === 'They' ? 'they' : invitee} can’t work with agents or network folders.`}
            </Text>
          )}
        </>
      ) : null}
      {canExecute && freeAccounts.length > 0 ? (
        <SettingsGroup
          title="AI account"
          description={`${invitee === 'They' ? 'They' : invitee} can add personal AI accounts at any time.`}
        >
          <SettingsListPanel>
            {freeAccounts.map((account) => (
              <SettingsChoiceRow
                key={account.id}
                title={managedAccountTitle(account)}
                subtitle="Managed"
                selected={managedAccount === account.id}
                disabled={saving}
                onPress={() => setManagedAccount(account.id)}
              />
            ))}
            <SettingsChoiceRow
              title="Their own AI connection"
              selected={managedAccount === null}
              disabled={saving}
              onPress={() => setManagedAccount(null)}
            />
          </SettingsListPanel>
        </SettingsGroup>
      ) : (
        <>
          <SectionHeader title={`${invitee} bring${invitee === 'They' ? '' : 's'}`} />
          <Group>
            <Row
              leading={{ icon: 'cpu' }}
              title="Their own AI connection"
              subtitle={canExecute ? 'Required to send messages' : 'Not needed to only read'}
            />
          </Group>
        </>
      )}
    </SettingsScaffold>
  );
}
