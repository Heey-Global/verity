import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  type ScrollViewInstance,
  AccessibilityInfo,
  Animated,
  Modal,
  PanResponder,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '../Icon';
import { Button } from './Button';
import { Group, ToggleRow } from './Card';
import { tint } from './tint';

// How far the sheet has to be dragged down before letting go closes it.
const DISMISS_DISTANCE = 80;
// How close to the end an anchored sheet counts as "at the newest entry".
const FOLLOW_DISTANCE = 48;

/**
 * The one bottom sheet (docs/design-system.md § 5.6): a single scrim, a grab
 * handle, a title with a close control, content built from the same components
 * as screens, and an optional footer for at most one primary action. Tapping
 * the scrim, going back, dragging the handle down or pressing close all call
 * `onClose` — unless `dismissible` is false while something is running.
 */
export function Sheet({
  visible,
  title,
  onClose,
  children,
  footer,
  showClose = true,
  dismissible = true,
  titleLeading,
  headerAction,
  anchorEnd = false,
}: {
  visible: boolean;
  title: string;
  /** A mark before the title, such as Verity's V on her panel. */
  titleLeading?: ReactNode;
  /** One icon button before the close control. */
  headerAction?: ReactNode;
  onClose: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  showClose?: boolean;
  dismissible?: boolean;
  /** A conversation: opens at its newest entry and follows new ones while the
   *  reader is at the end, without pulling back someone reading further up. */
  anchorEnd?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const { theme } = useUnistyles();
  const drag = useRef(new Animated.Value(0)).current;
  const scroll = useRef<ScrollViewInstance>(null);
  // Until the reader scrolls away from the end, growing content keeps it in view.
  const following = useRef(true);
  const placed = useRef(false);
  const settleFollowing = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    following.current =
      contentSize.height - contentOffset.y - layoutMeasurement.height < FOLLOW_DISTANCE;
  };
  useEffect(() => {
    if (!visible) {
      following.current = true;
      placed.current = false;
    }
  }, [visible]);
  const close = () => {
    if (dismissible) onClose();
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  const settle = () =>
    Animated.spring(drag, { toValue: 0, useNativeDriver: Platform.OS !== 'web' }).start();
  // A sheet closed mid-drag must not reopen shifted down.
  useEffect(() => {
    if (visible) drag.setValue(0);
  }, [visible, drag]);
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gesture) => gesture.dy > 4,
      onPanResponderMove: (_, gesture) => drag.setValue(Math.max(0, gesture.dy)),
      onPanResponderRelease: (_, gesture) => {
        if (gesture.dy > DISMISS_DISTANCE) closeRef.current();
        settle();
      },
      // A gesture taken over by the system never releases; spring back anyway.
      onPanResponderTerminate: () => settle(),
    }),
  ).current;

  return (
    // On Android a Modal is its own window; keyboard-controller only receives
    // the keyboard's insets there when the window draws behind the system bars.
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={close}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <Pressable
        style={styles.scrim}
        onPress={close}
        disabled={!dismissible}
        accessibilityRole="button"
        accessibilityLabel="Close"
        testID="sheet-scrim"
      />
      <KeyboardAvoidingView behavior="padding" style={styles.anchor} pointerEvents="box-none">
        <Animated.View
          style={[
            styles.sheet,
            { paddingBottom: insets.bottom + theme.spacing.lg },
            { transform: [{ translateY: drag }] },
          ]}
          accessibilityViewIsModal
          onAccessibilityEscape={close}
        >
          <View {...pan.panHandlers} style={styles.grabArea}>
            <View style={styles.handle} />
            <View style={styles.header}>
              {titleLeading}
              <Text style={styles.title} accessibilityRole="header">
                {title}
              </Text>
              {headerAction}
              {showClose ? (
                <Pressable
                  onPress={close}
                  disabled={!dismissible}
                  accessibilityRole="button"
                  accessibilityLabel="Close"
                  hitSlop={8}
                  style={styles.close}
                >
                  <Icon name="x" size={16} color={theme.colors.textMuted} />
                </Pressable>
              ) : null}
            </View>
          </View>
          {/* Tall content scrolls so the footer action stays reachable, also
              above the keyboard. */}
          <ScrollView
            ref={scroll}
            style={styles.scroll}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            bounces={false}
            {...(anchorEnd
              ? {
                  // Only where the reader stops scrolling decides; the sheet's own
                  // animated scroll to the end must not switch following off.
                  onScrollEndDrag: settleFollowing,
                  onMomentumScrollEnd: settleFollowing,
                  onContentSizeChange: () => {
                    if (!following.current) return;
                    // The first placement jumps; later growth scrolls visibly.
                    scroll.current?.scrollToEnd({ animated: placed.current });
                    placed.current = true;
                  },
                }
              : {})}
          >
            {children}
          </ScrollView>
          {footer !== undefined ? <View style={styles.footer}>{footer}</View> : null}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** An icon button beside a sheet's close control, drawn like it. */
export function SheetHeaderButton({
  icon,
  accessibilityLabel,
  onPress,
}: {
  icon: IconName;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const { theme } = useUnistyles();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={8}
      style={styles.close}
    >
      <Icon name={icon} size={16} color={theme.colors.textMuted} />
    </Pressable>
  );
}

/**
 * A confirmation as a compact sheet (§ 5.7): the question as the title, one
 * sentence about the consequence, Cancel and the action as a verb. Any way of
 * dismissing it cancels; only the action button confirms. While `onConfirm`
 * runs, its button spins and the sheet cannot be dismissed. If it throws, the
 * sheet stays open so the caller can show what went wrong.
 */
export function ConfirmSheet({
  visible,
  title,
  message,
  confirmLabel,
  destructive = false,
  icon,
  option,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  /** The question: "Turn off Online sharing?" */
  title: string;
  /** One sentence about the consequence. */
  message: string;
  /** A verb: "Turn off", "Remove key". */
  confirmLabel: string;
  destructive?: boolean;
  /** A badge beside the message for a consequence that must not be read past,
   *  such as a permanent delete; drawn in the warning tone when destructive. */
  icon?: IconName | undefined;
  /** One switch below the message for a choice that goes with the action. */
  option?: ConfirmOption & { value: boolean; onValueChange: (value: boolean) => void };
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}) {
  const { theme } = useUnistyles();
  // `running` follows the action, not visibility: a sheet reopened while its
  // previous action is still pending shows the spinner until that settles.
  const [running, setRunning] = useState(false);
  // State only locks the button after the next render; two taps delivered
  // before it would both start the action. The ref locks synchronously.
  const inFlight = useRef(false);
  useEffect(() => {
    if (visible) AccessibilityInfo.announceForAccessibility(`${title} ${message}`);
  }, [visible, title, message]);
  const confirm = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRunning(true);
    try {
      await onConfirm();
    } catch {
      // The caller reports the failure; the sheet stays open for another try.
    } finally {
      inFlight.current = false;
      setRunning(false);
    }
  };
  return (
    <Sheet
      visible={visible}
      title={title}
      onClose={onCancel}
      showClose={false}
      dismissible={!running}
      footer={
        <View style={styles.confirmButtons}>
          <View style={styles.confirmButton}>
            <Button
              label="Cancel"
              variant="secondary"
              onPress={onCancel}
              disabled={running}
              fullWidth
            />
          </View>
          <View style={styles.confirmButton}>
            <Button
              label={confirmLabel}
              variant={destructive ? 'destructive' : 'primary'}
              onPress={() => void confirm()}
              loading={running}
              fullWidth
            />
          </View>
        </View>
      }
    >
      {icon ? (
        <View style={styles.warning}>
          <View
            style={[
              styles.warningBadge,
              {
                backgroundColor: tint(
                  destructive ? theme.colors.attention : theme.colors.textMuted,
                  'neutral',
                ),
              },
            ]}
          >
            <Icon
              name={icon}
              size={24}
              color={destructive ? theme.colors.attention : theme.colors.textMuted}
            />
          </View>
          <Text style={[styles.message, styles.warningMessage]}>{message}</Text>
        </View>
      ) : (
        <Text style={styles.message}>{message}</Text>
      )}
      {option ? (
        <Group>
          <ToggleRow
            title={option.title}
            subtitle={option.subtitle}
            value={option.value}
            onValueChange={option.onValueChange}
            disabled={running}
          />
        </Group>
      ) : null}
    </Sheet>
  );
}

