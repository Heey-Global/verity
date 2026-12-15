import { ApprovalFlow, Text } from '../../components/ui';
import {
  DetailsToggle,
  DraftApprovalCard,
  Explanation,
  ReadableFields,
  TabletSession,
  asked,
} from './parts';

/** `verity_diagnostics` with a time window: what is read, from where, and that nothing changes. */
export default function DiagnosticsMockup() {
  return (
    <TabletSession
      title="Appfehler und Face-ID"
      context="control"
      prompt="Warum kamen um 22:31 Uhr vier Fehlermeldungen und danach zweimal Face ID?"
      reply="Ich prüfe den Staging-Status und suche nach Hinweisen auf einen Ausfall um 22:31 Uhr."
      card={
        <DraftApprovalCard
          leading={asked('activity')}
          title="Let the agent check the server status?"
          subtitle="Read only · 14 Dec, 22:25–22:33"
          actions={[
            { label: 'Deny', icon: 'x' },
            { label: 'Allow once', variant: 'primary', icon: 'check' },
          ]}
        >
          <ApprovalFlow
            from={{
              icon: 'server',
              title: <Text variant="bodySmall">Verity server</Text>,
              detail: (
                <Text variant="footnote" tone="muted">
                  Version, readiness, memory and disk, recent errors
                </Text>
              ),
            }}
            to={{
              icon: 'message-square',
              title: <Text variant="bodySmall">This session’s agent</Text>,
              detail: (
                <Text variant="footnote" tone="muted">
                  Reads the snapshot once
                </Text>
              ),
            }}
          />
          <ReadableFields
            fields={[{ label: 'Period', value: { text: '14 Dec, 22:25–22:33 (your time)' } }]}
          />
          <Explanation>
            Nothing is changed. Passwords, secrets and chat contents are not included.
          </Explanation>
          <DetailsToggle />
        </DraftApprovalCard>
      }
    />
  );
}
