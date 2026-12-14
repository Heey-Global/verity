import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { ManagedDevServer } from '@verity/mobile';

import { ManagedServerBlock } from '../../components/project/ManagedServers';
import { ignore } from '../secret-safe/parts';

const server: ManagedDevServer = {
  id: 'shop-preview',
  name: 'Shop Preview',
  command: 'npm run dev',
  workdir: 'apps/shop',
  approved: false,
  accessSwitches: true,
  secretBindings: [{ secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_SECRET_KEY' }],
  instance: {
    id: 'instance-1',
    sessionId: 'session-1',
    state: 'stopped',
    desired: 'stopped',
    detail: null,
    url: null,
    sandboxPort: 5173,
    awaitingApproval: false,
    localOn: false,
    restartToApply: false,
    startedAt: null,
  },
  elsewhere: [],
};

export default function DevServerApprovalExpiredMockup() {
  return (
    <View style={styles.page}>
      <ManagedServerBlock
        server={server}
        publicLink={undefined}
        publicSharing="available"
        pending={undefined}
        pinCopied={false}
        onLocal={ignore}
        onOnline={ignore}
        onOpenLocal={ignore}
        onOpenPublic={ignore}
        onSharePublic={ignore}
        onCopyPin={ignore}
        onDetails={ignore}
        onStopElsewhere={ignore}
        onOpenSettings={undefined}
        approvalExpired
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, padding: theme.spacing.lg, gap: theme.spacing.md },
}));