/** A switch offered with a confirmation, on or off when the sheet opens. */
export type ConfirmOption = { title: string; subtitle?: string | undefined; initial?: boolean };

/**
 * What a confirmation asks; `onConfirm` may be async (see `ConfirmSheet`) and
 * receives the option's final value when one was offered.
 */
export type ConfirmRequest = {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  icon?: IconName;
  option?: ConfirmOption;
  /**
   * Asked right after another sheet was closed: it appears once that sheet has
   * faded out, since iOS does not present a modal while another is dismissed.
   */
  afterSheet?: boolean;
  onConfirm: (option: boolean) => void | Promise<void>;
};

/**
 * A confirmation asked from an event handler, like `Alert.alert` but drawn as
 * the shared `ConfirmSheet`: call `confirm({...})`, render the returned sheet
 * once. The wording stays in place while the sheet fades out, and the sheet
 * closes once `onConfirm` settles without throwing.
 */
export function useConfirm(): [(request: ConfirmRequest) => void, ReactNode] {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const [visible, setVisible] = useState(false);
  const [chosen, setChosen] = useState(false);
  const pending = useRef<() => void>(undefined);
  useEffect(() => () => pending.current?.(), []);
  const confirm = useCallback((next: ConfirmRequest) => {
    pending.current?.();
    setRequest(next);
    setChosen(next.option?.initial ?? false);
    if (!next.afterSheet) {
      setVisible(true);
      return;
    }
    // Let the previous native modal finish its fade before opening another.
    const timer = setTimeout(() => setVisible(true), 350);
    pending.current = () => clearTimeout(timer);
  }, []);
  const sheet =
    request === null ? null : (
      <ConfirmSheet
        visible={visible}
        title={request.title}
        message={request.message}
        confirmLabel={request.confirmLabel}
        destructive={request.destructive ?? false}
        icon={request.icon}
        {...(request.option
          ? { option: { ...request.option, value: chosen, onValueChange: setChosen } }
          : {})}
        onConfirm={async () => {
          await request.onConfirm(chosen);
          setVisible(false);
        }}
        onCancel={() => setVisible(false)}
      />
    );
  return [confirm, sheet];
}

