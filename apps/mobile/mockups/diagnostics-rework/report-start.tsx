import { Group, Row, Sheet, Text } from '../../components/ui';
import { Body, DiagnosticsPage, Fill, ignore } from './parts';

/** One way in, one question anyone can answer. */
export default function ReportStartMockup() {
  return (
    <Fill>
      <DiagnosticsPage />
      <Sheet visible title="Something isn't working" onClose={ignore}>
        <Body>
          <Text variant="subtitle">Is it happening right now?</Text>
          <Group>
            <Row
              leading={{ icon: 'zap' }}
              title="Yes"
              subtitle="Create a report now"
              onPress={ignore}
              navigates
            />
            <Row
              leading={{ icon: 'eye' }}
              title="No, only now and then"
              subtitle="Verity watches for up to an hour while you keep working"
              onPress={ignore}
              navigates
            />
          </Group>
          <Text variant="footnote" tone="muted">
            No messages, files or passwords.
          </Text>
        </Body>
      </Sheet>
    </Fill>
  );
}
