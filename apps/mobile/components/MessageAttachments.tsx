import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useAttachmentImageSource } from '../hooks/useAttachmentImageSource';
import { AttachmentImage, FilePreview } from './composer/Composer';
import { ImageLightbox } from './ImageLightbox';

/**
 * One attachment of a message the user sent: a stored ref (`id`), legacy inline
 * bytes (`data`), or a copy on this device (`uri`) while it waits to be sent.
 */
export type MessageAttachment =
  | { kind: 'image'; mediaType: string; id?: string; data?: string; uri?: string }
  | {
      kind: 'file';
      mediaType: string;
      fileName?: string;
      id?: string;
      data?: string;
      uri?: string;
    };

/**
 * The photos and files of the user's own message, above its text: images as
 * thumbnails that open full screen, files as chips. A session chat and Verity's
 * panel show them alike.
 */
export function MessageAttachments({
  attachments,
  viewable = true,
  label = 'attached image',
}: {
  attachments: readonly MessageAttachment[];
  /** Off where the whole message is one tap target, such as a queued message. */
  viewable?: boolean;
  /** Names each thumbnail for screen readers, numbered from 1. */
  label?: string;
}) {
  // Only images open the full-screen viewer; files render as (non-tappable) chips.
  const images = attachments.filter((a) => a.kind !== 'file');
  // Index (within `images`) of the attachment shown full-screen, or null when closed.
  const [viewer, setViewer] = useState<number | null>(null);
  const shown = viewer !== null ? images[viewer] : undefined;
  if (attachments.length === 0) return null;
  return (
    <View style={styles.row}>
      {attachments.map((a, i) =>
        a.kind === 'file' ? (
          <FilePreview key={i} name={a.fileName ?? 'File'} />
        ) : viewable ? (
          <Pressable
            key={i}
            onPress={() => setViewer(images.indexOf(a))}
            accessibilityRole="imagebutton"
            accessibilityLabel={`View ${label} ${String(i + 1)} full screen`}
          >
            <AttachmentImage
              attachment={a}
              style={styles.image}
              contentFit="cover"
              transition={120}
            />
          </Pressable>
        ) : (
          <AttachmentImage
            key={i}
            attachment={a}
            style={styles.image}
            contentFit="cover"
            transition={120}
            accessibilityLabel={`${label} ${String(i + 1)}`}
          />
        ),
      )}
      {shown ? <ImageViewer attachment={shown} onClose={() => setViewer(null)} /> : null}
    </View>
  );
}

// Full-screen viewer for a sent attachment. Base64 → data URI (or the stored-blob
// URL) for <Image>; the zoom/pan/close behaviour lives in ImageLightbox.
function ImageViewer({
  attachment,
  onClose,
}: {
  attachment: MessageAttachment;
  onClose: () => void;
}) {
  const source = useAttachmentImageSource(attachment);
  if (source === undefined) return null;
  return <ImageLightbox source={source} onClose={onClose} />;
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.spacing.xs,
    marginBottom: theme.spacing.xs,
  },
  image: {
    width: 140,
    height: 140,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surface,
  },
}));
