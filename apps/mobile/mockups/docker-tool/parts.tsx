import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ToolApprovalCard } from '../../components/ToolApprovalCard';

const ignore = (): void => undefined;

/** A `verity_docker` request exactly as the server sends it, on the card a session shows. */
export function PinnedApproval({ input }: { input: Record<string, unknown> }) {
  return (
    <View style={styles.page}>
      <ToolApprovalCard
        request={{ tool: 'verity_docker', input }}
        actions={{ allow: ignore, deny: ignore, deciding: false, disabled: false }}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Pinned above the composer, as in a session.
  page: { flex: 1, padding: theme.spacing.lg, justifyContent: 'flex-end' },
}));
