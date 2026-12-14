import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SecretApprovalCard } from '../../components/SecretApprovalCard';
import { ignore } from './parts';

export default function ApprovalMockup() {
  return <HttpApproval />;
}

export function DopplerApprovalMockup() {
  return <HttpApproval doppler />;
}

function HttpApproval({ doppler = false }: { doppler?: boolean }) {
  return (
    <View style={styles.page}>
      <SecretApprovalCard
        request={{
          tool: 'verity_http_request',
          input: {
            secretAlias: 'ATTENDEE_API_KEY',
            url: 'https://events.example.com/v1/attendees',
            auth: { header: 'Authorization', scheme: 'Bearer' },
          },
          secretSource: doppler
            ? { project: 'events', config: 'prd' }
            : { project: '', config: '', builtin: true },
        }}
        actions={{ allow: ignore, deny: ignore, deciding: false, disabled: false }}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Pinned above the composer, as in a session: the card measures itself
  // against the full screen height.
  page: { flex: 1, padding: theme.spacing.lg, justifyContent: 'flex-end' },
}));
