import type { VerityClient } from '@verity/mobile';
import { useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';

import { ProjectDestinations } from '../../../../components/settings/ProjectDestinations';
import { SettingsMessage, SettingsScaffold } from '../../../../components/settings/SettingsChrome';
import { createVerityClient } from '../../../../lib/client';
import { projectAccess } from '../../../../lib/projectAccess';
import { projectIdParam, useProjectDetail } from '../../../../lib/useProjectDetail';

export default function ProjectNetworkScreen() {
  const { id } = useLocalSearchParams<{ id: string | string[] }>();
  const projectId = projectIdParam(id);
  const client = useMemo(() => createVerityClient(), []);
  return client && projectId ? (
    <ProjectNetworkView key={projectId} client={client} projectId={projectId} />
  ) : (
    <SettingsMessage title="Project unavailable" screenTitle="Network" />
  );
}

function ProjectNetworkView({ client, projectId }: { client: VerityClient; projectId: string }) {
  const { detail, loading, error, load } = useProjectDetail(client, projectId);
  if (!detail) {
    return (
      <SettingsMessage
        title={loading ? 'Loading project…' : "Couldn't load project"}
        subtitle={error ?? (loading ? 'Reading project settings' : 'Unknown error')}
        screenTitle="Network"
        {...(loading ? {} : { onRetry: () => void load() })}
      />
    );
  }
  const access = projectAccess(detail.viewer);
  return (
    <SettingsScaffold
      title="Network"
      detail
      state={{ error, saving: false }}
      onRetry={() => load()}
    >
      <ProjectDestinations
        showActivity
        client={client}
        projectId={projectId}
        canDecide={access.manage}
        canReadGlobalLogs={access.administrator}
      />
    </SettingsScaffold>
  );
}
