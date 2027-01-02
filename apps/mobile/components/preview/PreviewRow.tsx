import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { PREVIEW_KIND_LABEL, type PreviewItem, type PreviewKind } from '@verity/mobile';

import type { IconName } from '../Icon';
import { Button, Card, Group, IconButton, Row, Sheet, Text } from '../ui';

const KIND_ICON: Record<PreviewKind, IconName> = {
  page: 'file-text',
  folder: 'globe',
  website: 'globe',
  api: 'code',
};

/** One preview, the same in the chat and in the list: tap it to open it, Share beside it. */
function PreviewRow({
  preview,
  onOpen,
  onShare,
}: {
  preview: { name: string; kind: PreviewKind };
  onOpen: () => void;
  onShare: () => void;
}) {
  return (
    <Row
      title={preview.name}
      subtitle={PREVIEW_KIND_LABEL[preview.kind]}
      leading={{ icon: KIND_ICON[preview.kind] }}
      onPress={onOpen}
      accessibilityHint="Opens the preview"
      action={
        <IconButton icon="share" accessibilityLabel={`Share ${preview.name}`} onPress={onShare} />
      }
    />
  );
}

/** The agent's report in the chat. */
export function PreviewCard(props: Parameters<typeof PreviewRow>[0]) {
  return (
    <Card flush>
      <View style={styles.fill}>
        <PreviewRow {...props} />
      </View>
    </Card>
  );
}

/** Opened from the header when a session has several previews, or none yet. */
export function PreviewListSheet({
  items,
  onOpen,
  onShare,
  onAskAgent,
  onClose,
}: {
  items: readonly PreviewItem[];
  onOpen: (item: PreviewItem) => void;
  onShare: (item: PreviewItem) => void;
  onAskAgent: (() => void) | undefined;
  onClose: () => void;
}) {
  return (
    <Sheet
      visible
      title="Previews"
      onClose={onClose}
      footer={
        items.length === 0 && onAskAgent ? (
          <Button
            label="Ask the agent for a preview"
            icon="message-circle"
            onPress={onAskAgent}
            fullWidth
          />
        ) : undefined
      }
    >
      {items.length === 0 ? (
        <View style={styles.empty}>
          <Text variant="title">Nothing to preview yet</Text>
          <Text variant="body" tone="muted">
            When the agent builds a page, website, app or API, it appears in the chat and here.
          </Text>
        </View>
      ) : (
        <Group>
          {items.map((item) => (
            <PreviewRow
              key={item.key}
              preview={item}
              onOpen={() => onOpen(item)}
              onShare={() => onShare(item)}
            />
          ))}
        </Group>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  fill: { flex: 1, minWidth: 0 },
  empty: { gap: theme.spacing.sm },
}));
