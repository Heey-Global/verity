import { portLabel } from '../../lib/networkEgressTarget';
import { firewallLeading } from '../../components/network/firewallLeading';
import { ApprovalFlow, Text } from '../../components/ui';
import { DraftApprovalCard, Explanation, TabletSession } from './parts';

const target = { host: 'registry.npmjs.org', protocol: 'tcp' as const, port: 443 };

/** The network request from #3497 on the shared card, with its three choices. */
export default function FirewallMockup() {
  return (
    <TabletSession
      title="Abhängigkeiten aktualisieren"
      context="Verity"
      prompt="Installiere die Abhängigkeiten und starte den Build neu."
      reply="Die Installation braucht Zugriff auf die npm-Registry. Ich warte auf deine Freigabe."
      card={
        <DraftApprovalCard
          leading={firewallLeading('requested')}
          title="Allow network access to registry.npmjs.org?"
          subtitle={portLabel(target)}
          actions={[
            { label: 'Deny', icon: 'x' },
            { label: 'Allow for now' },
            { label: 'Always allow', variant: 'primary', icon: 'check' },
          ]}
        >
          <ApprovalFlow
            from={{
              icon: 'box',
              title: <Text variant="bodySmall">This project’s sandbox</Text>,
              detail: (
                <Text variant="footnote" tone="muted">
                  Every session and background process
                </Text>
              ),
            }}
            to={{
              icon: 'globe',
              title: (
                <Text variant="bodySmall" selectable>
                  {target.host}
                </Text>
              ),
              detail: (
                <Text variant="footnote" tone="muted">
                  {portLabel(target)}
                </Text>
              ),
            }}
          />
          <Explanation icon="rotate-cw">
            The agent retries automatically after approval. “Allow for now” ends when this session
            ends or the sandbox restarts.
          </Explanation>
        </DraftApprovalCard>
      }
    />
  );
}
