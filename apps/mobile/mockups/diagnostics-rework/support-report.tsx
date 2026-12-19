import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SettingsGroup, SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Card, CardHero, Group, Row, Text } from '../../components/ui';
import { Fill, ignore } from './parts';

/** The report before it leaves the phone: what is in it, then send. */
export default function SupportReportMockup() {
  return (
    <Fill>
      <SettingsScaffold
        title="Your report"
        detail
        state={{ error: undefined, saving: false }}
        footer={
          <View style={styles.footer}>
            <Button label="Share via…" icon="share" onPress={ignore} fullWidth />
            <Button
              label="Discuss with Verity"
              icon="message-circle"
              variant="secondary"
              onPress={ignore}
              fullWidth
            />
          </View>
        }
      >
        <Card stacked>
          <CardHero
            icon="file-text"
            title="Report ready"
            detail="Nothing is sent until you choose."
          />
        </Card>
        <SettingsGroup title="What's in it">
          <Group>
            <Row leading={{ icon: 'smartphone' }} title="App" subtitle="1.102.4 on iOS 26.1" />
            <Row leading={{ icon: 'wifi' }} title="Connection" subtitle="Server did not answer" />
            <Row leading={{ icon: 'eye' }} title="Watched" subtitle="18 minutes" />
            <Row
              leading={{ icon: 'alert-triangle' }}
              title="App error"
              subtitle="Yesterday, 18:02"
            />
            <Row leading={{ icon: 'server' }} title="Server" subtitle="Version 4.132.1" />
          </Group>
          <Text variant="footnote" tone="muted">
            No messages, files or passwords.
          </Text>
          <Button label="Show full report" variant="text" onPress={ignore} />
        </SettingsGroup>
      </SettingsScaffold>
    </Fill>
  );
}

const styles = StyleSheet.create((theme) => ({
  footer: { gap: theme.spacing.sm },
}));
