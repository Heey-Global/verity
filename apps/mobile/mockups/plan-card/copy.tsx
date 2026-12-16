import { planProposalContent } from '@verity/mobile';
import { View, useWindowDimensions } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { approvalLeading } from '../../components/approval/approvalLeading';
import { PINNED_PLAN_MAX_HEIGHT_SHARE } from '../../components/PinnedPlan';
import { PlanSummary } from '../../components/PlanSummary';
import { PlanTools } from '../../components/PlanTools';
import { ApprovalCard, Text } from '../../components/ui';
import { SessionWithPlan } from './parts';

const sample = `# Projektwissen im Wiki
## Goal
Das Team findet Entscheidungen und ihre Quellen direkt über die Startseite.
## Steps
1. **Themen ordnen** — Bestehende Seiten nach Thema gruppieren und doppelte Einträge kennzeichnen.
2. **Startseite gestalten** — Die Startseite zeigt zuerst die wichtigsten Themen. Darunter stehen die drei zuletzt geänderten Seiten.
3. **Quellen verknüpfen** — Jede Entscheidung erhält einen Link zur ursprünglichen Nachricht oder zum Dokument.
4. **Zugriffe prüfen** — Die Übersicht mit einem Lesekonto und einem Projektkonto testen.
## Acceptance criteria
- Alle Seiten sind erreichbar.
- Quellen bleiben geschützt.
- Bestehende Inhalte bleiben erhalten.`;
const content = planProposalContent(sample);
const ignore = () => undefined;

export function CompactPlan({ initial = null }: { initial?: number | null }) {
  const { height } = useWindowDimensions();
  return (
    <SessionWithPlan
      reply="Ich würde mit einer gemeinsamen Startseite beginnen. Die bestehenden Wiki-Seiten bleiben erhalten."
      card={
        <ApprovalCard
          pinned
          maxHeight={Math.round(height * PINNED_PLAN_MAX_HEIGHT_SHARE)}
          leading={approvalLeading('verity_present_plan')}
          title="Plan"
          status={{ intent: 'action', label: 'Ready for review' }}
          toggleNoun="plan"
          actions={[
            { label: 'Cancel plan', onPress: ignore },
            { label: 'Implement', variant: 'primary', onPress: ignore },
          ]}
          footer={<PlanTools markdown={sample} revision={1} full={false} onToggle={ignore} />}
        >
          <View style={styles.intro}>
            <Text variant="title">{content.title}</Text>
            <Text variant="bodySmall" tone="muted">
              {content.goal}
            </Text>
          </View>
          <PlanSummary initialOpenStep={initial} content={content} />
        </ApprovalCard>
      }
    />
  );
}
export default function CopyPlanPreview() {
  return <CompactPlan />;
}
const styles = StyleSheet.create((theme) => ({
  intro: { gap: theme.spacing.xs },
}));
