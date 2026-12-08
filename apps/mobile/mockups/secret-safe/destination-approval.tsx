import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SecretApprovalCard } from '../../components/SecretApprovalCard';
import { Row, ToggleRow } from '../../components/ui';
import { ignore } from './parts';

type ApprovalRequest = Parameters<typeof SecretApprovalCard>[0]['request'];

const secretAlias = 'STRIPE_SECRET_KEY';
const source = { project: '', config: '', builtin: true as const };
const host = 'connect.stripe.com';

export const stripeCommand: ApprovalRequest = {
  tool: 'verity_secret_run',
  input: {
    command: ['stripe', 'customers', 'list'],
    secrets: [{ secretAlias, env: secretAlias }],
  },
  secretSource: source,
};

export function ApprovalPreview({
  request,
  details,
  allowLabel = 'Allow once',
}: {
  request: ApprovalRequest;
  details: ReactNode;
  allowLabel?: string;
}) {
  return (
    <View style={styles.page}>
      <SecretApprovalCard
        request={request}
        pendingDetails={details}
        actions={{
          allow: ignore,
          deny: ignore,
          deciding: false,
          disabled: false,
          onceOnly: true,
          allowLabel,
        }}
      />
    </View>
  );
}

export function NewDestinationApproval({ manage }: { manage: boolean }) {
  const [remember, setRemember] = useState(false);
  return (
    <ApprovalPreview
      allowLabel={remember ? 'Allow and remember' : 'Allow once'}
      request={{
        tool: 'verity_http_request',
        input: {
          secretAlias,
          url: `https://${host}/oauth/token`,
          method: 'POST',
          auth: { header: 'Authorization', scheme: 'Bearer' },
        },
        secretSource: source,
      }}
      details={
        manage ? (
          <ToggleRow
            title="Remember this destination for the secret"
            subtitle={host}
            value={remember}
            onValueChange={setRemember}
          />
        ) : (
          <Row
            leading={{ icon: 'info' }}
            title="This request only"
            subtitle="Only people with Manage access can remember this destination."
          />
        )
      }
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, padding: theme.spacing.lg, justifyContent: 'flex-end' },
}));
