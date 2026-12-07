import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SecretApprovalCard } from '../../components/SecretApprovalCard';
import { ignore } from './parts';

export default function CommandApprovalMockup() {
  return (
    <View style={styles.page}>
      <SecretApprovalCard
        request={{
          tool: 'verity_secret_run',
          input: {
            command: ['npm', 'run', 'dev'],
            secrets: [{ secretAlias: 'ATTENDEE_API_KEY', env: 'ATTENDEE_API_KEY' }],
          },
          secretSource: { project: '', config: '', builtin: true },
        }}
        actions={{ allow: ignore, deny: ignore, deciding: false, disabled: false }}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, padding: theme.spacing.lg, justifyContent: 'flex-end' },
}));
