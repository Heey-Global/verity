import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { HomeTabBar } from '../../components/home/HomeTabBar';
import {
  Button,
  Card,
  CardHead,
  Group,
  Row,
  SectionHeader,
  StatusTag,
  Text,
} from '../../components/ui';
import { ignore } from './parts';

/** Home once after the update that starts blocking local devices. */
export default function AfterUpdate() {
  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.content}>
        <SectionHeader title="Needs you · 1" flush />
        <Card stacked>
          <CardHead
            title="Local network now needs approval"
            subtitle="Changed with the last server update"
            trailing={<StatusTag intent="optional" label="New" />}
          />
          <Text variant="bodySmall" tone="muted">
            Sandboxes can no longer reach your NAS or other devices on your network or VPN on their
            own. When a session needs one, Verity asks you first. Internet access and connected
            network shares work as before.
          </Text>
          <View style={styles.actions}>
            <Button size="small" variant="secondary" label="Got it" onPress={ignore} />
          </View>
        </Card>
        <SectionHeader title="Projects" flush />
        <Group>
          <Row
            title="Shop App"
            subtitle="Sandbox running"
            leading={{ icon: 'lock', intent: 'ready' }}
            navigates
            onPress={ignore}
          />
          <Row
            title="Website"
            subtitle="Sandbox running"
            leading={{ icon: 'lock', intent: 'ready' }}
            navigates
            onPress={ignore}
          />
        </Group>
      </ScrollView>
      <HomeTabBar tab="home" onChange={ignore} count={1} bottomInset={0} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.lg, gap: theme.spacing.md },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
}));
