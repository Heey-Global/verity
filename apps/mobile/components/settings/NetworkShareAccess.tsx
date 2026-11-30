// What people's agents may do in a network share folder: one row per person
// (or, when inviting, per folder) with the same three levels everywhere, and
// the explanation of those levels. Shared by the folder settings and the
// invitation so both read alike.
import type { NetworkShareAccessMode } from '@verity/mobile';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { IconName } from '../Icon';
import { FilterChips, Row, Text } from '../ui';

export const NETWORK_SHARE_ACCESS_LABELS: Record<NetworkShareAccessMode, string> = {
  none: 'No access',
  'read-only': 'Read only',
  'read-write': 'Read & write',
};

const LEVELS = (['none', 'read-only', 'read-write'] as const).map((value) => ({
  value,
  label: NETWORK_SHARE_ACCESS_LABELS[value],
}));

/** One person's or one folder's level, chosen from the three chips under its name. */
export function NetworkShareAccessRow({
  title,
  subtitle,
  icon,
  value,
  disabled,
  onChange,
}: {
  title: string;
  subtitle?: string | undefined;
  icon: IconName;
  value: NetworkShareAccessMode;
  disabled?: boolean;
  onChange: (value: NetworkShareAccessMode) => void;
}) {
  return (
    <Row
      title={title}
      subtitle={subtitle}
      leading={{ icon }}
      answers={
        <FilterChips
          options={LEVELS}
          value={value}
          onChange={onChange}
          accessibilityLabel={`Access for ${title}`}
          fill
          compact
          disabled={disabled}
        />
      }
    />
  );
}

/** What the levels let agents do; changing what exists always asks first. */
export function NetworkShareLevelsExplained() {
  return (
    <View style={styles.stack}>
      <Text variant="bodySmall" tone="muted">
        Read only: agents look through folders and read files.
      </Text>
      <Text variant="bodySmall" tone="muted">
        Read & write: agents also add new files and folders on their own. Before they replace,
        rename, move or delete anything, they ask in the chat.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: theme.spacing.xs },
}));
