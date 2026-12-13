import type { AttachmentUpload } from '@verity/mobile';
import * as Haptics from 'expo-haptics';
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  type TextInputInstance,
  type ViewInstance,
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  Text,
  type TextInput,
  View,
} from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { shouldSubmitOnReturn } from '../../hardwareKeyboard';
import { useAttachmentImageSource } from '../../hooks/useAttachmentImageSource';
import { useAttachmentMenuAnchor } from '../../hooks/useAttachmentMenuAnchor';
import type { VoiceState } from '../../hooks/useVoiceInput';
import type { AttachAnchor } from '../../lib/attachMenu';
import type { readDroppedAttachments } from '../../lib/attachments';
import { shouldSendWebKey } from '../../lib/composerWebKey';
import { WEB_NO_FOCUS_RING } from '../../lib/webFocusRing';
import { DropZone } from '../DropZone';
import { Icon } from '../Icon';
import { PromptComposerInput } from '../PromptComposerInput';
import { usePastedSecretGuard } from './PastedSecretGuard';
import { Image as ExpoImage } from '../ui/Image';
import { tint } from '../ui/tint';

/** The most files one message carries, in a session turn and to Verity alike. */
export const MAX_ATTACHMENTS_PER_TURN = 8;

/** What the session chat hands its composer. The session owns the lock,
 *  placeholder, engine chip, knowledge toggle and keyboard height, and needs
 *  every feature that is optional here: leaving one out would silently hide
 *  Stop, disable the plus or drop, end continuous dictation, or keep a sent
 *  multi-line field from shrinking. */
export type SessionComposerProps = Omit<
  ComposerProps,
  'disabled' | 'placeholder' | 'actionsLeading' | 'knowledge' | 'flush' | 'keyboardHeight'
> &
  Required<
    Pick<
      ComposerProps,
      | 'inputRef'
      | 'sendNonce'
      | 'sending'
      | 'compact'
      | 'running'
      | 'onStop'
      | 'activityAnimating'
      | 'voiceAutoMode'
      | 'voiceCountdown'
      | 'onMicLongPress'
      | 'onPauseVoiceCountdown'
      | 'attachments'
      | 'attachingRecent'
      | 'onRemoveAttachment'
      | 'onAttach'
      | 'onDropFiles'
      | 'onDropRejected'
    >
  >;

export interface ComposerProps {
  /** The text field, so a caller can focus it (a "Custom answer" chip, issue #97). */
  inputRef?: RefObject<TextInputInstance | null>;
  value: string;
  /** Increments on each send; keys the field so it remounts at one line, since a
   * native multiline field doesn't shrink on a programmatic clear. */
  sendNonce?: number;
  onChangeText: (text: string) => void;
  onSend: () => void;
  canSend: boolean;
  sending?: boolean;
  placeholder: string;
  accessibilityLabel?: string;
  sendAccessibilityLabel?: string;
  /** The conversation can't take input (a session that can't be resumed). */
  disabled?: boolean;
  autoFocus?: boolean;
  /** Recent images are being read in; the send slot shows a spinner meanwhile. */
  attachingRecent?: boolean;
  /** A turn is in flight (#79): the empty field's send slot becomes Stop. */
  running?: boolean;
  /** Work is progressing: the activity line sweeps across the top. */
  activityAnimating?: boolean;
  onStop?: () => void;
  voiceState: VoiceState;
  voiceAutoMode?: boolean;
  voiceCountdown?: number | null;
  onMic: () => void;
  /** Hold the microphone for continuous dictation; without it holding does nothing. */
  onMicLongPress?: () => void;
  onPauseVoiceCountdown?: () => void;
  /** Sits beside the plus button, e.g. a session's engine/model chip. */
  actionsLeading?: ReactNode;
  /** Landscape phone: text and controls share one row. */
  compact?: boolean;
  /** No outer margins, for a container that pads itself (a sheet footer). */
  flush?: boolean;
  /** Height of the on-screen keyboard, `null` when none is up; decides what Return
   * does on native (see `shouldSubmitOnReturn`). Omitted, native Return inserts a
   * newline. On web, Return sends and Shift+Return inserts a newline either way. */
  keyboardHeight?: number | null;
  /** Files picked or dropped for the next message, not yet sent. */
  attachments?: readonly AttachmentUpload[];
  /** "Save to Project Knowledge" under the previews, where a project is open. */
  knowledge?: { checked: boolean; onToggle: () => void };
  /** Opens the add menu docked to the plus button; without it the button is disabled. */
  onAttach?: (anchor: AttachAnchor) => void;
  /** Attach files dropped on the composer; without it nothing can be dropped. */
  onDropFiles?: (files: Parameters<typeof readDroppedAttachments>[0]) => void;
  onDropRejected?: (errors: string[]) => void;
  onRemoveAttachment?: (index: number) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  /** The conversation's project: a pasted credential can be stored there as a secret.
   *  Without one, a pasted credential is still caught, and the person only warned. */
  secretProjectId?: string | null;
  /** The conversation this field writes to, where one view shows several in turn:
   *  what was ignored or asked in one never carries over to the next. */
  secretConversationId?: string;
}

