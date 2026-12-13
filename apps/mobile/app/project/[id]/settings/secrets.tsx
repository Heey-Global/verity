// Project settings › Connectors › Secrets (docs/adr/0035-built-in-safe-storage.md):
// the secrets stored in Verity for this project, those another project shares with
// it, and the Doppler bindings as one row. Members with Manage add and open secrets;
// members with Code read the list.
import { type ProjectDopplerBinding, type VerityClient } from '@verity/mobile';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';

import {
  SecretValueSheet,
  useSafeSecretList,
} from '../../../../components/settings/SafeSecretParts';
import {
  EmergencyStopGroup,
  EmergencyStopNotice,
  useEmergencyStop,
} from '../../../../components/settings/SecretEmergencyStop';
import { SecretTrapGroup } from '../../../../components/settings/SecretTrap';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsMessage,
  SettingsNavRow,
  SettingsScaffold,
} from '../../../../components/settings/SettingsChrome';
import { Button, HintBox, Row } from '../../../../components/ui';
import { createVerityClient } from '../../../../lib/client';
import { projectAccess } from '../../../../lib/projectAccess';
import { secretUsageText } from '../../../../lib/safeSecrets';
import { projectIdParam, useProjectDetail } from '../../../../lib/useProjectDetail';

export default function ProjectSecretsScreen() {
  const { id, doppler } = useLocalSearchParams<{ id: string | string[]; doppler?: string }>();
  const projectId = projectIdParam(id);
  const client = useMemo(() => createVerityClient(), []);
  if (!client || projectId.length === 0) {
    return (
      <SettingsMessage
        title="Project unavailable"
        subtitle="This project could not be opened. Go back and pick it again."
        screenTitle="Secrets"
      />
    );
  }
  return <ProjectSecretsView client={client} projectId={projectId} doppler={doppler === '1'} />;
}

