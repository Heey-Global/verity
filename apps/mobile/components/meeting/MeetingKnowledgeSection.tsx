import { useState } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { MeetingKnowledge } from '../../lib/useMeetingKnowledge';
import { Group, Row, SectionHeader, Text } from '../ui';

const REASON: Record<NonNullable<MeetingKnowledge['reason']>, string> = {
  session: 'This session’s project',
  calendar: 'From the calendar entry',
  last: 'Chosen last time',
  chosen: 'Wiki, decisions and sources',
};

/**
 * "Knowledge from" on the live meeting start screen: the project whose knowledge
 * Verity answers from during the meeting. The row navigates to the choice, which
 * opens in place like the speech recognition list (docs/design-system.md § 5.2).
 */
export function MeetingKnowledgeSection({
  knowledge,
  disabled,
}: {
  knowledge: MeetingKnowledge;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { choices, project, reason } = knowledge;
  if (!choices || (!choices.fixed && choices.projects.length === 0)) return null;
  const fixed = choices.fixed !== null;
  return (
    <View style={styles.section}>
      <SectionHeader title="Knowledge from" />
      <Group>
        {open && !fixed ? (
          [
            <Row
              key=""
              title="No project"
              subtitle="Answers without project knowledge"
              selected={project === null}
              disabled={disabled}
              onPress={() => {
                knowledge.choose(null);
                setOpen(false);
              }}
            />,
            ...choices.projects.map((item) => (
              <Row
                key={item.projectId}
                title={item.name}
                selected={project?.projectId === item.projectId}
                disabled={disabled}
                onPress={() => {
                  knowledge.choose(item.projectId);
                  setOpen(false);
                }}
              />
            )),
          ]
        ) : (
          <Row
            title={project?.name ?? 'No project'}
            subtitle={project && reason ? REASON[reason] : 'Answers without project knowledge'}
            leading={{ icon: 'book-open' }}
            navigates={!fixed}
            disabled={disabled}
            accessibilityLabel={
              fixed
                ? `Knowledge from ${project?.name ?? 'this project'}`
                : `Knowledge from ${project?.name ?? 'no project'}. Choose another project`
            }
            {...(fixed ? {} : { onPress: () => setOpen(true) })}
          />
        )}
      </Group>
      <Text variant="footnote" tone="muted">
        {fixed
          ? 'Verity answers questions in the meeting from this project and shows where each answer comes from.'
          : 'Verity answers questions in the meeting from this project and shows where each answer comes from. Only projects the assistant may use are offered.'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing.sm },
}));