const styles = StyleSheet.create((theme) => ({
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: theme.colors.scrim },
  anchor: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    maxHeight: '90%',
    backgroundColor: theme.colors.surface,
    borderTopLeftRadius: theme.radius.card,
    borderTopRightRadius: theme.radius.card,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: theme.colors.border,
    ...theme.elevation.floating,
    shadowOffset: { width: 0, height: -theme.elevation.floating.shadowOffset.height },
  },
  grabArea: { paddingTop: theme.spacing.sm, paddingHorizontal: theme.spacing.lg },
  handle: {
    width: 38,
    height: 5,
    borderRadius: 3,
    alignSelf: 'center',
    backgroundColor: theme.colors.border,
    marginBottom: theme.spacing.md,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md },
  title: { ...theme.typography.title, color: theme.colors.text, flex: 1 },
  close: {
    width: 32,
    height: 32,
    borderRadius: theme.radius.tile,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.surfaceAlt,
  },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: {
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.md,
    gap: theme.spacing.md,
  },
  footer: { paddingHorizontal: theme.spacing.lg, paddingTop: theme.spacing.lg },
  message: { ...theme.typography.body, color: theme.colors.textMuted },
  warning: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md },
  warningBadge: {
    width: 48,
    height: 48,
    borderRadius: theme.radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  warningMessage: { flex: 1 },
  confirmButtons: { flexDirection: 'row', gap: theme.spacing.sm },
  confirmButton: { flex: 1 },
}));
