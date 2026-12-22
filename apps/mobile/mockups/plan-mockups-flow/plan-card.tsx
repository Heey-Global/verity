import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { approvalLeading } from '../../components/approval/approvalLeading';
import { PlanSummary } from '../../components/PlanSummary';
import { PlanTools } from '../../components/PlanTools';
import { ApprovalCard, Text } from '../../components/ui';
import { FlowSession, SAMPLE_CONTENT, SAMPLE_PLAN } from './parts';

const ignore = () => undefined;

/**
 * The pinned plan card for a plan with a Mockups section: its primary action
 * builds the mockups, so "Implement" does not appear before the review.
 */
export default function PlanCardMockup() {
  return (
    <FlowSession
      messages={[
        { from: 'user', text: 'Plan first, with mockups.' },
        { from: 'agent', text: 'The plan with three mockup screens is ready for you.' },
      ]}
      card={
        <View style={styles.pinned}>
          <ApprovalCard
            pinned
            leading={approvalLeading('verity_present_plan')}
            title="Plan"
            status={{ intent: 'action', label: 'Ready for review' }}
            toggleNoun="plan"
            expanded
            onExpandedChange={ignore}
            actions={[
              { label: 'Cancel plan', onPress: ignore },
              {
                label: 'Build mockups',
                variant: 'primary',
                icon: 'layout',
                accessibilityLabel: 'Build mockups',
                accessibilityHint:
                  'The agent builds the mockups; implementation starts after you review them.',
                onPress: ignore,
              },
            ]}
            footer={
              <PlanTools markdown={SAMPLE_PLAN} revision={2} full={false} onToggle={ignore} />
            }
          >
            <View style={styles.intro}>
              <Text variant="title">{SAMPLE_CONTENT.title}</Text>
              <Text variant="bodySmall" tone="muted">
                {SAMPLE_CONTENT.goal}
              </Text>
            </View>
            <PlanSummary content={SAMPLE_CONTENT} />
          </ApprovalCard>
        </View>
      }
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  pinned: { marginHorizontal: theme.spacing.md, marginBottom: theme.spacing.sm },
  intro: { gap: theme.spacing.xs },
}));
