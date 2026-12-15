import { Text } from '../../components/ui';
import { DetailsToggle, DraftApprovalCard, NumberedSteps, TabletSession, asked } from './parts';

const STEPS = [
  'Reihenfolge: Mockups jetzt auf dem Stand von #3497, Umsetzung nach dessen Merge.',
  'Neue ApprovalCard auf Basis von Card + CardHead: Kopf mit Icon und Stand-Markierung, Inhalt, Button-Leiste für zwei oder drei Wahlen.',
  'Auf- und Zuklappen über den Kopf; zugeklappt bleiben Titel, Kurzinfo und Buttons sichtbar.',
  'Höhengrenze als Anteil der Bildschirmhöhe; längerer Inhalt scrollt innen.',
  'Lesbare Felddarstellung ersetzt das JSON in allen Freigaben.',
  'Zentrale Icon-Zuordnung je Werkzeug nach dem Muster von firewallLeading.',
  'Secret-, Docker- und Firewall-Karte auf ApprovalCard umstellen.',
  'Plan-Karte auf ApprovalCard umstellen, Schritte als Nummern.',
  'Allgemeine Karte aus app/session/[id].tsx herauslösen.',
  'Klartext für Diagnose, Fortschritt und Plan-Freigabe.',
  'Home, Benachrichtigungen und Übersicht zeigen nie JSON.',
  'Wächter: jedes Werkzeug braucht eine Zusammenfassung.',
  'Wächter: kein JSON in Freigaben, Buttons nur über ApprovalCard.',
  'QA-Freigabe und Projektanfragen auf denselben Kopf umstellen.',
];

/** The plan card on the shared approval card, expanded or collapsed. */
export function PlanMockup({ expanded }: { expanded: boolean }) {
  return (
    <TabletSession
      title="Diagnosefreigabe vereinfachen"
      context="Verity"
      prompt="Die Plankarte passt ja auch dazu. Die muss mit rein."
      reply="Ich habe die Plan-Karte mit in den Plan aufgenommen."
      card={
        <DraftApprovalCard
          leading={asked('clipboard')}
          title="Einheitliche Freigabekarte ohne JSON"
          subtitle="Plan · 14 steps · 6 criteria"
          status={{ intent: 'action', label: 'Ready for review' }}
          expanded={expanded}
          actions={[
            { label: 'Cancel plan' },
            { label: 'Implement', variant: 'primary', icon: 'check' },
          ]}
        >
          <Text variant="bodySmall">
            Alle Freigaben und die Plan-Karte nutzen eine gemeinsame Karte mit Icon, verständlichem
            Titel und gleichen Buttons.
          </Text>
          <NumberedSteps steps={STEPS} />
          <DetailsToggle />
        </DraftApprovalCard>
      }
    />
  );
}
