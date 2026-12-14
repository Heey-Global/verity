import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { ignore } from './parts';

export default function ProjectSettings() {
  return (
    <SettingsScaffold title="Project settings" detail>
      <SettingsGroup title="Security">
        <SettingsListPanel>
          <SettingsNavRow
            icon="shield"
            title="Vulnerability scan"
            subtitle="Main branch and session findings"
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup title="Sandbox">
        <SettingsListPanel>
          <SettingsNavRow
            icon="server"
            title="Sandbox"
            subtitle="Isolated container, updates, rebuild"
            status={{ intent: 'ready', label: 'Running' }}
            onPress={ignore}
          />
          <SettingsNavRow
            icon="shield"
            title="Network"
            subtitle="Hosts this project can reach"
            status={{ intent: 'action', label: '1 request' }}
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup title="Defaults">
        <SettingsListPanel>
          <SettingsNavRow
            icon="cpu"
            title="Agents"
            subtitle="Your default model"
            value="Automatic"
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}
