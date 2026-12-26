import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SettingsGroup, SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Card, CardHero, Row, StatusTag } from '../../components/ui';
import { ignore } from './parts';

/**
 * SandboxCard on a server whose host could not take the block. Its hero always
 * reads "Protected" today; here it names what is open instead.
 */
export default function SandboxWarning() {
  return (
    <SettingsScaffold title="Sandbox" detail>
      <SettingsGroup title="Shop App">
        <Card stacked divided>
          <CardHero
            icon="lock"
            tone="neutral"
            title="Local network is open"
            detail="Agents work in here. They cannot reach other projects, but they can reach devices on your local network without asking."
            status={<StatusTag intent="ready" label="Running" tag />}
          />
          <Row
            title="Local network block missing"
            subtitle="Could not be set up on this server"
            leading={{ dot: 'needsSetup' }}
            navigates
            onPress={ignore}
          />
          <View style={styles.actions}>
            <View style={styles.grow}>
              <Button label="Pause" icon="pause" variant="secondary" fullWidth onPress={ignore} />
            </View>
            <View style={styles.grow}>
              <Button
                label="Rebuild"
                icon="refresh-cw"
                variant="secondary"
                fullWidth
                onPress={ignore}
              />
            </View>
          </View>
        </Card>
      </SettingsGroup>
    </SettingsScaffold>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: 'row', gap: theme.spacing.md },
  grow: { flex: 1, minWidth: 0 },
}));