/**
 * The composer of every conversation, a session chat and Verity's panel alike: the
 * full-width text field above a row with the plus button on the left and the
 * microphone and send button on the right, with picked attachments previewed above.
 * Sessions add their engine chip, Stop and the activity line; Verity uses the same
 * field without them, so both are learned once and improve together.
 */
export function Composer({
  inputRef,
  value,
  sendNonce = 0,
  onChangeText,
  onSend,
  canSend,
  sending = false,
  placeholder,
  accessibilityLabel = 'Message input',
  sendAccessibilityLabel = 'Send message',
  disabled = false,
  autoFocus,
  attachingRecent = false,
  running = false,
  activityAnimating = false,
  onStop,
  voiceState,
  voiceAutoMode = false,
  voiceCountdown = null,
  onMic,
  onMicLongPress,
  onPauseVoiceCountdown,
  actionsLeading,
  compact = false,
  flush = false,
  keyboardHeight,
  attachments = [],
  knowledge,
  onAttach,
  onDropFiles,
  onDropRejected,
  onRemoveAttachment,
  onFocus,
  onBlur,
  secretProjectId,
  secretConversationId,
}: ComposerProps) {
  const { theme } = useUnistyles();
  // Every way to send from this field goes through the guard, Return included.
  const secretGuard = usePastedSecretGuard({
    value,
    onChangeText,
    onSend,
    canSend: canSend && !sending,
    projectId: secretProjectId,
    conversationId: secretConversationId,
    disabled,
  });
  const send = secretGuard.send;
  const [dropActive, setDropActive] = useState(false);
  // The browser's own focus ring is removed (WEB_NO_FOCUS_RING); the card
  // shows focus in the action color instead, so keyboard users keep a cue.
  const [focused, setFocused] = useState(false);
  const onComposerFocus = useCallback(() => {
    setFocused(true);
    onFocus?.();
  }, [onFocus]);
  const onComposerBlur = useCallback(() => {
    setFocused(false);
    onBlur?.();
  }, [onBlur]);
  const attachBtnRef = useRef<ViewInstance>(null);
  // The anchor hook drops a pending measurement whenever its callback changes, so
  // it gets a stable one that reads the latest `onAttach`.
  const onAttachRef = useRef(onAttach);
  onAttachRef.current = onAttach;
  const openAnchored = useCallback((anchor: AttachAnchor) => onAttachRef.current?.(anchor), []);
  const openAttachMenu = useAttachmentMenuAnchor(attachBtnRef, openAnchored);
  const attachDisabled = disabled || onAttach === undefined;
  const onComposerKeyPress = useCallback(
    (event: Parameters<NonNullable<ComponentProps<typeof TextInput>['onKeyPress']>>[0]) => {
      if (Platform.OS === 'web' && !disabled && shouldSendWebKey(event.nativeEvent)) {
        event.preventDefault();
        // The same gate as the send button: Return never sends an empty field or
        // a message still on its way.
        if (canSend) send();
      }
    },
    [canSend, disabled, send],
  );
  const stoppable = onStop !== undefined && running && !disabled;
  // Auto-grow: let the native multiline TextInput size to its content (it grows up
  // to `maxHeight`, then scrolls). We deliberately do NOT set an explicit `height`
  // from `onContentSizeChange` — on Fabric that event only fires once at mount
  // (verified on device), so a state-driven height pins the field to one line. The
  // text padding lives on the `inputCard`, not the TextInput, so the input's content
  // width is clean and lines wrap correctly.
  return (
    <DropZone
      enabled={
        onDropFiles !== undefined && !disabled && attachments.length < MAX_ATTACHMENTS_PER_TURN
      }
      maxFiles={Math.max(0, MAX_ATTACHMENTS_PER_TURN - attachments.length)}
      onFiles={(files) => onDropFiles?.(files)}
      onRejected={(errors) => onDropRejected?.(errors)}
      onActiveChange={setDropActive}
    >
      <InputActivityLine running={activityAnimating && !disabled} />
      {dropActive ? (
        <View pointerEvents="none" style={styles.inputDropHint}>
          <Icon name="paperclip" size={18} color={theme.colors.action} />
          <Text style={styles.inputDropHintText}>Drop files to attach</Text>
        </View>
      ) : null}
      {attachments.length > 0 ? (
        <>
          <AttachmentPreviews
            attachments={attachments}
            flush={flush}
            onRemove={(index) => onRemoveAttachment?.(index)}
          />
          {knowledge ? (
            <Pressable
              onPress={knowledge.onToggle}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: knowledge.checked }}
              style={styles.knowledgeAttachmentToggle}
            >
              <Icon
                name={knowledge.checked ? 'check-square' : 'square'}
                size={16}
                color={knowledge.checked ? theme.colors.action : theme.colors.textMuted}
              />
              <Text style={styles.knowledgeAttachmentToggleText}>Save to Project Knowledge</Text>
            </Pressable>
          ) : null}
        </>
      ) : null}
      {secretGuard.hint}
      {/* Two-tier layout (like the Claude app): the text field spans the FULL width
        on top, and the action buttons sit in a row UNDERNEATH it — so the field is
        never squeezed between inline buttons. Padding lives on this card (not the
        TextInput) so the input's content-size measurement isn't skewed (RN#35234). */}
      <View
        style={[
          styles.inputCard,
          flush && styles.inputCardFlush,
          compact && styles.inputCardCompact,
          dropActive ? styles.inputCardDropActive : null,
          Platform.OS === 'web' && focused && !dropActive ? styles.inputCardFocused : null,
        ]}
      >
        <PromptComposerInput
          key={Platform.OS === 'web' ? 'web-composer' : sendNonce}
          ref={inputRef}
          style={[styles.input, compact && styles.inputCompact, WEB_NO_FOCUS_RING]}
          value={value}
          onChangeText={onChangeText}
          containerStyle={compact ? styles.inputContainerCompact : undefined}
          submitOnReturn={keyboardHeight !== undefined && shouldSubmitOnReturn(keyboardHeight)}
          onSend={send}
          onKeyPress={onComposerKeyPress}
          onFocus={onComposerFocus}
          onBlur={onComposerBlur}
          placeholder={placeholder}
          placeholderTextColor={theme.colors.textFaint}
          editable={!disabled}
          autoFocus={autoFocus}
          keyboardAppearance="dark"
          accessibilityLabel={accessibilityLabel}
        />
        <View style={[styles.actionRow, compact && styles.actionRowCompact]}>
          <View style={styles.actionRowLeft}>
            <Pressable
              ref={attachBtnRef}
              style={styles.iconButton}
              onPress={openAttachMenu}
              disabled={attachDisabled}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityState={{ disabled: attachDisabled }}
              accessibilityLabel="Add content or connect a service"
            >
              <Icon
                name="plus"
                size={22}
                color={attachDisabled ? theme.colors.textFaint : theme.colors.textMuted}
              />
            </Pressable>
            {actionsLeading}
          </View>
          <View style={styles.actionRowRight}>
            {attachingRecent && stoppable ? <StopButton onStop={onStop} /> : null}
            <MicButton
              voiceState={voiceState}
              autoMode={voiceAutoMode}
              countdown={voiceCountdown}
              onMic={onMic}
              onLongPress={onMicLongPress}
              onPauseCountdown={onPauseVoiceCountdown}
              disabled={disabled}
            />
            {attachingRecent ? (
              <ActivityIndicator accessibilityLabel="Loading images" color={theme.colors.action} />
            ) : stoppable && !canSend && !sending ? (
              <StopButton onStop={onStop} />
            ) : (
              <Pressable
                style={[styles.sendButton, canSend ? null : styles.sendButtonDisabled]}
                onPress={send}
                disabled={!canSend}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityState={{ disabled: !canSend }}
                accessibilityLabel={sendAccessibilityLabel}
              >
                <Icon
                  name="arrow-up"
                  size={22}
                  color={canSend ? theme.colors.onAction : theme.colors.textMuted}
                />
              </Pressable>
            )}
          </View>
        </View>
      </View>
      {secretGuard.sheets}
    </DropZone>
  );
}

