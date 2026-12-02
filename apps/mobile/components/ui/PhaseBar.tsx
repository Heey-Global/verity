import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from './Text';

/**
 * Where something stands among a fixed run of phases (docs/design-system.md §
 * 5.5d): one thin segment per phase with its name below, the phases passed
 * `textMuted`, the current one `action`, the ones ahead a `border` line and
 * faint text. It is a state, never an action, and fills the width it is given.
 */
export function PhaseBar({
  phases,
  current,
  testID,
}: {
  phases: readonly string[];
  /** Index into `phases`; outside the range nothing is current. */
  current: number;
  testID?: string;
}) {
  const name = phases[current];
  return (
    <View
      style={styles.phases}
      accessible
      accessibilityLabel={
        name ? `Phase ${String(current + 1)} of ${String(phases.length)}: ${name}` : undefined
      }
      testID={testID}
    >
      {phases.map((phase, index) => (
        <View key={phase} style={styles.phase}>
          <View
            style={[
              styles.bar,
              index < current ? styles.done : null,
              index === current ? styles.current : null,
            ]}
          />
          <Text variant="footnote" tone={index === current ? 'default' : 'faint'} numberOfLines={1}>
            {phase}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  phases: { flexGrow: 1, flexBasis: '100%', flexDirection: 'row', gap: theme.spacing.xs },
  phase: { flex: 1, gap: theme.spacing.xs },
  bar: { height: 2, borderRadius: theme.radius.pill, backgroundColor: theme.colors.border },
  done: { backgroundColor: theme.colors.textMuted },
  current: { backgroundColor: theme.colors.action },
}));
