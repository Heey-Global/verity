import { DetailsToggle, DraftApprovalCard, ReadableFields, TabletSession, asked } from './parts';

/** A tool without a summary of its own: every field in words instead of JSON. */
export default function UnknownToolMockup() {
  return (
    <TabletSession
      title="Rechnung Dezember"
      context="Heey"
      prompt="Erstelle die Rechnung für die Beratung im Dezember."
      reply="Ich lege die Rechnung im Buchhaltungssystem an."
      card={
        <DraftApprovalCard
          leading={asked('tool')}
          title="Allow Acme Books · Create Invoice?"
          subtitle="Connector tool · 6 details"
          actions={[
            { label: 'Deny', icon: 'x' },
            { label: 'Allow once', variant: 'primary', icon: 'check' },
          ]}
        >
          <ReadableFields
            fields={[
              { label: 'Customer', value: { text: 'cus_4821 (Muster GmbH)' } },
              { label: 'Amount', value: { text: '1,250.00 EUR' } },
              { label: 'Due date', value: { text: '28 Dec 2026' } },
              {
                label: 'Line items',
                value: {
                  list: [
                    'Beratung Dezember · 10 h × 110.00 EUR',
                    'Reisekosten München · 150.00 EUR',
                  ],
                },
              },
              {
                label: 'Delivery',
                value: {
                  fields: [
                    { label: 'Send email', value: { text: 'Yes' } },
                    { label: 'Recipient', value: { text: 'buchhaltung@muster.example' } },
                  ],
                },
              },
              { label: 'Reference', value: { text: 'INV-2026-12-014', code: true } },
            ]}
          />
          <DetailsToggle open />
        </DraftApprovalCard>
      }
    />
  );
}