// A non-image attachment shown as a chip: a file glyph over its (truncated) name.
export function FilePreview({ name }: { name: string }) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.previewFile} accessibilityLabel={`File ${name}`}>
      <Icon name="file" size={20} color={theme.colors.textMuted} />
      <Text style={styles.previewFileName} numberOfLines={2}>
        {name}
      </Text>
    </View>
  );
}

export function AttachmentImage({
  attachment,
  ...props
}: Omit<ComponentProps<typeof ExpoImage>, 'source'> & {
  attachment: { id?: string; data?: string; uri?: string; mediaType: string };
}) {
  const source = useAttachmentImageSource(attachment);
  return <ExpoImage {...props} source={source} />;
}

// The strip of picked-but-not-yet-sent images above the input: horizontally
// scrollable thumbnails, each with a remove (×) button (rendered via expo-image
// from a data URI — see attachmentSource).
function AttachmentPreviews({
  attachments,
  flush,
  onRemove,
}: {
  attachments: readonly AttachmentUpload[];
  flush: boolean;
  onRemove: (index: number) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={[styles.previewStrip, flush && styles.previewStripFlush]}
      keyboardShouldPersistTaps="handled"
    >
      {attachments.map((a, i) => (
        <View key={i} style={styles.previewItem}>
          {a.kind === 'file' ? (
            <FilePreview name={a.fileName} />
          ) : (
            <AttachmentImage
              attachment={a}
              style={styles.previewImage}
              contentFit="cover"
              accessibilityLabel={`Attachment ${String(i + 1)}`}
            />
          )}
          <Pressable
            style={styles.previewRemove}
            onPress={() => onRemove(i)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`Remove attachment ${String(i + 1)}`}
          >
            <Text style={styles.previewRemoveGlyph}>×</Text>
          </Pressable>
        </View>
      ))}
    </ScrollView>
  );
}

