import type { ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '../Icon';
import { tint } from './tint';

/** One end of an approval: what is handed over, or where it goes. */
export interface ApprovalFlowNode {
  icon: IconName;
  /** The subject, set in full so a long name wraps instead of ending in "…". */
  title: ReactNode;
  detail?: ReactNode;
}

/**
 * The "from → to" panel of an approval card: a secret into a request, a sandbox
 * out to a host. Stacked rather than side by side, so a long alias or host wraps
 * over the full width — the operator approves what they can read. Every approval
 * card draws it the same way, so the subject of a decision is always in the same
 * place.
 */
export function ApprovalFlow({ from, to }: { from: ApprovalFlowNode; to: ApprovalFlowNode }) {
  const { theme } = useUnistyles();
  const node = ({ icon, title, detail }: ApprovalFlowNode) => (
    <View style={styles.node}>
      <View style={styles.tile}>
        <Icon name={icon} size={16} color={theme.colors.textMuted} />
      </View>
      <View style={styles.text}>
        {title}
        {detail}
      </View>
    </View>
  );
  return (
    <View style={styles.flow}>
      {node(from)}
      <View style={styles.connector}>
        <Icon name="arrow-down" size={14} color={theme.colors.textMuted} />
      </View>
      {node(to)}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  flow: {
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
  },
  node: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing.md },
  // Neutral icon tile of the design system (§ 5.2 row anatomy): 32, radius 10, 6 % tint.
  tile: {
    width: 32,
    height: 32,
    borderRadius: theme.radius.tile,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: tint(theme.colors.text, 'neutral'),
  },
  // Centred under the tiles so the arrow reads as the link between both rows.
  connector: { width: 32, alignItems: 'center', paddingVertical: theme.spacing.xxs },
  // Wrapped text starts level with the tile's centre line on a single line.
  text: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing.xxs,
    paddingTop: theme.spacing.xs + theme.spacing.xxs,
  },
}));
