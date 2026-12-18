import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { MeetingAnswerText, NoticedCard, SectionLabel } from '../../components/meeting/MeetingUI';
import { PAIRING_SOURCES, SourceRows } from './sources';

const ignore = () => undefined;

/** A question asked in the meeting, answered from the bound project, with its sources. */
export default function MeetingAnswerMockup() {
  const { theme } = useUnistyles();
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SectionLabel right="Knowledge from verity">Answers</SectionLabel>
      <NoticedCard
        tone={theme.colors.success}
        fresh
        time="14:32"
        title="What happens when someone re-pairs their iPhone?"
        onDismiss={ignore}
        dismissLabel="Dismiss meeting answer"
        actions={[{ label: 'Open in chat', primary: true, onPress: ignore }]}
      >
        <View style={styles.answer}>
          <MeetingAnswerText
            text={
              '- The new pairing replaces the old entry once it is used for the first time.\n- Until then the old access keeps working; an unused pairing lapses after 24 hours.'
            }
          />
          <SourceRows sources={PAIRING_SOURCES} />
        </View>
      </NoticedCard>
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { padding: theme.spacing.lg, gap: theme.spacing.md },
  answer: { gap: theme.spacing.sm },
}));
