import { StyleSheet } from 'react-native-unistyles';

import { FIREWALL_ICON, firewallLeading } from '../../components/network/firewallLeading';
import { ApprovalCard, ApprovalFlow, ApprovalNote, Text } from '../../components/ui';
import { Session, UserMessage, VerityMessage } from '../wiki-maintenance/parts';
import { ignore, NAS } from './parts';

/** NetworkApprovalPrompt's card for a blocked device in the operator's tailnet. */
export default function LocalApprovalCard() {
  return (
    <Session>
      <UserMessage>Copy last night’s export to the NAS.</UserMessage>
      <VerityMessage>
        <Text>
          The NAS at {NAS} is on your local network, so the connection was blocked. I will continue
          once you allow it.
        </Text>
      </VerityMessage>
      <ApprovalCard
        pinned
        leading={firewallLeading('requested')}
        title={`Allow network access to ${NAS}?`}
        subtitle="Port 445 (SMB) · TCP"
        alertLabel="Network access needs your approval"
        access={{ wider: 'project', onDecide: ignore }}
      >
        <ApprovalFlow
          from={{
            icon: 'box',
            title: (
              <Text variant="bodySmall" style={styles.emphasis}>
                This project’s sandbox
              </Text>
            ),
            detail: (
              <Text variant="footnote" tone="muted">
                Every session and background process
              </Text>
            ),
          }}
          to={{
            icon: FIREWALL_ICON,
            title: (
              <Text variant="bodySmall" style={styles.emphasis} selectable>
                {NAS}
              </Text>
            ),
            detail: (
              <Text variant="footnote" tone="muted">
                Local network (VPN) · Port 445 (SMB) · TCP
              </Text>
            ),
          }}
        />
        <ApprovalNote icon="rotate-cw">
          Allow once opens this device and port for five minutes. Allow for this project keeps it
          open until you remove the rule in network settings. The agent retries automatically.
        </ApprovalNote>
      </ApprovalCard>
    </Session>
  );
}

const styles = StyleSheet.create((theme) => ({
  emphasis: { fontFamily: theme.fonts.semibold },
}));
