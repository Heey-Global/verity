import { ApprovalFlow, Text } from '../../components/ui';
import { DetailsToggle, DraftApprovalCard, Explanation, TabletSession, asked } from './parts';

/** A brokered web request with a secret: the existing card's content on the shared frame. */
export default function SecretMockup() {
  return (
    <TabletSession
      title="Release-Status prüfen"
      context="Verity"
      prompt="Prüfe, ob der Build 1.102.0 in App Store Connect angekommen ist."
      reply="Ich frage App Store Connect nach den Builds der App."
      card={
        <DraftApprovalCard
          leading={asked('key')}
          title="Use secret ASC_KEY_P8?"
          subtitle="Web request · api.appstoreconnect.apple.com"
          actions={[
            { label: 'Deny', icon: 'x' },
            { label: 'Allow once with Face ID', variant: 'primary', icon: 'check' },
          ]}
        >
          <ApprovalFlow
            from={{
              icon: 'key',
              title: <Text variant="bodySmall">ASC_KEY_P8</Text>,
              detail: (
                <Text variant="footnote" tone="muted">
                  Project secret · Doppler
                </Text>
              ),
            }}
            to={{
              icon: 'globe',
              title: <Text variant="bodySmall">api.appstoreconnect.apple.com</Text>,
              detail: (
                <Text variant="footnote" tone="muted">
                  GET /v1/builds · signed token
                </Text>
              ),
            }}
          />
          <Explanation>
            Verity signs a request to api.appstoreconnect.apple.com for the agent. The agent sees
            the answer, never the secret.
          </Explanation>
          <DetailsToggle />
        </DraftApprovalCard>
      }
    />
  );
}
