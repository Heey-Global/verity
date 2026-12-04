import { Pressable, ScrollView, Text, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '../Icon';
import { tint } from './tint';

/**
 * A single-choice row of filter chips above a list. The selected chip is a
 * tonal `action` fill, like the primary button; the others are bordered and
 * muted. Rows scroll sideways by default; wrap keeps all options visible.
 *
 * An option with an `icon` shows only the symbol, for a category whose symbol
 * is unmistakable (the favorites star); its `label` becomes the spoken name.
 *
 * `fill` shares the width evenly between the chips, for a short fixed set of
 * levels to choose from (no access, read only, read & write) rather than a
 * list filter; the chips then also read as a radio group.
 */
export function FilterChips<T extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  wrap = false,
  compact = false,
  fill = false,
  disabled = false,
}: {
  options: readonly { value: T; label: string; icon?: IconName }[];
  value: T;
  onChange: (value: T) => void;
  accessibilityLabel: string;
  /** Keep every category visible on narrow screens and with enlarged text. */
  wrap?: boolean;
  compact?: boolean;
  /** Equal-width chips across the full row. */
  fill?: boolean;
  disabled?: boolean;
}) {
  const { theme } = useUnistyles();
  const chips = (
    <>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            disabled={disabled}
            accessibilityRole={fill ? 'radio' : 'tab'}
            accessibilityState={fill ? { checked: selected, disabled } : { selected, disabled }}
            {...(option.icon ? { accessibilityLabel: option.label } : {})}
            style={({ pressed }) => [
              styles.chip,
              compact ? styles.compact : null,
              fill ? styles.fillChip : null,
              disabled ? styles.disabled : null,
              option.icon ? styles.iconChip : null,
              selected ? styles.selected : null,
              pressed && !selected ? styles.pressed : null,
            ]}
          >
            {option.icon ? (
              <Icon
                name={option.icon}
                size={16}
                color={selected ? theme.colors.actionLabel : theme.colors.textMuted}
              />
            ) : (
              <Text
                style={[
                  styles.label,
                  compact ? styles.compactLabel : null,
                  fill ? styles.fillLabel : null,
                  selected ? styles.labelSelected : null,
                ]}
              >
                {option.label}
              </Text>
            )}
          </Pressable>
        );
      })}
    </>
  );
  if (fill)
    return (
      <View
        style={[styles.row, styles.fill]}
        accessibilityRole="radiogroup"
        accessibilityLabel={accessibilityLabel}
      >
        {chips}
      </View>
    );
  return wrap ? (
    <View
      style={[styles.row, styles.wrap]}
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
    >
      {chips}
    </View>
  ) : (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
    >
      {chips}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { gap: theme.spacing.sm, paddingVertical: theme.spacing.xxs },
  wrap: { flexDirection: 'row', flexWrap: 'wrap' },
  fill: { flexDirection: 'row', width: '100%' },
  fillChip: { flex: 1, alignItems: 'center', paddingHorizontal: theme.spacing.xs },
  fillLabel: { textAlign: 'center' },
  disabled: { opacity: 0.5 },
  compact: { paddingHorizontal: theme.spacing.sm },
  compactLabel: { ...theme.typography.bodySmall },
  // Square-ish, so a symbol chip reads as one of the set rather than a stray icon.
  iconChip: { minWidth: 36, alignItems: 'center', paddingHorizontal: theme.spacing.sm },
  chip: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md + theme.spacing.xxs,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  selected: {
    borderColor: tint(theme.colors.action, 'border'),
    backgroundColor: tint(theme.colors.action, 'fill'),
  },
  pressed: { backgroundColor: tint(theme.colors.text, 'neutral') },
  label: { ...theme.typography.subtitle, color: theme.colors.textMuted },
  labelSelected: { fontFamily: theme.fonts.bold, color: theme.colors.actionLabel },
}));
