import { View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { StyleSheet } from 'react-native-unistyles';

import { Button, Group, Row, SectionHeader, Text, TextField } from '../../components/ui';

const ignore = () => undefined;

/**
 * The live meeting's start screen as today, with one new section: the project
 * whose knowledge Verity uses to answer questions during the meeting.
 */
export default function MeetingStartMockup() {
  return (
    <KeyboardAwareScrollView contentContainerStyle={styles.content}>
      <TextField
        label="Title"
        accessibilityLabel="Meeting title"
        value="Roadmap review"
        onChangeText={ignore}
        placeholder="Optional"
      />
      <View style={styles.section}>
        <SectionHeader title="Meeting source" />
        <Group>
          <Row
            title="In person"
            subtitle="Records with this device's microphone"
            leading={{ icon: 'mic' }}
            selected
            onPress={ignore}
          />
          <Row
            title="Online meeting"
            subtitle="Joins the call and keeps transcribing in the background"
            leading={{ icon: 'video' }}
            onPress={ignore}
          />
        </Group>
      </View>
      <View style={styles.section}>
        <SectionHeader title="Knowledge from" />
        <Group>
          <Row
            title="verity"
            subtitle="Wiki, decisions and sources · from the calendar entry"
            leading={{ icon: 'book-open' }}
            navigates
            accessibilityLabel="Knowledge from verity. Choose another project"
            onPress={ignore}
          />
        </Group>
        <Text variant="footnote" tone="muted">
          Verity answers questions in the meeting from this project and shows where each answer
          comes from. Only projects the assistant may use are offered.
        </Text>
      </View>
      <View style={styles.section}>
        <SectionHeader title="Who is there?" />
        <Group>
          <Row
            title="Up to 4 people"
            subtitle="Each voice gets its own speaker"
            selected
            onPress={ignore}
          />
          <Row title="Larger group" subtitle="Tuned for many voices in one room" onPress={ignore} />
        </Group>
      </View>
      <Button label="Start recording" icon="mic" onPress={ignore} fullWidth />
    </KeyboardAwareScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { padding: theme.spacing.lg, gap: theme.spacing.md },
  section: { gap: theme.spacing.sm },
}));
