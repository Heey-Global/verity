import { useCallback, type RefObject } from 'react';
import { useFocusEffect, useNavigation, type NativeStackNavigationProp } from 'expo-router';
import { hardwareKeyboardDetection, shouldPreserveComposerFocus } from '../hardwareKeyboard';

export function useIpadComposerAutofocus(
  enabled: boolean,
  embedded: boolean | undefined,
  focusComposer: (onFocusAttempt: () => void) => () => void,
  probing: RefObject<boolean>,
) {
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  useFocusEffect(
    useCallback(() => {
      if (!enabled || !shouldPreserveComposerFocus()) return;
      let cancelFocus: (() => void) | undefined;
      const focus = () => {
        cancelFocus?.();
        if (!shouldPreserveComposerFocus()) return;
        cancelFocus = focusComposer(() => {
          probing.current = hardwareKeyboardDetection() === 'unknown';
        });
      };
      // Inline panes have no opening transition. The timeout also covers a stack
      // route mounted without an animation.
      const fallback = setTimeout(focus, 350);
      const removeTransitionListener = embedded
        ? undefined
        : navigation.addListener('transitionEnd', ({ data }) => {
            clearTimeout(fallback);
            if (data.closing) cancelFocus?.();
            else focus();
          });
      return () => {
        clearTimeout(fallback);
        removeTransitionListener?.();
        cancelFocus?.();
        probing.current = false;
      };
    }, [enabled, embedded, focusComposer, navigation, probing]),
  );
}
