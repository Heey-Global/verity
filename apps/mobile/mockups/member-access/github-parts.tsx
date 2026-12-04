import { View } from 'react-native';

import {
  SettingsDisclosure,
  SettingsGroup,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { settingsStyles as styles } from '../../components/settings/settingsStyles';
import { Button, Text } from '../../components/ui';
import { ignore } from './parts';

/**
 * The person's own GitHub account, laid out like the GitHub connection in
 * app/settings/github.tsx: a disclosure with one explaining line and one
 * secondary action. Pushes and pull requests of this person's turns use it.
 */
export function GitHubAccount({ login }: { login?: string }) {
  return (
    <SettingsScaffold title="GitHub account" detail state={{ error: undefined, saving: false }}>
      <SettingsGroup title="Your account">
        <SettingsDisclosure
          title="GitHub account"
          icon="github"
          summary={login !== undefined ? `Connected as @${login}` : 'Not connected'}
          defaultExpanded
        >
          <Text style={styles.reproSubtitle}>
            Pushes and pull requests from your sessions use your own GitHub account, never another
            member&apos;s.
          </Text>
          {login === undefined ? (
            <Text style={styles.reproSubtitle}>
              Connect GitHub to push your changes and open pull requests.
            </Text>
          ) : null}
          <View style={styles.actionRow}>
            <Button
              label={login !== undefined ? 'Disconnect GitHub' : 'Connect GitHub'}
              variant={login !== undefined ? 'destructive' : 'secondary'}
              size="compact"
              onPress={ignore}
            />
          </View>
        </SettingsDisclosure>
      </SettingsGroup>
    </SettingsScaffold>
  );
}
