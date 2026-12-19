import type { VerityClient } from '@verity/mobile';
import { router } from 'expo-router';
import { File, Paths } from 'expo-file-system';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
  SettingsGroup,
  SettingsMessage,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import type { IconName } from '../../components/Icon';
import { Button, Card, CardHero, Group, Row, Text } from '../../components/ui';
import { CodeBlock } from '../../components/ui/CodeBlock';
import { createVerityClient } from '../../lib/client';
import { loadSharingModule } from '../../lib/sessionFileUi';
import {
  buildSupportReport,
  takeWatchedRecording,
  type ReportLine,
  type SupportReport,
} from '../../lib/supportReport';
import { returnFinishedRecording, type WatchedRecording } from '../../lib/watching';
import { ROLE_WAIT_MS, useIsAdministratorWithin } from '../../lib/useIsAdministratorWithin';
import { openVerityWith, textToBase64 } from '../../lib/verityPrefill';

const FILE_NAME = 'verity-support-report.json';
/** Base64 characters; a file attachment may carry 25 MB, this leaves room for the message. */
export const MAX_VERITY_ATTACHMENT_CHARS = 20_000_000;

const LINES: Record<ReportLine['id'], { icon: IconName; title: string }> = {
  app: { icon: 'smartphone', title: 'App' },
  connection: { icon: 'wifi', title: 'Connection' },
  watched: { icon: 'eye', title: 'Watched' },
  appError: { icon: 'alert-triangle', title: 'App error' },
  server: { icon: 'server', title: 'Server' },
};

/**
 * Settings › Diagnostics › Your report: what the report contains, before it
 * leaves the phone. Nothing is sent from here; "Share via…" opens the system
 * share menu and "Discuss with Verity" puts the report into Verity's composer.
 */
export default function SupportReportScreen() {
  const client = useMemo(() => createVerityClient(), []);
  return client ? (
    <SupportReportView client={client} />
  ) : (
    <SettingsMessage title="Not connected" subtitle="Connect to your Verity server first." />
  );
}

export function SupportReportView({ client }: { client: VerityClient }) {
  const administrator = useIsAdministratorWithin(ROLE_WAIT_MS);
  const [report, setReport] = useState<SupportReport | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const [full, setFull] = useState(false);
  // Taken once per visit: taking it ends the watching window, and a second
  // take would find nothing.
  const recording = useRef<Promise<WatchedRecording | null> | null>(null);
  const built = useRef(false);
  // Handed to Verity. Until then a recording is only lent to this screen:
  // leaving without handing it over, or failing to build, gives it back for
  // the next report.
  const used = useRef(false);
  useEffect(
    () => () => {
      if (used.current || recording.current === null) return;
      void recording.current.then((taken) => {
        if (taken !== null) returnFinishedRecording(taken);
      });
    },
    [],
  );

  // The role the first build used; a retry keeps it, so one visit gives one scope.
  const role = useRef<boolean | undefined>(undefined);
  const load = useCallback(() => {
    role.current ??= administrator;
    const administratorScope = role.current;
    if (administratorScope === undefined) return;
    setError(undefined);
    recording.current ??= takeWatchedRecording().catch(() => null);
    void recording.current
      .then((taken) =>
        buildSupportReport(client, { administrator: administratorScope, recording: taken }),
      )
      .then(setReport)
      .catch(() => setError('Could not create the report. Try again.'));
  }, [client, administrator]);
  useEffect(() => {
    // Once is enough; a role answering after the wait must not rebuild it.
    if (administrator === undefined || built.current) return;
    built.current = true;
    load();
  }, [administrator, load]);

  const share = async () => {
    if (report === null) return;
    const sharing = await loadSharingModule();
    if (sharing === undefined || !(await sharing.isAvailableAsync())) {
      Alert.alert('Sharing is not available', 'Show the full report and copy it instead.');
      return;
    }
    try {
      const file = new File(Paths.cache, FILE_NAME);
      if (file.exists) file.delete();
      file.write(report.text);
      // Kept until the next report replaces it: some receivers read the file
      // only after the share menu has closed.
      // Not marked as used: the share menu does not say whether anything was
      // sent, so the recording goes back and may appear in a later report too.
      await sharing.shareAsync(file.uri, {
        mimeType: 'application/json',
        dialogTitle: 'Share report',
      });
    } catch (cause) {
      Alert.alert('Could not share the report', cause instanceof Error ? cause.message : '');
    }
  };
  const discuss = () => {
    if (report === null) return;
    const data = textToBase64(report.text);
    if (data.length > MAX_VERITY_ATTACHMENT_CHARS) {
      Alert.alert('The report is too large for Verity', 'Share it instead.');
      return;
    }
    const opened = openVerityWith({
      text: "Something isn't working in Verity. Please look at the attached support report and tell me what you find.",
      attachments: [
        {
          kind: 'file',
          mediaType: 'application/json',
          fileName: FILE_NAME,
          data,
        },
      ],
    });
    if (!opened) {
      Alert.alert('Verity is not available here', 'Share the report instead.');
      return;
    }
    used.current = true;
    router.back();
  };

  return (
    <SettingsScaffold
      title="Your report"
      detail
      onRetry={load}
      state={{ error, saving: false }}
      footer={
        report === null ? undefined : (
          <View style={styles.footer}>
            <Button label="Share via…" icon="share" onPress={() => void share()} fullWidth />
            <Button
              label="Discuss with Verity"
              icon="message-circle"
              variant="secondary"
              onPress={discuss}
              fullWidth
            />
          </View>
        )
      }
    >
      <Card stacked>
        <CardHero
          icon="file-text"
          tone={report === null ? 'neutral' : 'ready'}
          title={report === null ? 'Creating report…' : 'Report ready'}
          detail="Nothing is sent until you choose."
        />
      </Card>
      {report !== null ? (
        <SettingsGroup title="What's in it">
          <Group>
            {report.lines.map((line) => (
              <Row
                key={line.id}
                leading={{ icon: LINES[line.id].icon }}
                title={LINES[line.id].title}
                subtitle={line.value}
              />
            ))}
          </Group>
          <Text variant="footnote" tone="muted">
            No messages, files or passwords.
          </Text>
          <Button
            label={full ? 'Hide full report' : 'Show full report'}
            variant="text"
            onPress={() => setFull((shown) => !shown)}
          />
          {full ? <CodeBlock text={report.text} /> : null}
        </SettingsGroup>
      ) : null}
    </SettingsScaffold>
  );
}

const styles = StyleSheet.create((theme) => ({
  footer: { gap: theme.spacing.sm },
}));