export function ProjectSecretsView({
  client,
  projectId,
  doppler,
}: {
  client: VerityClient;
  projectId: string;
  /** Whether the instance has Doppler, so the project can bind it. */
  doppler: boolean;
}) {
  const { detail } = useProjectDetail(client, projectId);
  const access = projectAccess(detail?.viewer);
  // Until the rights are read nothing is offered that they might not allow.
  const manage = detail !== undefined && (access.manage || access.administrator);
  const administrator = detail !== undefined && access.administrator;
  const { list, projectName, error, setError, load } = useSafeSecretList(client, projectId);
  const [adding, setAdding] = useState(false);
  const [bindings, setBindings] = useState<ProjectDopplerBinding[] | null>(null);
  const [backupMissing, setBackupMissing] = useState(false);
  const [otherMembers, setOtherMembers] = useState(true);
  const [people, setPeople] = useState<ReadonlyMap<string, string>>(new Map());
  const [stop, setStop] = useEmergencyStop(client, projectId, manage);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      if (doppler)
        client.doppler
          .listBindings(projectId)
          .then((next) => active && setBindings(next))
          .catch(() => active && setBindings(null));
      // Only an administrator sets up backup; the warning is theirs to act on.
      if (administrator)
        client
          .getBackupStatus()
          .then((status) => active && setBackupMissing(status.available && !status.configured))
          .catch(() => active && setBackupMissing(false));
      if (manage)
        client
          .getProjectTeam(projectId)
          .then((team) => {
            if (!active) return;
            setOtherMembers(team.members.length > 1);
            setPeople(
              new Map(
                team.members.flatMap(({ userId, displayName }) =>
                  displayName === null ? [] : [[userId, displayName] as const],
                ),
              ),
            );
          })
          .catch(() => active && setOtherMembers(true));
      return () => {
        active = false;
      };
    }, [administrator, client, doppler, manage, projectId]),
  );

  if (list === null && error !== undefined) {
    return (
      <SettingsMessage
        title="Couldn't load secrets"
        subtitle={error}
        screenTitle="Secrets"
        onRetry={load}
      />
    );
  }

  const own = (list?.secrets ?? []).filter((secret) => secret.sharedFrom === undefined);
  const shared = (list?.secrets ?? []).filter((secret) => secret.sharedFrom !== undefined);
  const open = (secretId: string) =>
    router.push({
      pathname: '/project/[id]/settings/secret',
      params: { id: projectId, secretId },
    });
  const defaultBinding = bindings?.find((binding) => binding.isDefault) ?? bindings?.[0];
  const stopNames = {
    viewerId: list?.viewerId,
    person: (userId: string) => people.get(userId),
    secret: (secretId: string) =>
      (list?.secrets ?? []).find((secret) => secret.id === secretId)?.name,
  };

  return (
    <SettingsScaffold
      title="Secrets"
      detail
      state={{ error, saving: false }}
      onRetry={load}
      {...(manage && list !== null
        ? {
            footer: (
              <Button label="Add secret" icon="plus" onPress={() => setAdding(true)} fullWidth />
            ),
          }
        : {})}
    >
      <EmergencyStopNotice
        client={client}
        projectId={projectId}
        state={stop}
        names={stopNames}
        onState={setStop}
      />
      {backupMissing && own.length > 0 ? (
        <HintBox
          title="No backup"
          message="If this server is lost, the secrets stored in Verity are lost with it."
        >
          <Button
            label="Set up backup"
            variant="secondary"
            size="small"
            onPress={() => router.push('/settings/backup')}
          />
        </HintBox>
      ) : null}
      <SettingsGroup
        title="Stored in Verity"
        description={
          own.length === 0
            ? 'Keys and tokens your agents may use in this project. Agents write the name, for example API_KEY. They never see the value.'
            : manage
              ? 'Agents write the name. They never see the value.'
              : 'Agents write the name. They never see the value. Members who can manage the project add and change secrets.'
        }
      >
        <SettingsListPanel>
          {own.length === 0 ? (
            <Row title={list === null ? 'Loading…' : 'No secrets yet'} leading={{ icon: 'key' }} />
          ) : (
            own.map((secret) =>
              secret.decoy === true ? (
                // Not opened: replaced, shared or unprotected, it would stop being a trap.
                <Row
                  key={secret.id}
                  leading={{ icon: 'key' }}
                  title={secret.name}
                  subtitle="Trap · set up by Verity"
                />
              ) : manage ? (
                <SettingsNavRow
                  key={secret.id}
                  icon="key"
                  title={secret.name}
                  subtitle={secretUsageText(secret)}
                  onPress={() => open(secret.id)}
                />
              ) : (
                <Row
                  key={secret.id}
                  leading={{ icon: 'key' }}
                  title={secret.name}
                  subtitle={secretUsageText(secret)}
                />
              ),
            )
          )}
        </SettingsListPanel>
      </SettingsGroup>
      {shared.length > 0 ? (
        <SettingsGroup title="From other projects">
          <SettingsListPanel>
            {shared.map((secret) => {
              const subtitle = `From ${projectName(secret.sharedFrom!)} · ${secretUsageText(secret)}`;
              return manage ? (
                <SettingsNavRow
                  key={secret.id}
                  icon="key"
                  title={secret.name}
                  subtitle={subtitle}
                  onPress={() => open(secret.id)}
                />
              ) : (
                <Row
                  key={secret.id}
                  leading={{ icon: 'key' }}
                  title={secret.name}
                  subtitle={subtitle}
                />
              );
            })}
          </SettingsListPanel>
        </SettingsGroup>
      ) : null}
      {doppler ? (
        <SettingsGroup title="Doppler">
          <SettingsListPanel>
            <SettingsNavRow
              icon="cloud"
              title="Doppler"
              subtitle="Projects and configs"
              status={
                defaultBinding === undefined
                  ? { intent: 'optional', label: 'Not selected' }
                  : { intent: 'ready', label: defaultBinding.reference }
              }
              onPress={() =>
                router.push({
                  pathname: '/project/[id]/settings/services',
                  params: { id: projectId, section: 'doppler' },
                })
              }
            />
          </SettingsListPanel>
        </SettingsGroup>
      ) : null}
      <EmergencyStopGroup
        client={client}
        projectId={projectId}
        state={stop}
        onState={setStop}
        onError={setError}
      />
      <SecretTrapGroup
        client={client}
        projectId={projectId}
        manage={manage}
        onChanged={load}
        onError={setError}
      />
      {list !== null ? (
        <SecretValueSheet
          client={client}
          projectId={projectId}
          viewerId={list.viewerId}
          offerUsage={otherMembers}
          visible={adding}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            setError(undefined);
            load();
          }}
        />
      ) : null}
    </SettingsScaffold>
  );
}
