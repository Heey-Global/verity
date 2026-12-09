import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SecretApprovalCard } from '../../components/SecretApprovalCard';
import { HintBox } from '../../components/ui';
import { ignore } from '../secret-safe/parts';

export default function ApprovalMockup() {
  return (
    <View style={styles.page}>
      <SecretApprovalCard
        request={{
          tool: 'verity_http_request',
          input: {
            secretAlias: 'ATTENDEE_API_KEY',
            url: 'https://events.example.com/v1/attendees',
            method: 'GET',
            auth: { kind: 'static', header: 'Authorization', scheme: 'Bearer' },
          },
          secretSource: { project: '', config: '', builtin: true },
        }}
        pendingDetails={
          <HintBox
            title="Signed on this device"
            message="Face ID signs exactly this request. The Safe runs nothing else with this secret."
          />
        }
        actions={{
          allowLabel: 'Approve with Face ID',
          onceOnly: true,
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
