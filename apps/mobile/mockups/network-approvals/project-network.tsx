import { ProjectDestinations } from '../../components/settings/ProjectDestinations';
import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { projectId, sampleClient, settingsPolicy } from './parts';

const client = sampleClient(settingsPolicy);

export default function ProjectNetwork() {
  return (
    <SettingsScaffold title="Network" detail>
      <ProjectDestinations
        showActivity
        client={client}
        projectId={projectId}
        canDecide
        canReadGlobalLogs
      />
    </SettingsScaffold>
  );
}
