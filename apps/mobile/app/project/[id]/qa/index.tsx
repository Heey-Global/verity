import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';

import { ProjectQAView } from '../../../../components/project/ProjectQAView';
import { SettingsMessage } from '../../../../components/settings/SettingsChrome';
import { createVerityClient } from '../../../../lib/client';
import { projectIdParam } from '../../../../lib/useProjectDetail';

/**
 * A project's QA role (docs/ci-supervision.md) as one page: what QA does now,
 * what waits for you and what QA did. Chat opens QA's own session.
 */
export default function ProjectQAScreen() {
  const { id } = useLocalSearchParams<{ id: string | string[] }>();
  const projectId = projectIdParam(id);
  const client = useMemo(() => createVerityClient(), []);
  if (!client || projectId.length === 0) return <Unavailable />;
  return (
    <ProjectQAView
      client={client}
      projectId={projectId}
      header={(name) => <Stack.Screen options={{ title: `QA · ${name}` }} />}
      onOpenIssue={(issue) =>
        router.push({ pathname: '/project/[id]/qa/[issue]', params: { id: projectId, issue } })
      }
      onOpenMetric={(metric) =>
        router.push({
          pathname: '/project/[id]/qa/metric/[metric]',
          params: { id: projectId, metric },
        })
      }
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
      screenTitle="QA"
    />
  );
}
