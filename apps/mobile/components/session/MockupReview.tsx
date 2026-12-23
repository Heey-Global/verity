// Mockup review (design module): the agent presents rendered screens and the user
// marks each one approved or discarded, then explains in the chat. Marks start
// nothing; the user tells the agent in the chat when to build. The round arrives
// as the agent's chat message (MockupPager), the session progress line above the
// composer keeps the review reachable while the chat goes on (SessionProgress),
// and the full-screen review marks one screen at a time (MockupReviewSheet).
import type { ImageSource } from 'expo-image';
import { mockupProgress, type MockupReviewScreen, type MockupScreenView } from '@verity/mobile';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  type ScrollViewInstance,
  type ViewInstance,
  Modal,
  Pressable,
  ScrollView,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useAttachmentImageSource } from '../../hooks/useAttachmentImageSource';
import type { AttachAnchor } from '../../lib/attachMenu';
import { ActionMenu } from '../ActionMenu';
import { Icon, type IconName } from '../Icon';
import { ImageLightbox } from '../ImageLightbox';
import { Button, IconButton, StatusTag, Text } from '../ui';
import { Image } from '../ui/Image';
import {
  HtmlMockupFrame,
  HtmlMockupViewer,
  fixedHtmlViewport,
  useRoom,
  type Size,
} from './HtmlMockupFrame';
import { HtmlMockupPreview } from './HtmlMockupPreview';

type Verdict = MockupReviewScreen['verdict'];

const STATE_ICON: Record<Verdict, IconName> = {
  approved: 'check-circle',
  discarded: 'x-circle',
  open: 'circle',
};

const STATE_LABEL: Record<Verdict, string> = {
  approved: 'Approved',
  discarded: 'Discarded',
  open: 'Open',
};

/** The tone a mark is drawn in: success, attention, or faint while unmarked. */
function verdictTone(
  verdict: Verdict | undefined,
  colors: { success: string; attention: string; textFaint: string },
): string {
  return verdict === 'approved'
    ? colors.success
    : verdict === 'discarded'
      ? colors.attention
      : colors.textFaint;
}

function HtmlMockupLabel({ name }: { name: string }) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.htmlLabel}>
      <Icon name="code" size={16} color={theme.colors.textMuted} />
      <View style={styles.flex}>
        <Text variant="row" numberOfLines={1}>
          {name}
        </Text>
        <Text variant="subtitle">Interactive mockup</Text>
      </View>
    </View>
  );
}

/** A mockup picture with its loading state. A stored screen arrives through a
 *  download before it can be shown, which over a slow or relayed connection takes
 *  seconds; without a spinner the stage stays an empty dark frame that reads as
 *  broken. A failed download says so instead of spinning forever. */
function MockupImage({
  screen,
  style,
  frameStyle,
  urgent = false,
  onSource,
}: {
  screen: Pick<MockupScreenView, 'attachment' | 'mediaType' | 'name'>;
  style: object | object[];
  /** The box the image fills, when it fills its parent rather than sizing itself. */
  frameStyle?: object;
  /** The screen is in view: its download goes ahead of the others. */
  urgent?: boolean;
  onSource?: (source: ImageSource | undefined) => void;
}) {
  const { theme } = useUnistyles();
  const [failedFor, setFailedFor] = useState<string>();
  const [loadedUri, setLoadedUri] = useState<string>();
  const source = useAttachmentImageSource(
    { id: screen.attachment, mediaType: screen.mediaType },
    { onError: () => setFailedFor(screen.attachment), urgent },
  );
  const uri = source?.uri;
  const failed = failedFor === screen.attachment;
  const loaded = uri !== undefined && loadedUri === uri;
  useEffect(() => onSource?.(source), [onSource, source]);
  return (
    <View style={[styles.imageFrame, frameStyle]}>
      <Image
        source={source}
        style={style}
        contentFit="contain"
        accessibilityLabel={`${screen.name} mockup`}
        onLoad={() => setLoadedUri(uri)}
        onError={() => setFailedFor(screen.attachment)}
      />
      {loaded ? null : (
        <View style={styles.imageCover} pointerEvents="none">
          {failed ? (
            <Text variant="bodySmall" tone="muted">
              Could not load this screen
            </Text>
          ) : (
            <ActivityIndicator
              color={theme.colors.textMuted}
              accessibilityLabel={`Loading ${screen.name}`}
            />
          )}
        </View>
      )}
    </View>
  );
}

