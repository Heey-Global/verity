import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';

import { ProjectQAIssueView } from '../../../../components/project/ProjectQAView';
import { SettingsMessage } from '../../../../components/settings/SettingsChrome';
import { createVerityClient } from '../../../../lib/client';
import { projectIdParam } from '../../../../lib/useProjectDetail';

/** One QA issue: why QA stopped, the answers, its timeline and evidence. */
export default function ProjectQAIssueScreen() {
  const params = useLocalSearchParams<{ id: string | string[]; issue: string }>();
  const projectId = projectIdParam(params.id);
  const client = useMemo(() => createVerityClient(), []);
  if (!client || projectId.length === 0) return <Unavailable />;
  return (
    <ProjectQAIssueView
      client={client}
      projectId={projectId}
      issueId={params.issue}
      header={(title) => <Stack.Screen options={{ title }} />}
      onOpenSession={(sessionId) =>
        router.push({ pathname: '/session/[id]', params: { id: sessionId } })
      }
    />
  );
}

function Unavailable() {
  return (
    <SettingsMessage
      title="Project unavailable"
      subtitle="This project could not be opened. Go back and pick it again."
      screenTitle="QA issue"
    />
  );
}
