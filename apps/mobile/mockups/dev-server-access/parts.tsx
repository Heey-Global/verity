import type { ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ApprovalCard, ApprovalFact, ApprovalFacts, Row, Text } from '../../components/ui';
import { SecretApprovalCard } from '../../components/SecretApprovalCard';
import { stripePlaceholder } from '../secret-safe/destination-approval';

const ignore = () => undefined;
const SESSION_HINT = 'Starts and restarts until this session ends or the command changes.';

/** The start card of a server without a protected secret, with the shared access bar. */
export function UnsignedStart({ notice }: { notice?: ReactNode }) {
  return (
    <View style={styles.page}>
      <ApprovalCard
        collapsible={false}
        leading={{ icon: 'server' }}
        title="Allow Shop Preview locally?"
        access={{ onDecide: ignore, widerHint: SESSION_HINT }}
        footer={
          <Text variant="subtitle" tone="attention">
            Anyone on your network can open it without a PIN while it runs.
          </Text>
        }
      >
        {notice}
        <ApprovalFacts>
          <ApprovalFact icon="server" label="npm run dev" detail="In apps/shop" />
        </ApprovalFacts>
        <Row
          leading={{ icon: 'clock' }}
          title="Allow once covers starts in the next 5 minutes"
          subtitle="Allow for this session: until this session ends or the command changes"
        />
      </ApprovalCard>
    </View>
  );
}

/** The start card of a server with a protected secret: the same bar, approved with Face ID. */
export function ProtectedStart() {
  return (
    <View style={styles.page}>
      <SecretApprovalCard
        title="Start Shop Preview"
        rawCommand="npm run dev"
        request={{
          tool: 'verity_secret_run',
          input: {
            command: ['npm', 'run', 'dev'],
            secrets: [{ secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_SECRET_KEY' }],
            secretDelivery: [stripePlaceholder],
          },
          secretSource: { project: '', config: '', builtin: true },
        }}
        pendingDetails={
          <>
            <Row
              leading={{ icon: 'clock' }}
              title="Allow once covers starts in the next 5 minutes"
              subtitle="Then STRIPE_SECRET_KEY stops working in the running server"
            />
            <Row
              leading={{ icon: 'check-circle' }}
              title="Allow for this session: up to 12 hours"
              subtitle="Starts and restarts in apps/shop, then Face ID asks again"
            />
            <Text variant="subtitle" tone="muted">
              Both answers to allow ask for Face ID.
            </Text>
          </>
        }
        actions={{
          allow: ignore,
          allowPlaintext: ignore,
          deny: ignore,
          deciding: false,
          disabled: false,
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, padding: theme.spacing.lg, gap: theme.spacing.md },
}));
