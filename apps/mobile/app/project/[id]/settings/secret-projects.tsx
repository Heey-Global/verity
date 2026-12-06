// Project settings › Secrets › one secret › Use in other projects (ADR 0035): the same
// secret switched on in further projects. Only projects the person manages are
// listed; the Server checks Manage in both projects again.
import { projectTitle, type VerityClient } from '@verity/mobile';
import { useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';

import { useSafeSecretList } from '../../../../components/settings/SafeSecretParts';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsMessage,
  SettingsScaffold,
  SettingsToggleRow,
} from '../../../../components/settings/SettingsChrome';
import { Row } from '../../../../components/ui';
import { createVerityClient } from '../../../../lib/client';
import { safeSecretErrorMessage, secretUsageText } from '../../../../lib/safeSecrets';
import { projectIdParam } from '../../../../lib/useProjectDetail';

export default function SecretProjectsScreen() {
  const { id, secretId } = useLocalSearchParams<{ id: string | string[]; secretId?: string }>();
  const projectId = projectIdParam(id);
  const client = useMemo(() => createVerityClient(), []);
  if (!client || projectId.length === 0 || !secretId) {
    return (
      <SettingsMessage
        title="Secret unavailable"
        subtitle="This secret could not be opened. Go back and pick it again."
        screenTitle="Use in other projects"
      />
    );
  }
  return <SecretProjectsView client={client} projectId={projectId} secretId={secretId} />;
}

export function SecretProjectsView({
  client,
  projectId,
  secretId,
}: {
  client: VerityClient;
  projectId: string;
  secretId: string;
}) {
  const { list, setList, projects, error, setError, load } = useSafeSecretList(client, projectId);
  const [busy, setBusy] = useState<string | null>(null);
  const secret = list?.secrets.find((candidate) => candidate.id === secretId);
  if (list !== null && (secret === undefined || secret.sharedFrom !== undefined)) {
    return (
      <SettingsMessage
        title="Secret not found"
        subtitle="It was deleted or is managed in another project."
        screenTitle="Use in other projects"
      />
    );
  }
  const sharedWith = secret?.sharedWith ?? [];
  const candidates = projects.filter(
    (project) =>
      project.id !== projectId &&
      (project.viewer?.canManage === true || sharedWith.includes(project.id)),
  );

  const toggle = async (targetId: string, on: boolean) => {
    if (secret === undefined || list === null) return;
    setBusy(targetId);
    setError(undefined);
    try {
      let next = sharedWith.filter((id) => id !== targetId);
      if (on) next = (await client.safeSecrets.share(projectId, secret.id, targetId)).sharedWith;
      else await client.safeSecrets.unshare(projectId, secret.id, targetId);
      setList({
        ...list,
        secrets: list.secrets.map((candidate) =>
          candidate.id === secret.id ? { ...candidate, sharedWith: next } : candidate,
        ),
      });
    } catch (caught) {
      setError(safeSecretErrorMessage(caught, 'Could not change the projects'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsScaffold
      title="Use in other projects"
      detail
      state={{ error, saving: busy !== null }}
      onRetry={load}
    >
      <SettingsGroup
        title={secret?.name ?? 'Secret'}
        description={`Projects where you can manage are listed. There, the same rule applies: ${
          secret === undefined ? '' : secretUsageText(secret)
        }. Turning a project off ends the approvals given for the secret there.`}
      >
        <SettingsListPanel>
          {candidates.length === 0 ? (
            <Row
              leading={{ icon: 'folder' }}
              title={list === null ? 'Loading…' : 'No other projects you manage'}
            />
          ) : (
            candidates.map((project) => (
              <SettingsToggleRow
                key={project.id}
                label={projectTitle(project)}
                value={sharedWith.includes(project.id)}
                // Ending a share needs Manage here only; starting one needs it there too.
                disabled={
                  busy !== null ||
                  secret === undefined ||
                  (!sharedWith.includes(project.id) && project.viewer?.canManage !== true)
                }
                onValueChange={(on) => void toggle(project.id, on)}
              />
            ))
          )}
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}
