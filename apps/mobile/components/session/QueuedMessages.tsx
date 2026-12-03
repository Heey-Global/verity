import type { Attachment } from '@verity/mobile';
import { Pressable, Text, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AttachmentImage, FilePreview } from '../composer/Composer';

// Messages sent while the agent was busy (#90), shown as muted dashed "waiting"
// bubbles just above the input until their turn runs (their prompt event lands in
// the transcript) — so a queued message is visible, not silently swallowed.
export function QueuedMessages({
  items,
  onRetract,
}: {
  items: { id: string; text: string; attachments?: Attachment[] }[];
  /** Tap a queued bubble to retract it back into the input (#80); needs Execute. */
  onRetract: ((id: string) => void) | undefined;
}) {
  return (
    <View style={styles.queuedWrap}>
      {items.map((item, i) => {
        // An id-less item comes from a pre-#80 server: render it but don't make it
        // tappable (there's no handle to retract it with).
        const retractable = item.id.length > 0 && onRetract !== undefined;
        return (
          <View key={item.id || i} style={styles.queuedBubbleRow}>
            <Pressable
              style={styles.queuedBubble}
              onPress={retractable ? () => onRetract?.(item.id) : undefined}
              disabled={!retractable}
              // A non-retractable (old-server, id-less) bubble is informational, not a
              // control — announce it as text, not a dimmed/dead button.
              accessibilityRole={retractable ? 'button' : 'text'}
              accessibilityLabel={retractable ? 'Edit this queued message' : undefined}
              accessibilityHint={
                retractable
                  ? 'Removes it from the queue and puts the text back in the input'
                  : undefined
              }
            >
              {item.attachments && item.attachments.length > 0 ? (
                <View style={styles.userImages}>
                  {item.attachments.map((attachment, attachmentIndex) =>
                    attachment.kind === 'file' ? (
                      <FilePreview key={attachmentIndex} name={attachment.fileName} />
                    ) : (
                      <AttachmentImage
                        key={attachmentIndex}
                        attachment={attachment}
                        style={styles.userImage}
                        contentFit="cover"
                        transition={120}
                        accessibilityLabel={`Queued attachment ${String(attachmentIndex + 1)}`}
                      />
                    ),
                  )}
                </View>
              ) : null}
              <Text style={styles.queuedText} numberOfLines={3}>
                {item.text}
              </Text>
              <Text style={styles.queuedTag}>
                {retractable ? '⧖ waiting to send · tap to edit' : '⧖ waiting to send'}
              </Text>
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  queuedWrap: {
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.md,
    gap: theme.spacing.sm,
  },
  queuedBubbleRow: {
    alignItems: 'flex-end',
  },
  queuedBubble: {
    maxWidth: '78%',
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderStyle: 'dashed',
    paddingHorizontal: theme.spacing.md,
    // Padding matches `userBubble` — same bubble shape, just the not-yet-sent
    // state (#136). No `alignItems: flex-start` here: this bubble only renders
    // muted `<Text>` (the message clamped to `numberOfLines={3}` plus the waiting
    // tag), never an image/UITextView, so it can't hit the mis-measure that fix
    // addresses.
    paddingVertical: theme.spacing.md,
    borderRadius: theme.radius.lg,
    gap: 2,
  },
  queuedText: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.row.fontSize,
    lineHeight: 22 * theme.fontScale,
  },
  queuedTag: {
    color: theme.colors.textFaint,
    fontSize: theme.typography.footnote.fontSize,
    fontFamily: theme.fonts.semibold,
    textAlign: 'right',
  },
  userImages: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.spacing.xs,
    marginBottom: theme.spacing.xs,
  },
  userImage: {
    width: 140,
    height: 140,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surface,
  },
}));
