// Project settings › Secrets › one secret (docs/adr/0035-built-in-safe-storage.md).
// The value is never shown, only replaced. The rule applies at each use; changing it
// ends earlier approvals. A secret shared from another project is managed there.
import { secretValueStatement, type SafeSecretUsage, type VerityClient } from '@verity/mobile';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';

import {
  SecretValueSheet,
  UsageChoice,
  useSafeSecretList,
} from '../../../../components/settings/SafeSecretParts';
import { SecretDestinations } from '../../../../components/settings/SecretDestinations';
import { SecretProtection } from '../../../../components/settings/SecretProtection';
import { secretSigningReadiness, signWithThisDevice } from '../../../../lib/approvalDevices';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsMessage,
  SettingsNavRow,
  SettingsScaffold,
} from '../../../../components/settings/SettingsChrome';
import { Button, Row, useConfirm } from '../../../../components/ui';
import { createVerityClient } from '../../../../lib/client';
import { safeSecretErrorMessage, secretUsageText } from '../../../../lib/safeSecrets';
import { projectIdParam } from '../../../../lib/useProjectDetail';
import { useProjectAccess } from '../../../../lib/useProjectAccess';

export default function ProjectSecretScreen() {
  const { id, secretId } = useLocalSearchParams<{ id: string | string[]; secretId?: string }>();
  const projectId = projectIdParam(id);
  const client = useMemo(() => createVerityClient(), []);
  if (!client || projectId.length === 0 || !secretId) {
    return (
      <SettingsMessage
        title="Secret unavailable"
        subtitle="This secret could not be opened. Go back and pick it again."
        screenTitle="Secret"
      />
    );
  }
  return <ProjectSecretView client={client} projectId={projectId} secretId={secretId} />;
}

