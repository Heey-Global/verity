import { Stack, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';

import { isQAMetricKey } from '../../../../../components/project/ProjectQAMetrics';
import { ProjectQAMetricView } from '../../../../../components/project/ProjectQAView';
import { SettingsMessage } from '../../../../../components/settings/SettingsChrome';
import { createVerityClient } from '../../../../../lib/client';
import { projectIdParam } from '../../../../../lib/useProjectDetail';

/** One of QA's weekly numbers: eight weeks, where it comes from and how it is counted. */
export default function ProjectQAMetricScreen() {
  const params = useLocalSearchParams<{ id: string | string[]; metric: string }>();
  const projectId = projectIdParam(params.id);
  const client = useMemo(() => createVerityClient(), []);
  if (!client || projectId.length === 0 || !isQAMetricKey(params.metric))
    return (
      <SettingsMessage
        title="Number unavailable"
        subtitle="This number could not be opened. Go back and pick it again."
        screenTitle="QA"
      />
    );
  return (
    <ProjectQAMetricView
      client={client}
      projectId={projectId}
      metric={params.metric}
      header={(title) => <Stack.Screen options={{ title }} />}
    />
  );
}
