import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SecretApprovalCard } from '../../components/SecretApprovalCard';
import { HintBox } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

export default function CommandApprovalMockup() {
  return (
    <View style={styles.page}>
      <SecretApprovalCard
        request={{
          tool: 'verity_secret_run',
          input: {
            command: ['npm', 'run', 'sync-attendees'],
            secrets: [{ secretAlias: 'ATTENDEE_API_KEY', env: 'ATTENDEE_API_KEY' }],
          },
          secretSource: { project: '', config: '', builtin: true },
        }}
        pendingDetails={
          <HintBox
            title="Signed on this device"
            message="Approve one command run for up to 1 hour."
          />
        }
        actions={{
          onceOnly: true,
          allowLabel: 'Approve with Face ID',
          allow: ignore,
          deny: ignore,
          deciding: false,
          disabled: false,
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, padding: theme.spacing.lg, justifyContent: 'flex-end' },
}));
