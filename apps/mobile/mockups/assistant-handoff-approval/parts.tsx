import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Composer } from '../../components/composer/Composer';
import { Icon } from '../../components/Icon';
import { Button, Card, Sheet, StatusDot, StatusTag, Text } from '../../components/ui';
import { VerityMark } from '../../components/VerityMark';

const ignore = () => undefined;
const briefing =
  'Inspect PR #826 in Heey OCR and resolve the merge conflict in the release changes. Keep the release metadata and changelog consistent with the target branch. Run the relevant checks and report what changed.';

export function HandoffApprovalPanel({
  expanded = false,
  state = 'waiting',
}: {
  expanded?: boolean;
  state?: 'waiting' | 'working' | 'done';
}) {
  const waiting = state === 'waiting';
  const done = state === 'done';
  const { theme } = useUnistyles();
  return (
    <View style={styles.root}>
      <Sheet
        visible
        title="Verity"
        titleLeading={<VerityMark size={32} glow={false} />}
        onClose={ignore}
        anchorEnd
        footer={
          <Composer
            flush
            value=""
            onChangeText={ignore}
            placeholder="Ask or tell Verity anything"
            voiceState="idle"
            onMic={ignore}
            onSend={ignore}
            canSend={false}
            accessibilityLabel="Message to Verity"
            sendAccessibilityLabel="Send to Verity"
          />
        }
      >
        <View style={styles.body}>
          <View style={styles.mine}>
            <Text variant="bodySmall">Heey OCR PR #826 hat einen Merge-Konflikt.</Text>
          </View>
          <Card stacked>
            <View style={styles.route}>
              <View style={styles.node}>
                <VerityMark size={28} glow={false} />
                <Text variant="bodySmall">Verity</Text>
              </View>
              <View style={styles.arrow}>
                <View style={styles.arrowLine} />
                <Icon name="arrow-right" size={16} color={theme.colors.action} />
              </View>
              <Text variant="row">Heey OCR</Text>
            </View>
            <Text variant="row">Resolve merge conflict in PR #826</Text>
            {waiting ? (
              <>
                <View style={styles.actions}>
                  <View style={styles.briefingLink}>
                    <Button
                      label={expanded ? 'Hide briefing' : 'Show briefing'}
                      icon={expanded ? 'chevron-up' : 'chevron-down'}
                      variant="text"
                      size="small"
                      onPress={ignore}
                    />
                  </View>
                  <Button label="Decline" variant="secondary" size="compact" onPress={ignore} />
                  <Button label="Hand over" variant="primary" size="compact" onPress={ignore} />
                </View>
                {expanded ? (
                  <Text variant="bodySmall" selectable>
                    {briefing}
                  </Text>
                ) : null}
              </>
            ) : (
              <>
                {done ? (
                  <Text variant="bodySmall">
                    Merge conflict resolved. The release changelog and metadata are consistent, and
                    the release checks passed.
                  </Text>
                ) : null}
                <View style={styles.line}>
                  {done ? (
                    <StatusTag intent="ready" label="Done" />
                  ) : (
                    <StatusDot intent="transient" label="The session is working" />
                  )}
                  <Button label="Open session" variant="text" size="compact" onPress={ignore} />
                </View>
              </>
            )}
          </Card>
        </View>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.background },
  body: { gap: theme.spacing.md },
  mine: {
    alignSelf: 'flex-end',
    maxWidth: '85%',
    borderRadius: theme.radius.card,
    backgroundColor: theme.colors.surfaceAlt,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
  },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.spacing.sm,
  },
  node: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  route: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.md,
    backgroundColor: theme.colors.surfaceAlt,
    borderRadius: theme.radius.lg,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
  },
  arrow: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  arrowLine: { flex: 1, height: 1, backgroundColor: theme.colors.border },
  briefingLink: { flex: 1 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.spacing.sm },
}));
