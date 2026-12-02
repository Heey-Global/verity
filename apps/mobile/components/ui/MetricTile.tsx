import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Card } from './Card';
import { StatusDot } from './Status';
import { Text } from './Text';
import { tint } from './tint';
import { WeekLine } from './WeekLine';

/**
 * One measured number of a week (docs/design-system.md § 5.5e): its name in
 * `Label`, the value in `Display`, what it stands on in `Footnote`, the change
 * against last week as a status dot and the recent weeks as a `WeekLine`.
 * Pressing it opens the number's own page.
 */
export function MetricTile({
  label,
  value,
  basis,
  change,
  better,
  weeks,
  onPress,
  testID,
}: {
  label: string;
  value: string;
  /** What the value stands on: "Median of 48 PR revisions". */
  basis: string;
  /** The change against last week in words, or why there is none. */
  change?: string;
  /** Whether the change is an improvement; undefined states it without a verdict. */
  better?: boolean;
  /** Recent weekly values, oldest first; null is a week without data. */
  weeks?: readonly (number | null)[];
  onPress?: () => void;
  testID?: string;
}) {
  const content = (
    <Card stacked>
      <Text variant="label">{label}</Text>
      <Text variant="display">{value}</Text>
      <Text variant="footnote">{basis}</Text>
      {change ? (
        <StatusDot
          intent={better === undefined ? 'unknown' : better ? 'ready' : 'needsSetup'}
          label={change}
        />
      ) : null}
      {weeks ? <WeekLine weeks={weeks} accessibilityLabel={`${label}, recent weeks`} /> : null}
    </Card>
  );
  if (!onPress)
    return (
      <View style={styles.tile} testID={testID}>
        {content}
      </View>
    );
  return (
    <Pressable
      style={styles.tile}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[label, value, basis, change].filter(Boolean).join(', ')}
      testID={testID}
    >
      {({ pressed }) => (
        <>
          {content}
          {pressed ? <View style={styles.pressed} pointerEvents="none" /> : null}
        </>
      )}
    </Pressable>
  );
}

/** Tiles side by side, wrapping: as many as fit at 150 points each, two on a phone. */
export function MetricTiles({ children }: { children: ReactNode }) {
  return <View style={styles.tiles}>{children}</View>;
}

/** A share of a whole as one thin bar, in a row's `answers` slot. */
export function ShareBar({ percent }: { percent: number }) {
  const width: `${number}%` = `${Math.min(100, Math.max(0, percent))}%`;
  return (
    <View style={styles.track}>
      <View style={[styles.fill, { width }]} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  tile: { flexGrow: 1, flexBasis: 150 },
  pressed: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: theme.radius.card,
    backgroundColor: tint(theme.colors.text, 'neutral'),
  },
  track: {
    flexGrow: 1,
    flexBasis: '100%',
    height: 4,
    borderRadius: theme.radius.pill,
    backgroundColor: tint(theme.colors.text, 'neutral'),
    overflow: 'hidden',
  },
  fill: { height: '100%', backgroundColor: theme.colors.textMuted },
}));
