import { Text } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

/**
 * A group heading, always in the grey `Label` style (docs/design-system.md § 3).
 * There is deliberately no pink variant: a section heading is structure, and the
 * signature color stays reserved for brand moments. It is a real heading, so
 * VoiceOver can jump between sections.
 */
export function SectionHeader({
  title,
  flush = false,
}: {
  title: string;
  /** Without the outer margin, for a heading that shares a row with an action. */
  flush?: boolean;
}) {
  return (
    <Text style={[flush ? null : styles.base, styles.label]} accessibilityRole="header">
      {title}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  base: { marginTop: theme.spacing.md, marginHorizontal: theme.spacing.xxs },
  label: { ...theme.typography.label, color: theme.colors.textMuted },
}));