function InputActivityLine({ running }: { running: boolean }) {
  const { theme } = useUnistyles();
  const [width, setWidth] = useState(0);
  const progress = useRef(new Animated.Value(0)).current;
  const isPad = Platform.OS === 'ios' && Platform.isPad;
  const segmentWidth = 86;

  // The sweep runs across the full composer width in a fixed time. On the much
  // wider iPad composer that fixed duration reads as fast and dominant. There,
  // scale the duration with the travelled distance so the segment keeps a calm,
  // near-constant velocity regardless of width, biased a little slower. iPhone
  // keeps the original fixed 1400ms feel untouched.
  const duration = isPad
    ? Math.round(Math.min(5200, Math.max(2800, (segmentWidth + width) * 4.5)))
    : 1400;

  useEffect(() => {
    if (!running) {
      progress.stopAnimation();
      progress.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration,
        easing: Easing.linear,
        useNativeDriver: Platform.OS !== 'web',
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [progress, running, duration]);

  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [-segmentWidth, Math.max(width, 1)],
  });

  return (
    <View
      pointerEvents="none"
      style={styles.inputActivityTrack}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      {running ? (
        <Animated.View
          style={[
            Platform.OS === 'web'
              ? {
                  height: 2,
                  borderRadius: theme.radius.pill,
                  backgroundColor: theme.colors.signature,
                  opacity: 0.8,
                }
              : styles.inputActivitySegment,
            isPad ? { opacity: 0.55 } : null,
            { width: segmentWidth, transform: [{ translateX }] },
          ]}
        />
      ) : null}
    </View>
  );
}

