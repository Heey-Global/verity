import { ApprovalCard, Text } from '../../components/ui';
import { ignore, ShopSession } from './parts';

/** The first Open of an app: what happens in plain words, the command as small print. */
export default function FirstOpen() {
  return (
    <ShopSession
      above={
        <ApprovalCard
          collapsible={false}
          attention={false}
          leading={{ icon: 'globe' }}
          title="Start Shop?"
          access={{
            onDecide: ignore,
            widerHint: 'Starts and restarts until this session ends or the command changes.',
          }}
        >
          <Text variant="body">Visible on your local network.</Text>
          <Text variant="footnote" tone="muted">
            Runs “npm run dev” in apps/shop
          </Text>
        </ApprovalCard>
      }
    />
  );
}
