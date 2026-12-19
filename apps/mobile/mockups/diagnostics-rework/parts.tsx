import type { ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
  SettingsListPanel,
  SettingsNavRow,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import type { IconName } from '../../components/Icon';
import { Button, Card, CardHero, Group, Row, StatusDot, Text } from '../../components/ui';

export const ignore = () => undefined;

export function Fill({ children }: { children: ReactNode }) {
  return <View style={styles.root}>{children}</View>;
}

export function Body({ children }: { children: ReactNode }) {
  return <View style={styles.body}>{children}</View>;
}

export const value = (text: string) => <Text variant="bodySmall">{text}</Text>;

export interface Connection {
  ok: boolean;
  icon: IconName;
  title: string;
  detail: string;
  /** Each stop on the way, shown only when the test failed. */
  hops?: readonly { title: string; ok: boolean }[];
}

export const CONNECTED: Connection = {
  ok: true,
  icon: 'wifi',
  title: 'Verity is reachable',
  detail: 'Checked at 07:41',
};

function ConnectionCard({ connection }: { connection: Connection }) {
  return (
    <Card stacked divided>
      <CardHero
        icon={connection.icon}
        tone={connection.ok ? 'ready' : 'neutral'}
        title={connection.title}
        detail={connection.detail}
      />
      {connection.hops !== undefined ? (
        <Group>
          {connection.hops.map((hop) => (
            <Row
              key={hop.title}
              title={hop.title}
              trailing={
                <StatusDot
                  intent={hop.ok ? 'ready' : 'needsSetup'}
                  label={hop.ok ? 'OK' : 'No answer'}
                />
              }
            />
          ))}
        </Group>
      ) : null}
      <Button
        label="Check again"
        icon="refresh-cw"
        variant={connection.ok ? 'secondary' : 'primary'}
        onPress={ignore}
        fullWidth
      />
    </Card>
  );
}

/** While Verity watches for a problem that only shows up now and then. */
function WatchingCard({ until }: { until: string }) {
  return (
    <Card stacked divided>
      <CardHero
        icon="eye"
        tone="neutral"
        title="Verity is watching"
        detail={`Keep working until the problem shows up. Stops by itself at ${until}.`}
      />
      <View style={styles.actions}>
        <Button label="It happened – create report" onPress={ignore} fullWidth />
        <Button label="Cancel" variant="text" onPress={ignore} fullWidth />
      </View>
    </Card>
  );
}

/**
 * Settings › Diagnostics. The question a person brings is "does Verity work?",
 * so the answer comes first; the way to get help is one row below it.
 */
export function DiagnosticsPage({
  connection = CONNECTED,
  watching,
}: {
  connection?: Connection;
  /** When watching ends by itself. */
  watching?: string;
}) {
  return (
    <SettingsScaffold title="Diagnostics" detail state={{ error: undefined, saving: false }}>
      {watching !== undefined ? <WatchingCard until={watching} /> : null}
      <ConnectionCard connection={connection} />
      {watching === undefined ? (
        <SettingsListPanel>
          <SettingsNavRow icon="message-square" title="Something isn't working" onPress={ignore} />
        </SettingsListPanel>
      ) : null}
    </SettingsScaffold>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.background },
  body: { gap: theme.spacing.md, paddingBottom: theme.spacing.md },
  actions: { gap: theme.spacing.xs },
}));
