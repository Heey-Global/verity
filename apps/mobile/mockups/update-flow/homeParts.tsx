import { ScrollView, View, useWindowDimensions } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HomeTabBar } from '../../components/home/HomeTabBar';
import {
  Button,
  Card,
  CardHead,
  Group,
  Row,
  SectionHeader,
  Sheet,
  StatusTag,
  Text,
} from '../../components/ui';
import { VerityMark } from '../../components/VerityMark';
const ignore = () => undefined;
interface Attention {
  title: string;
  detail: string;
  action: string;
  /** Red is for failures; an update that only waits stays neutral. */
  intent?: 'needsSetup' | 'optional';
}
const failed: Attention = {
  title: 'Sandbox update failed',
  detail: 'The new image couldn’t be built.',
  action: 'Retry update',
};
export function Home({
  failure = false,
  panel = false,
  attention = failure ? failed : undefined,
  projectStatus = failure ? 'Sandbox update failed' : 'Sandbox running',
}: {
  failure?: boolean;
  panel?: boolean;
  /** The one card a sandbox update may add to “Needs you”. */
  attention?: Attention | undefined;
  /** The project row's line; the only trace of a routine update on Home. */
  projectStatus?: string;
}) {
  const wide = useWindowDimensions().width >= 800;
  const count = attention ? 2 : 1;
  return (
    <View style={styles.root}>
      <View style={styles.desktop}>
        <View style={wide ? styles.sidebar : styles.root}>
          <ScrollView contentContainerStyle={styles.content}>
            <SectionHeader title={`Needs you · ${count}`} flush />
            {attention ? (
              <Card stacked>
                <CardHead
                  title={attention.title}
                  subtitle="K8s"
                  trailing={<StatusTag intent={attention.intent ?? 'needsSetup'} label="Update" />}
                />
                <Text variant="bodySmall" tone="muted">
                  {attention.detail}
                </Text>
                <View style={styles.actions}>
                  <Button
                    size="small"
                    variant="secondary"
                    label={attention.action}
                    onPress={ignore}
                  />
                </View>
              </Card>
            ) : null}
            <Card stacked>
              <CardHead
                title="Plan ready for review"
                subtitle="Website · Improve navigation"
                trailing={<StatusTag intent="optional" label="Plan" />}
              />
              <View style={styles.actions}>
                <Button size="small" variant="secondary" label="Review plan" onPress={ignore} />
              </View>
            </Card>
            <SectionHeader title="In progress · 2" flush />
            <Group>
              <Row
                title="Review cluster permissions"
                subtitle="K8s · Agent working"
                leading={{ icon: 'message-square', quiet: true }}
                active={wide}
                onPress={ignore}
              />
              <Row
                title="Release notes"
                subtitle="Verity · Agent working"
                leading={{ icon: 'message-square', quiet: true }}
                onPress={ignore}
              />
            </Group>
            <SectionHeader title="Projects" flush />
            <Group>
              <Row
                title="K8s"
                subtitle={projectStatus}
                leading={{
                  icon: 'lock',
                  intent: attention ? (attention.intent ?? 'needsSetup') : 'ready',
                }}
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
          <HomeTabBar tab="home" onChange={ignore} count={count} bottomInset={0} />
        </View>
        {wide ? (
          <View style={styles.transcript}>
            <View style={styles.sessionHead}>
              <Text variant="title">Review cluster permissions</Text>
              <Text variant="bodySmall" tone="muted">
                K8s · Agent working
              </Text>
            </View>
            <ScrollView contentContainerStyle={styles.messages}>
              <Card stacked>
                <Text>Check which services still need access to staging.</Text>
              </Card>
              <Text>I’ll compare the service accounts with the roles assigned to them.</Text>
              <Row
                title="Reading deployment manifests"
                leading={{ icon: 'terminal', intent: 'transient' }}
              />
            </ScrollView>
            <View style={styles.composer}>
              <Text tone="faint">Message this agent…</Text>
            </View>
          </View>
        ) : null}
      </View>
      <View style={styles.bubble}>
        <VerityMark size={40} glow={false} />
      </View>
      {panel ? (
        <Sheet visible title="K8s" onClose={ignore}>
          <View style={styles.content}>
            <SectionHeader title="Sandbox" flush />
            <Card stacked>
              <CardHead
                title="Building new version"
                subtitle="Installing dependencies · about 4 min left"
                trailing={<StatusTag label="Running" intent="ready" />}
              />
              <Text variant="bodySmall" tone="muted">
                The update is already in progress. You can keep working.
              </Text>
              <Button label="View update" variant="secondary" onPress={ignore} />
            </Card>
            <SectionHeader title="Sandbox controls" flush />
            <Text variant="bodySmall" tone="muted">
              Pause or Rebuild stops the current build after you confirm. Repair is available when
              the update finishes.
            </Text>
            <View style={styles.actions}>
              {['Pause', 'Repair', 'Rebuild'].map((label) => (
                <Button
                  key={label}
                  size="small"
                  label={label}
                  disabled={label === 'Repair'}
                  variant="secondary"
                  onPress={ignore}
                />
              ))}
            </View>
            <Group>
              <Row
                title="Project settings"
                leading={{ icon: 'settings' }}
                navigates
                onPress={ignore}
              />
            </Group>
          </View>
        </Sheet>
      ) : null}
    </View>
  );
}
const BUBBLE = 52;

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.background },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  content: { padding: theme.spacing.lg, gap: theme.spacing.md },
  knowledge: { paddingTop: theme.spacing.xl },
  clearOfV: { paddingBottom: 96 },
  desktop: { flex: 1, flexDirection: 'row' },
  sidebar: { width: 430, borderRightWidth: 1, borderRightColor: theme.colors.border },
  transcript: { flex: 1 },
  sessionHead: {
    padding: theme.spacing.xl,
    gap: theme.spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  messages: { padding: theme.spacing.xl, gap: theme.spacing.xl },
  composer: {
    margin: theme.spacing.lg,
    padding: theme.spacing.lg,
    gap: theme.spacing.xl,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.card,
    backgroundColor: theme.colors.surfaceAlt,
  },
  composeActions: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md },
  spacer: { flex: 1 },
  bubble: {
    position: 'absolute',
    right: theme.spacing.lg,
    bottom: 96,
    width: BUBBLE,
    height: BUBBLE,
    borderRadius: BUBBLE / 2,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    justifyContent: 'center',
    alignItems: 'center',
    ...theme.elevation.floating,
  },
}));