const savedOn = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function ProjectSecretView({
  client,
  projectId,
  secretId,
}: {
  client: VerityClient;
  projectId: string;
  secretId: string;
}) {
  const { list, setList, projectName, error, setError, load } = useSafeSecretList(
    client,
    projectId,
  );
  const [replacing, setReplacing] = useState(false);
  const [protectedOn, setProtectedOn] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirm, confirmSheet] = useConfirm();
  const access = useProjectAccess(client, projectId);
  const secret = list?.secrets.find((candidate) => candidate.id === secretId);

  if (list !== null && secret === undefined) {
    return (
      <SettingsMessage
        title="Secret not found"
        subtitle="It was deleted or is no longer shared with this project."
        screenTitle="Secret"
      />
    );
  }
  if (secret === undefined || list === null) {
    return error === undefined ? (
      <SettingsScaffold title="Secret" detail state={{ error: undefined, saving: true }}>
        {null}
      </SettingsScaffold>
    ) : (
      <SettingsMessage
        title="Couldn't load the secret"
        subtitle={error}
        screenTitle="Secret"
        onRetry={load}
      />
    );
  }

  const fromElsewhere = secret.sharedFrom !== undefined;
  // An "Only me" secret is its owner's to replace and to change (ADR 0035).
  const ownersOnly = secret.owner === 'person' && !secret.ownedByYou;
  const sharedWith = secret.sharedWith ?? [];

  // A change returns the secret without its shares; keep those from the list.
  const update = (next: typeof secret) =>
    setList({
      ...list,
      secrets: list.secrets.map((candidate) =>
        candidate.id === next.id ? { ...candidate, ...next } : candidate,
      ),
    });
  const changeUsage = async (usage: SafeSecretUsage) => {
    if (usage === secret.usage) return;
    setSaving(true);
    setError(undefined);
    try {
      update(
        await client.safeSecrets.changeUsage(projectId, secret.id, {
          version: secret.version,
          usage,
        }),
      );
    } catch (caught) {
      setError(safeSecretErrorMessage(caught, 'Could not change who can use it'));
    } finally {
      setSaving(false);
    }
  };
  // The confirmation stays open on failure and leaves the message to this screen.
  const reported = async (work: () => Promise<void>, fallback: string) => {
    setError(undefined);
    try {
      await work();
    } catch (caught) {
      setError(safeSecretErrorMessage(caught, fallback));
      throw caught;
    }
  };
  const remove = () => {
    const where = [projectName(projectId), ...sharedWith.map(projectName)];
    confirm({
      title: `Delete ${secret.name}?`,
      message: `Agents in ${[where.slice(0, -1).join(', '), where.at(-1)].filter(Boolean).join(' and ')} can no longer use it. The value cannot be recovered.`,
      confirmLabel: 'Delete',
      destructive: true,
      afterSheet: true,
      onConfirm: () =>
        reported(async () => {
          await client.safeSecrets.remove(projectId, secret.id, secret.version);
          router.back();
        }, 'Could not delete the secret'),
    });
  };
  const leave = () =>
    confirm({
      title: `Stop using ${secret.name} here?`,
      message: `Agents in this project can no longer use it. It stays in ${projectName(secret.sharedFrom!)}.`,
      confirmLabel: 'Remove',
      destructive: true,
      afterSheet: true,
      onConfirm: () =>
        reported(async () => {
          await client.safeSecrets.leave(projectId, secret.id);
          router.back();
        }, 'Could not remove the secret from this project'),
    });

  return (
    <SettingsScaffold
      title={secret.name}
      detail
      state={{ error, saving }}
      onRetry={load}
      footer={
        fromElsewhere ? (
          <Button
            label="Remove from this project"
            variant="destructive"
            fullWidth
            onPress={leave}
          />
        ) : (
          <Button label="Delete secret" variant="destructive" fullWidth onPress={remove} />
        )
      }
    >
      <SettingsGroup
        title="Value"
        {...(fromElsewhere
          ? {
              description: `Managed in ${projectName(secret.sharedFrom!)}. Its rule applies here against each person's rights in this project.`,
            }
          : {})}
      >
        <SettingsListPanel>
          <Row
            leading={{ icon: 'clock' }}
            title={`Changed ${savedOn(secret.updatedAt)}`}
            subtitle={`Version ${secret.version}`}
          />
          {fromElsewhere || ownersOnly ? null : (
            <SettingsNavRow
              icon="edit-2"
              title="Replace value"
              {...(protectedOn ? { subtitle: 'Confirm the new version with Face ID' } : {})}
              onPress={() => setReplacing(true)}
            />
          )}
        </SettingsListPanel>
      </SettingsGroup>
      {/* The Safe's protection, which only someone who manages the secret changes. */}
      {fromElsewhere || ownersOnly || access?.manage !== true ? null : (
        <SecretProtection
          client={client}
          projectId={projectId}
          secret={secret}
          confirm={confirm}
          onProtection={setProtectedOn}
          onError={setError}
        />
      )}
      <SecretDestinations
        client={client}
        projectId={projectId}
        secret={secret}
        {...(fromElsewhere ? { managedIn: projectName(secret.sharedFrom!) } : {})}
        canManage={access?.manage === true}
        confirm={confirm}
        onChanged={(destinations) => update({ ...secret, destinations })}
        onError={setError}
      />
      {fromElsewhere || ownersOnly ? (
        <SettingsGroup title="Who can use it">
          <SettingsListPanel>
            <Row leading={{ icon: 'users' }} title={secretUsageText(secret)} />
          </SettingsListPanel>
        </SettingsGroup>
      ) : (
        <UsageChoice
          selected={secret.usage}
          disabled={saving}
          onSelect={(usage) => void changeUsage(usage)}
        />
      )}
      {/* Only the owner shares an "Only me" secret (ADR 0035). */}
      {fromElsewhere || ownersOnly ? null : (
        <SettingsGroup title="Projects">
          <SettingsListPanel>
            <SettingsNavRow
              icon="folder"
              title="Use in other projects"
              subtitle="Same secret, no copy"
              {...(sharedWith.length > 0
                ? {
                    value:
                      sharedWith.length === 1
                        ? projectName(sharedWith[0]!)
                        : `${sharedWith.length} projects`,
                  }
                : {})}
              onPress={() =>
                router.push({
                  pathname: '/project/[id]/settings/secret-projects',
                  params: { id: projectId, secretId: secret.id },
                })
              }
            />
          </SettingsListPanel>
        </SettingsGroup>
      )}
      <SecretValueSheet
        client={client}
        projectId={projectId}
        viewerId={list.viewerId}
        replacing={secret}
        offerUsage={false}
        signValue={async (binding, envelope) => {
          // Says where to confirm it rather than what the local signer lacks.
          const readiness = await secretSigningReadiness(client, projectId);
          if (readiness.state === 'unavailable')
            throw new Error(
              'This secret is protected. Replace its value in the Verity app on a device that approves secrets.',
            );
          if (readiness.state !== 'ready')
            throw new Error(
              'This secret is protected. Set up this device in Settings › App & Server › Secret approvals first.',
            );
          return signWithThisDevice(client, projectId, (context) =>
            secretValueStatement(binding, envelope, context),
          );
        }}
        valueProtected={protectedOn}
        visible={replacing}
        onClose={() => setReplacing(false)}
        onSaved={(saved) => {
          setReplacing(false);
          update(saved);
        }}
      />
      {confirmSheet}
    </SettingsScaffold>
  );
}
