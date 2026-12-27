import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type {
  ProgressDetail,
  ProgressItem,
  ProgressPhase,
  ProgressPhaseState,
} from '@verity/mobile';
import { Icon, type IconName } from '../Icon';
import { Text } from '../ui/Text';
import { tint } from '../ui/tint';

type Colors = ReturnType<typeof useUnistyles>['theme']['colors'];

/** The status chip follows the lane: running magenta, finished green, failed red. */
function stateColor(state: ProgressPhaseState, c: Colors): string {
  switch (state) {
    case 'active':
    case 'also-running':
      return c.signature;
    case 'done':
    case 'earlier-done':
      return c.success;
    case 'failed':
    case 'earlier-failed':
      return c.attention;
    default:
      return c.textMuted;
  }
}

const ITEM_ICON: Record<ProgressItem['state'], { icon: IconName; color: keyof Colors }> = {
  done: { icon: 'check-circle', color: 'success' },
  running: { icon: 'loader', color: 'signature' },
  failed: { icon: 'x-circle', color: 'attention' },
  open: { icon: 'circle', color: 'textMuted' },
};

/**
 * The selected step of the unfolded progress bar: its status, the agent's tasks,
 * label/value facts and one link to the code host (docs/session-progress.md).
 */
export function SessionProgressDetails({
  phase,
  detail,
  onOpenLink,
}: {
  phase: ProgressPhase;
  detail: ProgressDetail;
  onOpenLink(url: string): void;
}) {
  const { theme } = useUnistyles();
  const color = stateColor(phase.state, theme.colors);
  const { link } = detail;
  return (
    <View style={styles.details} testID="progress-details">
      <View style={styles.head}>
        <Text variant="row">{phase.label}</Text>
        <View style={[styles.status, { backgroundColor: tint(color, 'fill') }]}>
          <Text variant="footnote" style={[styles.strong, { color }]} numberOfLines={1}>
            {detail.status}
          </Text>
        </View>
      </View>
      {detail.items.length > 0 ? (
        <View style={styles.items}>
          {detail.items.map((item, index) => {
            const { icon, color: itemColor } = ITEM_ICON[item.state];
            return (
              <View key={`${String(index)}:${item.label}`} style={styles.item}>
                <Icon name={icon} size={14} color={theme.colors[itemColor]} />
                <Text
                  variant="bodySmall"
                  tone={item.state === 'open' ? 'muted' : undefined}
                  numberOfLines={2}
                  style={styles.flex}
                >
                  {item.label}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}
      {detail.facts.map((fact) => (
        <View key={fact.label} style={styles.fact}>
          <Text variant="footnote" tone="muted" style={styles.factLabel}>
            {fact.label}
          </Text>
          <Text variant="bodySmall" numberOfLines={2} style={styles.flex}>
            {fact.value}
          </Text>
        </View>
      ))}
      {link ? (
        <Pressable
          onPress={() => onOpenLink(link.url)}
          accessibilityRole="link"
          accessibilityLabel={link.label}
          hitSlop={8}
          style={styles.link}
        >
          <Icon name="external-link" size={13} color={theme.colors.action} />
          <Text variant="footnote" tone="action" style={styles.strong}>
            {link.label}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  flex: { flex: 1 },
  strong: { fontFamily: theme.fonts.bold },
  details: {
    gap: theme.spacing.md,
    paddingVertical: theme.spacing.md,
    paddingHorizontal: theme.spacing.xs,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  status: {
    flexShrink: 1,
    paddingHorizontal: theme.spacing.sm,
    paddingVertical: theme.spacing.xxs,
    borderRadius: theme.radius.tag,
  },
  items: { gap: theme.spacing.sm },
  item: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  fact: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing.md },
  factLabel: { width: 64, paddingTop: theme.spacing.xxs },
  link: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xs },
}));
