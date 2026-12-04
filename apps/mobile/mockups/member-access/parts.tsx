import { useUnistyles } from 'react-native-unistyles';

import { CodeHostIcon } from '../../components/CodeHostIcon';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';

export const ignore = () => undefined;

/**
 * Project settings as a team member sees them, built from the rows of
 * app/project/[id]/settings/index.tsx. Team, Repository, Sandbox and Delete
 * are left out for everyone but managers and administrators; Doppler, the
 * person's own GitHub account and the vulnerability scan need Code.
 */
export function MemberProjectSettings({ code }: { code: boolean }) {
  const { theme } = useUnistyles();
  return (
    <SettingsScaffold title="Project settings" state={{ error: undefined, saving: false }}>
      <SettingsGroup title="Context">
        <SettingsListPanel>
          <SettingsNavRow
            icon="file-text"
            title="Instructions"
            subtitle="Project rules outside the code repository"
            onPress={ignore}
          />
          <SettingsNavRow
            icon="book-open"
            title="Memory"
            subtitle="Review and edit project facts"
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
      <SettingsGroup title="Connectors">
        <SettingsListPanel>
          {code ? (
            <SettingsNavRow
              icon={{ element: <CodeHostIcon provider="github" color={theme.colors.action} /> }}
              title="GitHub account"
              subtitle="Your account for pushes and pull requests"
              status={{ intent: 'optional', label: 'Not connected' }}
              onPress={ignore}
            />
          ) : null}
          {code ? (
            <SettingsNavRow
              icon="key"
              title="Doppler"
              subtitle="Doppler projects and configs this project reads secrets from"
              status={{ intent: 'optional', label: 'verity/prd_ci' }}
              onPress={ignore}
            />
          ) : null}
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
      {code ? (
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
      ) : null}
      <SettingsGroup title="Defaults">
        <SettingsListPanel>
          <SettingsNavRow
            icon="cpu"
            title="Agents"
            subtitle="Your default model"
            value="Automatic"
            onPress={ignore}
          />
          <SettingsNavRow
            icon="layout"
            title="Design"
            subtitle="Mockups before the agent builds"
            value="Required for UI changes"
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}
