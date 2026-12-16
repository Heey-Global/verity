import { Children, Fragment, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '../Icon';
import { Text } from './Text';

/** A single surface for the recipient, credentials or package and policy. */
export function ApprovalFacts({ children }: { children: ReactNode }) {
  return (
    <View style={styles.facts}>
      {Children.toArray(children).map((child, index) => (
        <Fragment key={index}>
          {index > 0 && <View style={styles.rule} />}
          {child}
        </Fragment>
      ))}
    </View>
  );
}

export function ApprovalFact({
  icon,
  label,
  detail,
  identifiers = false,
  onPress,
  expanded,
  accessibilityLabel,
}: {
  icon: IconName;
  label: string;
  detail?: string | undefined;
  identifiers?: boolean;
  onPress?: (() => void) | undefined;
  expanded?: boolean;
  accessibilityLabel?: string;
}) {
  const { theme } = useUnistyles();
  const content = (
    <>
      <Icon name={icon} size={16} color={theme.colors.action} />
      <View style={styles.copy}>
        <Text variant={identifiers ? 'footnote' : 'bodySmall'} tone="default" selectable={!onPress}>
          {label}
        </Text>
        {detail ? (
          <Text variant="footnote" tone="muted" selectable={!onPress}>
            {detail}
          </Text>
        ) : null}
      </View>
      {onPress && (
        <Icon
          name={expanded ? 'chevron-up' : 'chevron-down'}
          size={16}
          color={theme.colors.textMuted}
        />
      )}
    </>
  );
  return onPress ? (
    <Pressable
      style={styles.line}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={[label, detail].filter(Boolean).join('. ')}
      accessibilityState={{ expanded: expanded ?? false }}
      onPress={onPress}
    >
      {content}
    </Pressable>
  ) : (
    <View style={styles.line}>{content}</View>
  );
}
const styles = StyleSheet.create((theme) => ({
  line: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  facts: {
    gap: theme.spacing.md,
    padding: theme.spacing.md,
    backgroundColor: theme.colors.surfaceAlt,
    borderRadius: theme.radius.md,
  },
  copy: { flex: 1, gap: theme.spacing.xs },
  rule: { height: 1, backgroundColor: theme.colors.border, marginLeft: theme.spacing.xl },
}));
