// HTML mockups drawn like pictures. The agent lays each screen out in a fixed
// viewport (a phone or a desktop screen); here it is rendered at exactly that
// size and scaled down to the room available, so a whole screen is visible and
// the surrounding pager keeps its swipe. Trying the draft out happens in the
// interactive viewer, at the screen's own size.
import type { MockupScreenView } from '@verity/mobile';
import { useState } from 'react';
import { Modal, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet } from 'react-native-unistyles';

import { IconButton, StatusTag, Text } from '../ui';
import { HtmlMockupPreview } from './HtmlMockupPreview';

export interface Size {
  width: number;
  height: number;
}

type HtmlScreen = Pick<MockupScreenView, 'name' | 'attachment' | 'mediaType' | 'width' | 'height'>;

/**
 * Servers before fixed viewports stored this size for every HTML screen; such a
 * screen was drawn for a scrolling page, not one screen, and keeps the
 * scrollable view it was made for.
 */
const LEGACY_HTML_SIZE: Size = { width: 840, height: 768 };

/** The fixed viewport an HTML screen was laid out in, or undefined for an image
 *  or an HTML screen from a server that did not lay out to one. */
export function fixedHtmlViewport(screen: HtmlScreen): Size | undefined {
  if (screen.mediaType !== 'text/html') return undefined;
  if (screen.width === LEGACY_HTML_SIZE.width && screen.height === LEGACY_HTML_SIZE.height)
    return undefined;
  if (screen.width <= 0 || screen.height <= 0) return undefined;
  return { width: screen.width, height: screen.height };
}

/** The factor that fits a viewport into the room available without cropping,
 *  never enlarging it beyond its own size. */
export function fitScale(viewport: Size, room: Size): number {
  if (room.width <= 0 || room.height <= 0) return 0;
  return Math.min(1, room.width / viewport.width, room.height / viewport.height);
}

/**
 * One HTML screen, whole and scaled to `room`. It takes no touches itself, so
 * a tap reaches the pressable around it and a swipe the pager.
 */
export function HtmlMockupFrame({
  sessionId,
  screen,
  viewport,
  room,
}: {
  sessionId: string;
  screen: HtmlScreen;
  viewport: Size;
  room: Size;
}) {
  const scale = fitScale(viewport, room);
  if (scale === 0) return null;
  return (
    <View
      testID={`mockup-frame-${screen.name}`}
      pointerEvents="none"
      style={[styles.frame, { width: viewport.width * scale, height: viewport.height * scale }]}
    >
      <View
        style={{
          width: viewport.width,
          height: viewport.height,
          transform: [{ scale }],
          transformOrigin: 'top left',
        }}
      >
        <HtmlMockupPreview
          sessionId={sessionId}
          attachment={screen.attachment}
          name={screen.name}
          interactive={false}
        />
      </View>
    </View>
  );
}

/** Measures the room a child gets, for frames that fit themselves into it. */
export function useRoom(): [Size, (event: LayoutChangeEvent) => void] {
  const [room, setRoom] = useState<Size>({ width: 0, height: 0 });
  return [
    room,
    (event) => {
      const { width, height } = event.nativeEvent.layout;
      setRoom((before) =>
        before.width === width && before.height === height ? before : { width, height },
      );
    },
  ];
}

/**
 * The draft to try out: full screen, at its own width where it fits, scrolling
 * and with working controls. Closing (× or the back gesture) returns to where
 * it was opened; it marks nothing.
 */
export function HtmlMockupViewer({
  sessionId,
  screen,
  viewport,
  onClose,
}: {
  sessionId: string;
  screen: HtmlScreen;
  viewport: Size;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [room, onLayout] = useRoom();
  // A desktop screen on a phone keeps its layout and scrolls sideways.
  const wide = room.width > 0 && viewport.width > room.width;
  const page = (
    <View
      style={
        wide
          ? [styles.widePage, { width: viewport.width }]
          : [styles.page, { maxWidth: viewport.width }]
      }
    >
      <HtmlMockupPreview sessionId={sessionId} attachment={screen.attachment} name={screen.name} />
    </View>
  );
  return (
    <Modal visible animationType="fade" onRequestClose={onClose}>
      <View style={[styles.viewer, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={styles.head}>
          <View style={styles.title}>
            <Text variant="row" numberOfLines={1}>
              {screen.name}
            </Text>
            <Text variant="subtitle" numberOfLines={1}>
              Scroll and tap. Marks stay in the review.
            </Text>
          </View>
          <StatusTag intent="action" label="Interactive" />
          <IconButton icon="x" accessibilityLabel="Close interactive mockup" onPress={onClose} />
        </View>
        <View style={styles.body} onLayout={onLayout}>
          {room.width === 0 ? null : wide ? (
            <ScrollView horizontal contentContainerStyle={styles.wide}>
              {page}
            </ScrollView>
          ) : (
            page
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  frame: {
    overflow: 'hidden',
    borderRadius: theme.radius.tile,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  viewer: { flex: 1, backgroundColor: theme.colors.background },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  title: { flex: 1, minWidth: 0 },
  body: { flex: 1, alignItems: 'center' },
  page: { flex: 1, width: '100%' },
  widePage: { height: '100%' },
  wide: { flexGrow: 1 },
}));
