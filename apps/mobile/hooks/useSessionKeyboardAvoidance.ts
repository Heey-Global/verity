import { useCallback, useRef, useState } from 'react';
import {
  type ViewInstance,
  AppState,
  Keyboard,
  findNodeHandle,
  Platform,
  TextInput,
  useWindowDimensions,
} from 'react-native';
import { useFocusEffect, useNavigation, type NativeStackNavigationProp } from 'expo-router';
import {
  KeyboardController,
  KeyboardControllerNative,
  KeyboardEvents,
  useReanimatedKeyboardAnimation,
} from 'react-native-keyboard-controller';
import { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';

function hasFocusedKeyboard(
  visible = Keyboard.isVisible() || KeyboardController.isVisible(),
): boolean {
  // Visibility is cached from keyboard events. A detached/blurred field must
  // not keep an old "shown" value alive after navigation dismissed its keyboard.
  return visible && TextInput.State.currentlyFocusedInput() != null;
}

export function useSessionKeyboardAvoidance() {
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  const frameRef = useRef<ViewInstance>(null);
  const { height: windowHeight } = useWindowDimensions();
  const frameBottom = useSharedValue(windowHeight);
  const { height } = useReanimatedKeyboardAnimation();
  const layoutRevision = useRef(0);
  const onLayout = useCallback(() => {
    // RN's parent-relative measurements can omit the navigation header.
    // The controller measures the native host directly in window coordinates.
    const revision = ++layoutRevision.current;
    if (Platform.OS === 'web') {
      frameRef.current?.measureInWindow((_x, y, _width, frameHeight) => {
        if (revision === layoutRevision.current) frameBottom.value = y + frameHeight;
      });
      return;
    }
    const tag = findNodeHandle(frameRef.current);
    if (tag == null) return;
    return KeyboardControllerNative.viewPositionInWindow(tag)
      .then(({ y, height: frameHeight }) => {
        if (revision === layoutRevision.current) frameBottom.value = y + frameHeight;
      })
      .catch(() => {
        // Keep the last valid window measurement if navigation detached the view.
      });
  }, [frameBottom]);

  // The controller can retain the previous screen's animated height while a
  // navigation transition dismisses its keyboard. Do not inherit that gap.
  const [enabled, setEnabled] = useState(() => hasFocusedKeyboard());
  const controllerObserved = useRef(false);

  useFocusEffect(
    useCallback(() => {
      let opening = false;
      const reconcile = () =>
        setEnabled(
          hasFocusedKeyboard(
            controllerObserved.current ? KeyboardController.isVisible() : undefined,
          ) ||
            (opening && TextInput.State.currentlyFocusedInput() != null),
        );
      const onShow = (event: 'keyboardWillShow' | 'keyboardDidShow') => {
        // Navigation can interrupt opening before a queued show event reaches JS.
        // Without a focused field, the retained animation height is a blank gap.
        const focused = TextInput.State.currentlyFocusedInput() != null;
        opening = focused && event === 'keyboardWillShow';
        setEnabled(focused);
      };
      const show = (
        Platform.OS === 'ios' ? ['keyboardWillShow', 'keyboardDidShow'] : ['keyboardDidShow']
      ).map((event) =>
        Keyboard.addListener(event as 'keyboardWillShow' | 'keyboardDidShow', () => {
          // RN's cached visibility stays false until did-show. A pending
          // navigation reconciliation must not disable an opening keyboard.
          onShow(event as 'keyboardWillShow' | 'keyboardDidShow');
        }),
      );
      // The controller can receive native opening events that RN misses. Read
      // its cached visibility during reconciliation so a visible keyboard never
      // loses avoidance merely because RN's cache still reports it as hidden.
      const controllerShow = (['keyboardWillShow', 'keyboardDidShow'] as const).map((event) =>
        KeyboardEvents.addListener(event, () => {
          controllerObserved.current = true;
          onShow(event);
        }),
      );
      // Keep following the controller throughout the closing animation.
      const onHide = () => {
        opening = false;
        setEnabled(false);
      };
      const hide = Keyboard.addListener('keyboardDidHide', onHide);
      // Clearing/remounting the composer can lose RN's did-hide event. The
      // controller completes its own dismissal and must release the padding too.
      const controllerHide = KeyboardEvents.addListener('keyboardDidHide', () => {
        // Once the controller has reported visibility, prefer its cache over
        // RN's: a missed RN hide event must not resurrect dismissed padding.
        controllerObserved.current = true;
        onHide();
      });
      const appState = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          opening = false;
          reconcile();
        }
      });
      reconcile();
      const frame = requestAnimationFrame(reconcile);
      const removeTransitionListener = navigation.addListener('transitionEnd', reconcile);
      return () => {
        cancelAnimationFrame(frame);
        removeTransitionListener();
        show.forEach((listener) => listener.remove());
        controllerShow.forEach((listener) => listener.remove());
        hide.remove();
        controllerHide.remove();
        appState.remove();
        setEnabled(false);
      };
    }, [navigation]),
  );

  // One worklet owns padding both while following the keyboard and while
  // clearing stale navigation height. Separate animated styles can overwrite
  // each other: releasing a zero with `undefined` can erase the live padding.
  const frameStyle = useAnimatedStyle(
    () => ({
      paddingBottom: enabled ? Math.max(0, frameBottom.value - windowHeight - height.value) : 0,
    }),
    [enabled, windowHeight],
  );
  return { enabled, frameRef, onLayout, frameStyle };
}