function MockupPicture({
  screen,
  style,
}: {
  screen: Pick<MockupScreenView, 'attachment' | 'mediaType' | 'name'>;
  style: object | object[];
}) {
  return <MockupImage screen={screen} style={style} />;
}

/** A screen to look at full size, with the source it was showing when tapped. */
interface Enlarged {
  name: string;
  source: ImageSource;
}

/** One screen on the review stage; a tap shows it full size in the app's image
 *  viewer, which on a phone has room the header and the mark bar take here. Not
 *  tappable until its image has a source, so a tap never opens a viewer later. */
function MockupStage({
  screen,
  inView,
  onEnlarge,
}: {
  screen: MockupScreenView;
  /** The screen the review shows now, loaded before the rest of the round. */
  inView: boolean;
  onEnlarge: (enlarged: Enlarged) => void;
}) {
  const [source, setSource] = useState<ImageSource>();
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={`Enlarge ${screen.name}`}
      accessibilityHint="Shows the screen full size"
      disabled={source === undefined}
      onPress={() => source !== undefined && onEnlarge({ name: screen.name, source })}
      style={[styles.flex, screen.verdict === 'discarded' ? styles.dimmed : null]}
    >
      <MockupImage
        screen={screen}
        style={styles.image}
        frameStyle={styles.flex}
        urgent={inView}
        onSource={setSource}
      />
    </Pressable>
  );
}

/** An HTML screen on the review stage, whole and scaled like a picture; a tap
 *  opens it to try out. */
