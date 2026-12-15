import { type ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '../Icon';
import { Text } from './Text';
import { tint } from './tint';

/**
 * The head of a sectioned card that is the whole page's subject
 * (docs/design-system.md § 5.2): an icon badge, what it is in one word, one
 * sentence about it and its state, centered. A page has at most one; every
 * other card keeps `CardHead`.
 */
export function CardHero({
  icon,
  tone = 'ready',
  title,
  detail,
  status,
  testID,
}: {
  icon: IconName;
  /** `ready` draws the badge in `success`; `neutral` for a subject that is not
   *  in that state right now, so the badge never claims more than the status. */
  tone?: 'ready' | 'neutral';
  title: string;
  detail: string;
  /** A `StatusTag`: the subject's current state as a word. */
  status?: ReactNode;
  testID?: string;
}) {
  const { theme } = useUnistyles();
  const color = tone === 'ready' ? theme.colors.success : theme.colors.textMuted;
  return (
    <View style={styles.hero} testID={testID} accessibilityValue={{ text: tone }}>
      <View style={[styles.badge, { backgroundColor: tint(color, 'neutral') }]}>
        <Icon name={icon} size={28} color={color} />
      </View>
      <Text variant="title" accessibilityRole="header">
        {title}
      </Text>
      <Text variant="bodySmall" tone="muted" style={styles.center}>
        {detail}
      </Text>
      {status}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  hero: { alignItems: 'center', gap: theme.spacing.sm, paddingVertical: theme.spacing.md },
  badge: {
    width: 64,
    height: 64,
    borderRadius: theme.radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: { textAlign: 'center' },
}));
