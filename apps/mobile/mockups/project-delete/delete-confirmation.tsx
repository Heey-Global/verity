import { Text, View } from 'react-native';
import {
  SettingsGroup,
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { settingsStyles as styles } from '../../components/settings/settingsStyles';
import { Button, ConfirmSheet } from '../../components/ui';

const ignore = () => undefined;

/**
 * Project settings, end of the page, with the delete confirmation open: the
 * app's confirmation sheet with a warning badge, and one short sentence on
 * what is permanently deleted.
 */
export default function DeleteConfirmationMockup() {
  return (
    <>
      <SettingsScaffold title="Shop" detail>
        <SettingsGroup title="Defaults">
          <SettingsListPanel>
            <SettingsNavRow
              icon="cpu"
              title="Agents"
              subtitle="Claude and Codex"
              value="Automatic"
              onPress={ignore}
            />
            <SettingsNavRow
              icon="layout"
              title="Design"
              subtitle="Mockups before the agent builds"
              value="Required"
              onPress={ignore}
            />
          </SettingsListPanel>
        </SettingsGroup>
        <View style={styles.settingsGroup}>
          <View style={styles.selfStart}>
            <Button label="Delete project" variant="destructive" onPress={ignore} />
          </View>
          <Text style={styles.footnote}>Permanently deletes everything in this project.</Text>
        </View>
      </SettingsScaffold>
      <ConfirmSheet
        visible
        title="Delete Shop?"
        icon="alert-triangle"
        message="Sessions, knowledge, secrets and settings are permanently deleted."
        confirmLabel="Delete"
        destructive
        onConfirm={ignore}
        onCancel={ignore}
      />
    </>
  );
}