function HtmlMockupStage({
  sessionId,
  screen,
  viewport,
  onTry,
}: {
  sessionId: string;
  screen: MockupScreenView;
  viewport: Size;
  onTry: (screen: MockupScreenView) => void;
}) {
  const [room, onLayout] = useRoom();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Try ${screen.name}`}
      accessibilityHint="Opens the interactive mockup"
      onPress={() => onTry(screen)}
      style={[styles.flex, screen.verdict === 'discarded' ? styles.dimmed : null]}
    >
      <View style={styles.room} onLayout={onLayout}>
        <HtmlMockupFrame sessionId={sessionId} screen={screen} viewport={viewport} room={room} />
      </View>
      <Text variant="footnote" tone="muted" style={styles.hint}>
        Tap to try it
      </Text>
    </Pressable>
  );
}

/** An HTML screen in the chat, scaled into the pager's fixed height. */
function HtmlMockupChatPage({
  sessionId,
  screen,
  viewport,
}: {
  sessionId: string;
  screen: MockupScreenView;
  viewport: Size;
}) {
  const [room, onLayout] = useRoom();
  return (
    <View style={[styles.page, styles.room]} onLayout={onLayout}>
      <HtmlMockupFrame sessionId={sessionId} screen={screen} viewport={viewport} room={room} />
    </View>
  );
}

/** Which page a horizontal pager settled on. */
function pageOf(event: NativeSyntheticEvent<NativeScrollEvent>, width: number): number {
  return width > 0 ? Math.round(event.nativeEvent.contentOffset.x / width) : 0;
}

/**
 * One round in the chat: one screen at full width with its name, state and
 * position dots; swipe for the next. Every screen gets the same frame height, so
 * the chat does not jump while swiping between phone and desktop screens. A tap
 * opens the full-screen review at that screen while the round is under review.
 */
export function MockupPager({
  sessionId,
  screens,
  current,
  onOpen,
}: {
  sessionId: string;
  screens: readonly MockupScreenView[];
  /** False for a round a later presentation replaced. */
  current: boolean;
  onOpen: (name: string) => void;
}) {
  const { theme } = useUnistyles();
  const [width, setWidth] = useState(0);
  const [index, setIndex] = useState(0);
  const screen = screens[Math.min(index, screens.length - 1)]!;
  const [archivedScreen, setArchivedScreen] = useState<string>();
  const tone = verdictTone(screen.verdict, theme.colors);
  // A legacy HTML screen shows its name in its label instead of the caption.
  const named = screen.mediaType !== 'text/html' || fixedHtmlViewport(screen) !== undefined;
  return (
    <View
      style={styles.pager}
      onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
    >
      <ScrollView
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(event) => setIndex(pageOf(event, width))}
      >
        {screens.map((entry) => {
          const viewport = fixedHtmlViewport(entry);
          if (viewport !== undefined && current) {
            // One live preview in the chat: the page in view; the others load
            // when swiped to, from the preview cache once seen.
            return (
              <Pressable
                key={entry.name}
                accessibilityRole="button"
                accessibilityLabel={`Review ${entry.name}`}
                accessibilityHint="Opens the full-screen review"
                onPress={() => onOpen(entry.name)}
                style={{ width }}
              >
                {entry === screen ? (
                  <HtmlMockupChatPage sessionId={sessionId} screen={entry} viewport={viewport} />
                ) : (
                  <View style={[styles.page, styles.room]}>
                    <HtmlMockupLabel name={entry.name} />
                  </View>
                )}
              </Pressable>
            );
          }
          if (entry.mediaType === 'text/html') {
            return (
              <View key={entry.name} style={{ width }}>
                {current ? (
                  <HtmlMockupLabel name={entry.name} />
                ) : (
                  <Button
                    label={entry.name}
                    icon="code"
                    variant="secondary"
                    size="compact"
                    accessibilityLabel={`View ${entry.name} mockup`}
                    onPress={() => setArchivedScreen(entry.name)}
                  />
                )}
              </View>
            );
          }
          return (
            <Pressable
              key={entry.name}
              accessibilityRole="button"
              accessibilityLabel={current ? `Review ${entry.name}` : `${entry.name} mockup`}
              accessibilityHint={current ? 'Opens the full-screen review' : undefined}
              disabled={!current}
              onPress={() => onOpen(entry.name)}
              style={{ width }}
            >
              <MockupPicture screen={entry} style={styles.page} />
            </Pressable>
          );
        })}
      </ScrollView>
      {named || screens.length > 1 || !current ? (
        <View style={styles.caption}>
          {screen.verdict !== undefined ? (
            <Icon name={STATE_ICON[screen.verdict]} size={12} color={tone} />
          ) : null}
          <Text variant="caption" numberOfLines={1} style={styles.flex}>
            {named ? `${screen.name} · ` : ''}
            {String(index + 1)} of {String(screens.length)}
            {current ? '' : ' · earlier round'}
          </Text>
        </View>
      ) : null}
      {screens.length > 1 ? <PageDots count={screens.length} index={index} /> : null}
      {archivedScreen !== undefined ? (
        <MockupReviewSheet
          sessionId={sessionId}
          visible
          screens={screens}
          title="Mockups"
          initialScreen={archivedScreen}
          deciding={false}
          error={undefined}
          onClose={() => setArchivedScreen(undefined)}
        />
      ) : null}
    </View>
  );
}

function PageDots({ count, index }: { count: number; index: number }) {
  return (
    <View style={styles.dots} accessible={false}>
      {Array.from({ length: count }, (_, dot) => (
        <View key={dot} style={[styles.dot, dot === index ? styles.dotOn : null]} />
      ))}
    </View>
  );
}

const THUMB_HEIGHT = 132;
const THUMB_MAX_WIDTH = 210;

/**
 * The screens as a row of thumbnails with name and state, for the Home item. Each
 * tile takes its screen's own shape, so a desktop screen is not squeezed into a
 * phone-sized frame; a tap opens the full-screen review.
 */
export function MockupThumbs({
  screens,
  onOpen,
}: {
  screens: readonly MockupReviewScreen[];
  onOpen: () => void;
}) {
  const { theme } = useUnistyles();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
    >
      {screens.map((screen) => {
        const ratio = screen.width / screen.height;
        const width = Math.min(THUMB_HEIGHT * ratio, THUMB_MAX_WIDTH);
        const tone = verdictTone(screen.verdict, theme.colors);
        return (
          <Pressable
            key={screen.name}
            accessibilityRole="button"
            accessibilityLabel={`Review ${screen.name}, ${STATE_LABEL[screen.verdict].toLowerCase()}`}
            onPress={onOpen}
            style={[styles.tile, { width }]}
          >
            {screen.mediaType === 'text/html' ? (
              <HtmlMockupLabel name={screen.name} />
            ) : (
              <MockupPicture
                screen={screen}
                style={[styles.thumb, { height: Math.min(THUMB_HEIGHT, width / ratio) }]}
              />
            )}
            <View style={styles.caption}>
              <Icon name={STATE_ICON[screen.verdict]} size={12} color={tone} />
              <Text variant="caption" numberOfLines={1} style={styles.flex}>
                {screen.mediaType === 'text/html' ? STATE_LABEL[screen.verdict] : screen.name}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/**
 * Full-screen review: one screen large, swipe for the next, and two equal marks
 * at the bottom. Tapping Discard or Approve marks the screen, tapping the chosen
 * one again takes the mark back; nothing is sent to the agent and no work starts.
 * The screens keep the order they were presented in.
 */
export function MockupReviewSheet({
  sessionId,
  visible,
  screens,
  title,
  initialScreen,
  deciding,
  error,
  onDecide,
  onComplete,
  onImplement,
  onClose,
}: {
  sessionId: string;
  visible: boolean;
  screens: readonly MockupScreenView[];
  /** The plan's title, shown under the screen name. */
  title: string;
  initialScreen: string | undefined;
  deciding: boolean;
  error: string | undefined;
  onDecide?: (screen: string, decision: { verdict: Verdict }) => Promise<boolean>;
  /** Ends the review without starting work, for a round that was already built. */
  onComplete?: () => Promise<void>;
  /** "Implement plan": ends the review and starts the rest of the plan. Only for
   *  the round of an accepted plan; any other round offers "End review" instead. */
  onImplement?: () => Promise<void>;
  onClose: () => void;
}) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const [index, setIndex] = useState(0);
  const [width, setWidth] = useState(0);
  const [scroller, setScroller] = useState<ScrollViewInstance | null>(null);
  const [desktop, setDesktop] = useState(true);
  const [enlarged, setEnlarged] = useState<Enlarged | undefined>(undefined);
  const [trying, setTrying] = useState<MockupScreenView | undefined>(undefined);
  const [menu, setMenu] = useState<AttachAnchor | null>(null);
  const menuAnchor = useRef<ViewInstance>(null);

  useEffect(() => {
    if (!visible) {
      // A viewer left open must not reappear over the next review.
      setEnlarged(undefined);
      setTrying(undefined);
      setDesktop(true);
      return;
    }
    const at =
      initialScreen === undefined ? -1 : screens.findIndex((s) => s.name === initialScreen);
    setIndex(Math.max(0, at));
    // Only on opening: `screens` changes with every mark.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, initialScreen]);

  useEffect(() => {
    if (scroller !== null && width > 0) scroller.scrollTo({ x: index * width, animated: false });
    // Reopening a retained modal must align its picture with the mark target.
  }, [scroller, width, index, visible]);

  const current = screens[Math.min(index, screens.length - 1)];
  // HTML from servers before fixed viewports scrolls inside its frame, which owns
  // the touch and wheel gestures, so such rounds keep explicit paging controls
  // outside the frame. Fixed-viewport screens are drawn like pictures and swipe.
  const hasHtml = screens.some(
    (screen) => screen.mediaType === 'text/html' && fixedHtmlViewport(screen) === undefined,
  );
  const isHtml = hasHtml && current?.mediaType === 'text/html';
  const tryingViewport = trying === undefined ? undefined : fixedHtmlViewport(trying);
  const canPreviewDesktop = width >= 900;
  const mark = (verdict: Exclude<Verdict, 'open'>) => {
    if (current === undefined) return;
    void onDecide?.(current.name, { verdict: current.verdict === verdict ? 'open' : verdict });
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.sheet, { paddingTop: insets.top }]}>
        <View style={styles.head}>
          <View style={styles.flex}>
            <Text variant="row" numberOfLines={1}>
              {current?.name ?? 'Mockups'}
            </Text>
            <Text variant="subtitle" numberOfLines={1}>
              {title} · {String(Math.min(index + 1, screens.length))} of {String(screens.length)}
            </Text>
          </View>
          {current?.verdict !== undefined && current.verdict !== 'open' ? (
            <StatusTag
              intent={current.verdict === 'approved' ? 'ready' : 'needsSetup'}
              label={STATE_LABEL[current.verdict]}
            />
          ) : null}
          <IconButton icon="x" accessibilityLabel="Close review" onPress={onClose} />
        </View>
        {isHtml && canPreviewDesktop ? (
          <View style={styles.viewportChoices}>
            <Button
              label="Phone"
              icon="smartphone"
              size="compact"
              variant={desktop ? 'secondary' : 'answer'}
              selected={!desktop}
              onPress={() => setDesktop(false)}
            />
            <Button
              label="Desktop"
              icon="monitor"
              size="compact"
              variant={desktop ? 'answer' : 'secondary'}
              selected={desktop}
              onPress={() => setDesktop(true)}
            />
          </View>
        ) : null}
        <View
          style={styles.flex}
          onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
        >
          {hasHtml ? (
            <View style={styles.stage}>
              {visible && current !== undefined ? (
                isHtml ? (
                  <View
                    testID="mockup-preview-viewport"
                    style={[
                      styles.htmlStage,
                      { maxWidth: desktop && canPreviewDesktop ? width : 393 },
                    ]}
                  >
                    <HtmlMockupPreview
                      sessionId={sessionId}
                      key={current.attachment}
                      attachment={current.attachment}
                      name={current.name}
                    />
                  </View>
                ) : (
                  <MockupStage screen={current} inView onEnlarge={setEnlarged} />
                )
              ) : null}
            </View>
          ) : (
            <ScrollView
              ref={setScroller}
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              onMomentumScrollEnd={(event) => setIndex(pageOf(event, width))}
            >
              {screens.map((screen, at) => {
                const viewport = fixedHtmlViewport(screen);
                return (
                  <View key={screen.name} style={[styles.stage, { width }]}>
                    {viewport === undefined ? (
                      <MockupStage screen={screen} inView={at === index} onEnlarge={setEnlarged} />
                    ) : // Live previews only around the screen in view keep the
                    // swipe smooth; a neighbour is ready before it slides in.
                    Math.abs(at - index) <= 1 ? (
                      <HtmlMockupStage
                        sessionId={sessionId}
                        screen={screen}
                        viewport={viewport}
                        onTry={setTrying}
                      />
                    ) : null}
                  </View>
                );
              })}
            </ScrollView>
          )}
        </View>
        {screens.length > 1 ? (
          <View style={styles.tally}>
            {hasHtml ? (
              <View style={styles.navigation}>
                <IconButton
                  icon="chevron-left"
                  accessibilityLabel="Previous screen"
                  disabled={index <= 0}
                  onPress={() => setIndex(index - 1)}
                />
                <PageDots count={screens.length} index={index} />
                <IconButton
                  icon="chevron-right"
                  accessibilityLabel="Next screen"
                  disabled={index >= screens.length - 1}
                  onPress={() => setIndex(index + 1)}
                />
              </View>
            ) : (
              <PageDots count={screens.length} index={index} />
            )}
            <Text variant="caption" tone="muted" numberOfLines={1}>
              {mockupProgress({
                screens: screens.map((screen) => ({
                  ...screen,
                  verdict: screen.verdict ?? 'open',
                })),
              })}
            </Text>
          </View>
        ) : null}
        {onDecide && onComplete ? (
          // One slim row, so the screen under review keeps the room: the marks, the
          // build, and "End review without building" behind More.
          <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, theme.spacing.sm) }]}>
            {error !== undefined ? (
              <Text variant="bodySmall" tone="attention">
                {error}
              </Text>
            ) : null}
            <View style={styles.actions}>
              <IconButton
                icon="x"
                // Selected, the mark reads as set; another tap takes it back.
                accessibilityLabel={current?.verdict === 'discarded' ? 'Discarded' : 'Discard'}
                active={current?.verdict === 'discarded'}
                disabled={deciding || current === undefined}
                onPress={() => mark('discarded')}
              />
              <IconButton
                icon="check"
                accessibilityLabel={current?.verdict === 'approved' ? 'Approved' : 'Approve'}
                active={current?.verdict === 'approved'}
                disabled={deciding || current === undefined}
                onPress={() => mark('approved')}
              />
              <View style={styles.flex}>
                {onImplement ? (
                  <Button
                    label="Implement plan"
                    icon="check"
                    size="compact"
                    fullWidth
                    disabled={deciding}
                    accessibilityHint="Ends the review and starts building the rest of the plan with your marks"
                    onPress={() => void onImplement()}
                  />
                ) : (
                  // Without a plan to continue, ending the review is all there is.
                  <Button
                    label="End review"
                    variant="secondary"
                    size="compact"
                    fullWidth
                    disabled={deciding}
                    accessibilityHint="Keeps the mockups and their marks; starts no work"
                    onPress={() => void onComplete()}
                  />
                )}
              </View>
              {onImplement ? (
                <View ref={menuAnchor} collapsable={false}>
                  <IconButton
                    icon="more-horizontal"
                    accessibilityLabel="More review actions"
                    disabled={deciding}
                    onPress={() =>
                      menuAnchor.current?.measureInWindow((x, y, width, height) =>
                        setMenu({ x, y, width, height }),
                      )
                    }
                  />
                </View>
              ) : null}
            </View>
          </View>
        ) : (
          <View style={{ paddingBottom: insets.bottom }} />
        )}
      </View>
      {menu && onComplete && onImplement ? (
        <ActionMenu
          anchor={menu}
          label="Review actions"
          onClose={() => setMenu(null)}
          items={[
            {
              icon: 'x-circle',
              title: 'End review without building',
              subtitle: 'For mockups already built; keeps them and their marks',
              onPress: () => {
                setMenu(null);
                void onComplete();
              },
            },
          ]}
        />
      ) : null}
      {enlarged !== undefined ? (
        <ImageLightbox
          source={enlarged.source}
          label={enlarged.name}
          onClose={() => setEnlarged(undefined)}
        />
      ) : null}
      {trying !== undefined && tryingViewport !== undefined ? (
        <HtmlMockupViewer
          sessionId={sessionId}
          screen={trying}
          viewport={tryingViewport}
          onClose={() => setTrying(undefined)}
        />
      ) : null}
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  flex: { flex: 1 },
  pager: { gap: theme.spacing.xs },
  page: {
    width: '100%',
    height: 380,
    borderRadius: theme.radius.tile,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  caption: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xs },
  dots: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: theme.spacing.xs,
    paddingVertical: theme.spacing.sm,
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.border },
  dotOn: { backgroundColor: theme.colors.action },
  sheet: { flex: 1, backgroundColor: theme.colors.background },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.md,
  },
  stage: { flex: 1, paddingHorizontal: theme.spacing.lg },
  viewportChoices: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: theme.spacing.sm,
    paddingBottom: theme.spacing.sm,
  },
  htmlStage: {
    flex: 1,
    alignSelf: 'center',
    width: '100%',
    overflow: 'hidden',
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  htmlLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    padding: theme.spacing.sm,
  },
  room: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  hint: { textAlign: 'center', paddingTop: theme.spacing.xs },
  navigation: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: theme.spacing.sm,
  },
  imageFrame: { width: '100%' },
  imageCover: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  image: {
    flex: 1,
    width: '100%',
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  tally: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: theme.spacing.sm,
  },
  bar: {
    gap: theme.spacing.sm,
    paddingTop: theme.spacing.sm,
    paddingHorizontal: theme.spacing.lg,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  actions: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  dimmed: { opacity: 0.4 },
  row: { gap: theme.spacing.sm, alignItems: 'flex-start' },
  tile: { gap: theme.spacing.xs },
  thumb: {
    width: '100%',
    borderRadius: theme.radius.tile,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
}));
