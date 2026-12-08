import { useUnistyles } from 'react-native-unistyles';

import { CodeHostIcon } from '../../components/CodeHostIcon';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { ignore } from './parts';

/**
 * Project settings (app/project/[id]/settings/index.tsx) with one new row,
 * Secrets, in Connectors. Shown to members with Code, like Doppler today.
 */
export default function ProjectSettingsMockup() {
  const { theme } = useUnistyles();
  return (
    <SettingsScaffold title="Project settings" state={{ error: undefined, saving: false }}>
      <SettingsGroup title="Team">
        <SettingsListPanel>
          <SettingsNavRow
            icon="users"
            title="Team"
            subtitle="Members and invitations"
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup title="Connectors">
        <SettingsListPanel>
          <SettingsNavRow
            icon={{ element: <CodeHostIcon provider="github" color={theme.colors.action} /> }}
            title="GitHub repository"
            subtitle="acme/shop"
            onPress={ignore}
          />
          <SettingsNavRow
            icon="key"
            title="Secrets"
            subtitle="Keys and tokens your agents can use"
            value="4"
            onPress={ignore}
          />
          <SettingsNavRow
            icon="folder"
            title="Google Drive"
            subtitle="Choose the project folders"
            status={{ intent: 'optional', label: 'Not selected' }}
            onPress={ignore}
          />
          <SettingsNavRow
            icon="plus"
            title="Add connection"
            subtitle="Discover services in Connectors"
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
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
    </SettingsScaffold>
  );
}