// The Stop button (#79), shown in the send-slot only while a turn is in flight.
// It uses the same fixed active surface as recording dictation, so the state
// changes color but never changes the action row's footprint.
function StopButton({ onStop }: { onStop: () => void }) {
  return (
    <Pressable
      style={({ pressed }) => [styles.stopButton, pressed ? styles.stopButtonPressed : null]}
      onPress={onStop}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel="Agent is working — tap to stop"
    >
      <View style={styles.activeActionFill}>
        <View style={styles.stopSquare} />
      </View>
    </Pressable>
  );
}

// The voice button: a microphone when idle, always pressable — tap to start live
// dictation, tap again to finish. While recording it shows a check glyph (not a
// stop square) so it stays distinct from the agent Stop button, since finishing
// dictation keeps the transcribed text rather than discarding it. Recording uses a
// fixed active surface matching Stop; there is no size change or pulsing effect.
function MicButton({
  voiceState,
  autoMode,
  countdown,
  onMic,
  onLongPress,
  onPauseCountdown,
  disabled,
}: {
  voiceState: VoiceState;
  autoMode: boolean;
  countdown: number | null;
  onMic: () => void;
  onLongPress: (() => void) | undefined;
  onPauseCountdown: (() => void) | undefined;
  disabled?: boolean;
}) {
  const { theme } = useUnistyles();
  const recording = voiceState === 'recording';
  const activationScale = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!autoMode) return;
    activationScale.setValue(0.82);
    Animated.spring(activationScale, { toValue: 1, useNativeDriver: true }).start();
  }, [activationScale, autoMode]);
  return (
    <Pressable
      style={styles.iconButton}
      onPress={() => {
        if (countdown !== null) {
          onPauseCountdown?.();
          return;
        }
        if (autoMode) {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        }
        onMic();
      }}
      onLongPress={
        onLongPress
          ? () => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
              onLongPress();
            }
          : undefined
      }
      delayLongPress={600}
      disabled={disabled}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled), busy: recording }}
      accessibilityLabel={
        countdown !== null
          ? 'Pause automatic send'
          : autoMode
            ? 'Stop continuous dictation'
            : recording
              ? 'Stop dictation'
              : onLongPress
                ? 'Start voice dictation; hold for continuous dictation'
                : 'Start voice dictation'
      }
    >
      {recording ? (
        <Animated.View
          style={[
            styles.activeActionFill,
            autoMode && styles.voiceAutoActionFill,
            { transform: [{ scale: activationScale }] },
          ]}
        >
          {countdown !== null ? (
            <Text style={{ color: theme.colors.background, fontFamily: theme.fonts.bold }}>
              {countdown}
            </Text>
          ) : autoMode ? (
            <Icon name="mic" size={20} color={theme.colors.background} />
          ) : (
            <Icon name="check" size={20} color={theme.colors.background} />
          )}
        </Animated.View>
      ) : (
        <Icon
          name="mic"
          size={22}
          color={disabled ? theme.colors.textFaint : theme.colors.textMuted}
        />
      )}
      {autoMode && recording ? <View style={styles.voiceAutoDot} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  inputDropHint: {
    // Just a centered "Drop files to attach" label — no tinted bar or blue
    // underline above the field, so the drop-active accent stays on the text
    // field itself (see inputCardDropActive) rather than as a separate line.
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.sm,
  },
  inputDropHintText: {
    color: theme.colors.text,
    fontSize: theme.typography.bodySmall.fontSize,
    fontFamily: theme.fonts.semibold,
  },
  inputActivityTrack: {
    position: 'absolute',
    top: -1,
    left: 0,
    right: 0,
    height: 2,
    overflow: 'hidden',
  },
  inputActivitySegment: {
    height: 2,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.signature,
    opacity: 0.8,
  },
  // The rounded input card holding the full-width text field stacked above the
  // action row (two-tier, like the Claude app). Padding lives here, not on the
  // TextInput (RN#35234 content-size skew).
  inputCard: {
    marginHorizontal: theme.spacing.md,
    marginTop: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
    paddingTop: theme.spacing.sm,
    paddingBottom: theme.spacing.xs,
    // Breathing room between the text field and the button row underneath.
    gap: 10,
    borderRadius: theme.radius.lg,
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  inputCardFlush: {
    marginHorizontal: 0,
    marginTop: 0,
  },
  // The landscape composer uses the phone's width to recover vertical transcript
  // space: text and controls share one row instead of stacking into two tiers.
  inputCardCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 4,
    paddingTop: 3,
    paddingBottom: 3,
    gap: theme.spacing.sm,
  },
  inputCardFocused: {
    borderColor: theme.colors.action,
  },
  inputCardDropActive: {
    borderColor: theme.colors.action,
    backgroundColor: tint(theme.colors.action, 'neutral'),
  },
  // The button row under the text field: plus (and an engine chip) on the left,
  // mic + Send/Stop right.
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  actionRowCompact: {
    flexShrink: 0,
    justifyContent: 'flex-start',
    gap: theme.spacing.sm,
  },
  actionRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    // Let a chip truncate rather than shove the right-hand buttons off-screen.
    flexShrink: 1,
  },
  actionRowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
  },
  // Horizontal strip of picked-but-unsent image thumbnails above the input row.
  previewStrip: {
    flexDirection: 'row',
    gap: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
    paddingTop: theme.spacing.sm,
  },
  previewStripFlush: {
    paddingHorizontal: 0,
    paddingBottom: theme.spacing.sm,
  },
  knowledgeAttachmentToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 16,
    paddingVertical: 7,
  },
  knowledgeAttachmentToggleText: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.subtitle.fontSize,
  },
  previewItem: {
    width: 64,
    height: 64,
  },
  previewImage: {
    width: 64,
    height: 64,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  // A file attachment's chip: same 64×64 footprint as a thumbnail, icon over name.
  previewFile: {
    width: 64,
    height: 64,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    padding: 4,
  },
  previewFileName: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.footnote.fontSize,
    textAlign: 'center',
  },
  // The round × badge pinned to a thumbnail's top-right corner.
  previewRemove: {
    position: 'absolute',
    top: -6,
    right: -6,
    width: 20,
    height: 20,
    borderRadius: theme.radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  previewRemoveGlyph: {
    color: theme.colors.text,
    fontSize: theme.typography.bodySmall.fontSize,
    lineHeight: 16 * theme.fontScale,
    fontFamily: theme.fonts.bold,
  },
  input: {
    color: theme.colors.text,
    fontFamily: theme.fonts.regular,
    fontSize: theme.typography.row.fontSize,
    lineHeight: 21 * theme.fontScale,
    // One comfortable line tall when empty; native multiline grows up to maxHeight
    // (~8 lines) then scrolls. No explicit height (RN#35234) and full width (stretches
    // in the column card), so the field is no longer squeezed by inline buttons.
    minHeight: 24,
    maxHeight: 21 * 8,
    padding: 0,
    paddingTop: 2,
    textAlignVertical: 'top',
  },
  inputContainerCompact: {
    flex: 1,
    minWidth: 80,
  },
  inputCompact: {
    maxHeight: 21 * 3,
  },
  // Action-slot + attach buttons share one clear circular footprint; the visible
  // button matches its tap target so edge taps are less surprising.
  iconButton: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  sendButton: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.action,
  },
  sendButtonDisabled: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  // Stop button (#79): same 40px touch footprint as Send/Mic, with a smaller
  // active fill so the white state does not look visually larger than idle.
  stopButton: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  stopButtonPressed: {
    opacity: 0.8,
  },
  activeActionFill: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.text,
  },
  voiceAutoActionFill: {
    backgroundColor: theme.colors.action,
  },
  voiceAutoDot: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 9,
    height: 9,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.action,
    borderWidth: 1,
    borderColor: theme.colors.background,
  },
  stopSquare: {
    width: 11,
    height: 11,
    borderRadius: 2.5,
    backgroundColor: theme.colors.background,
  },
}));
