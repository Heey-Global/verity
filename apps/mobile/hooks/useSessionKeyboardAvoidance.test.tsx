import { act, renderHook } from '@testing-library/react-native';
import {
  AppState,
  type AppStateStatus,
  DeviceEventEmitter,
  Keyboard,
  Platform,
  TextInput,
} from 'react-native';
import * as ReactNative from 'react-native';
import {
  KeyboardController,
  KeyboardControllerNative,
  KeyboardEvents,
  useReanimatedKeyboardAnimation,
} from 'react-native-keyboard-controller';
import { useSessionKeyboardAvoidance } from './useSessionKeyboardAvoidance';

jest.mock('react-native-keyboard-controller', () => ({
  ...require('react-native-keyboard-controller/jest'),
  KeyboardControllerNative: { viewPositionInWindow: jest.fn() },
}));
jest.mock('react-native-reanimated', () => ({
  ...require('react-native-reanimated/mock'),
  // Keep geometry across renders, as real shared values do.
  useSharedValue: (value: unknown) => require('react').useRef({ value }).current,
}));

let mockFocused = true;
// The public RN declaration omits the null returned by TextInputState at runtime.
const noFocusedInput = null as unknown as ReturnType<typeof TextInput.State.currentlyFocusedInput>;

const mockAddTransitionListener = jest.fn();
const mockNavigation = { addListener: mockAddTransitionListener };

jest.mock('expo-router', () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: (callback: () => (() => void) | void) => {
    const React = require('react');
    React.useEffect(() => (mockFocused ? callback() : undefined), [callback, mockFocused]);
  },
}));

describe('session keyboard avoidance', () => {
  let visible: boolean;
  let controllerVisible: boolean;
  let events: Record<string, () => void>;
  let controllerEvents: Record<string, () => void>;
  let resume: (state: AppStateStatus) => void;
  let finishTransition: () => void;
  let advanceFrame: () => void;
  let removeTransitionListener: jest.Mock;
  let removals: Array<jest.Mock | jest.SpiedFunction<() => void>>;
  let cancelTransition: jest.Mock;

  beforeEach(() => {
    mockFocused = true;
    visible = false;
    controllerVisible = false;
    jest.spyOn(require('react-native'), 'findNodeHandle').mockReturnValue(1);
    jest.mocked(useReanimatedKeyboardAnimation).mockReturnValue({
      height: { value: -300 },
      progress: { value: 1 },
    } as ReturnType<typeof useReanimatedKeyboardAnimation>);
    events = {};
    controllerEvents = {};
    jest.spyOn(KeyboardEvents, 'addListener').mockImplementation((name, handler) => {
      controllerEvents[name] = () => {
        controllerVisible = name !== 'keyboardDidHide';
        handler({
          height: 0,
          duration: 0,
          timestamp: 0,
          target: 0,
          type: 'default',
          appearance: 'light',
        });
      };
      const subscription = DeviceEventEmitter.addListener(`controller:${name}`, handler);
      removals.push(jest.spyOn(subscription, 'remove'));
      return subscription;
    });
    removals = [];
    cancelTransition = jest.fn();
    removeTransitionListener = jest.fn();
    mockAddTransitionListener.mockImplementation((event: string, handler: () => void) => {
      expect(event).toBe('transitionEnd');
      finishTransition = handler;
      return removeTransitionListener;
    });
    jest.spyOn(KeyboardController, 'isVisible').mockImplementation(() => controllerVisible);
    jest.spyOn(Keyboard, 'isVisible').mockImplementation(() => visible);
    jest
      .spyOn(TextInput.State, 'currentlyFocusedInput')
      .mockReturnValue({} as NonNullable<ReturnType<typeof TextInput.State.currentlyFocusedInput>>);
    const addKeyboardListener = Keyboard.addListener.bind(Keyboard);
    jest.spyOn(Keyboard, 'addListener').mockImplementation((name, handler) => {
      events[name] = () =>
        handler({
          duration: 0,
          easing: 'keyboard',
          endCoordinates: { height: 0, width: 0, screenX: 0, screenY: 0 },
        });
      const subscription = addKeyboardListener(name, handler);
      const remove = jest.spyOn(subscription, 'remove');
      removals.push(remove);
      return subscription;
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_name, handler) => {
      resume = handler;
      const remove = jest.fn();
      removals.push(remove);
      return { remove };
    });
    jest.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      advanceFrame = () => callback(0);
      return 123;
    });
    jest.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(cancelTransition);
  });

  afterEach(() => jest.restoreAllMocks());

  it('does not inherit keyboard space when entering with no visible keyboard', async () => {
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    expect(result.current.enabled).toBe(false);
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 0 });
  });

  it('avoids a keyboard already visible before the session mounted', async () => {
    visible = true;
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    expect(result.current.enabled).toBe(true);
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 300 });
  });

  it('applies keyboard padding when opening after a hidden keyboard', async () => {
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 0 });
    await act(() => events.keyboardDidShow());
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 300 });
  });

  it.each(['native', 'controller'] as const)(
    'clears interrupted opening space when %s reports a late show without input focus',
    async (source) => {
      const { result } = await renderHook(useSessionKeyboardAvoidance);
      // Opening can be interrupted by navigation before UIKit finishes showing.
      await act(() => controllerEvents.keyboardWillShow());
      expect(result.current.frameStyle).toMatchObject({ paddingBottom: 300 });
      await act(() => finishTransition());
      jest.mocked(TextInput.State.currentlyFocusedInput).mockReturnValue(noFocusedInput);
      await act(() => {
        if (source === 'native') events.keyboardDidShow();
        else controllerEvents.keyboardDidShow();
      });
      expect(result.current.enabled).toBe(false);
      expect(result.current.frameStyle).toMatchObject({ paddingBottom: 0 });
      // A subsequent tap must still be able to open the keyboard normally.
      jest
        .mocked(TextInput.State.currentlyFocusedInput)
        .mockReturnValue(
          {} as NonNullable<ReturnType<typeof TextInput.State.currentlyFocusedInput>>,
        );
      await act(() => controllerEvents.keyboardDidShow());
      expect(result.current.frameStyle).toMatchObject({ paddingBottom: 300 });
    },
  );

  it('uses the window bottom rather than subtracting the navigation header', async () => {
    visible = true;
    const { height: windowHeight } = ReactNative.Dimensions.get('window');
    jest.mocked(KeyboardControllerNative.viewPositionInWindow).mockResolvedValue({
      x: 0,
      y: 100,
      width: 400,
      height: windowHeight - 100,
    });
    const { result, rerender } = await renderHook(useSessionKeyboardAvoidance);
    await act(async () => {
      await result.current.onLayout();
    });
    await rerender({});
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 300 });
  });

  it('avoids only the overlap for a pane ending above the window bottom', async () => {
    visible = true;
    const { height: windowHeight } = ReactNative.Dimensions.get('window');
    jest.mocked(KeyboardControllerNative.viewPositionInWindow).mockResolvedValue({
      x: 0,
      y: 100,
      width: 400,
      height: windowHeight - 200,
    });
    const { result, rerender } = await renderHook(useSessionKeyboardAvoidance);
    await act(async () => {
      await result.current.onLayout();
    });
    expect(KeyboardControllerNative.viewPositionInWindow).toHaveBeenCalledWith(1);
    await rerender({});
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 200 });
  });

  it('follows the animated height throughout opening and closing', async () => {
    visible = true;
    // Read the configured shared value without calling a hook outside React.
    const { result, rerender } = await renderHook(useSessionKeyboardAvoidance);
    const keyboard = jest.mocked(useReanimatedKeyboardAnimation).mock.results.at(-1)?.value;
    keyboard.height.value = -150;
    await rerender({});
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 150 });
    keyboard.height.value = 0;
    await rerender({});
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 0 });
  });

  it('clears live padding when hiding even if the controller retains its height', async () => {
    visible = true;
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 300 });
    await act(() => events.keyboardDidHide());
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 0 });
  });

  it('clears keyboard space when only the controller reports dismissal after sending', async () => {
    visible = true;
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 300 });
    // Remounting the cleared composer can lose RN's did-hide notification while
    // the controller still reports the completed dismissal.
    jest.mocked(TextInput.State.currentlyFocusedInput).mockReturnValue(noFocusedInput);
    await act(() => controllerEvents.keyboardDidHide?.());
    expect(result.current.enabled).toBe(false);
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 0 });
    // Tapping the remounted composer restores focus before its next opening.
    jest
      .mocked(TextInput.State.currentlyFocusedInput)
      .mockReturnValue({} as NonNullable<ReturnType<typeof TextInput.State.currentlyFocusedInput>>);
    await act(() => events[Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow']());
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 300 });
  });

  it('keeps the composer above a controller-only opening through reconciliation and resume', async () => {
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    // RN's cached visibility can remain false despite a visible native keyboard.
    await act(() => controllerEvents.keyboardWillShow?.());
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 300 });
    await act(() => controllerEvents.keyboardDidShow?.());
    await act(() => finishTransition());
    expect(result.current.enabled).toBe(true);
    await act(() => resume('active'));
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 300 });
    await act(() => controllerEvents.keyboardDidHide?.());
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 0 });
  });

  it('does not restore dismissed keyboard space from a stale RN visibility cache', async () => {
    visible = true;
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    await act(() => controllerEvents.keyboardDidHide());
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 0 });
    // Android can retain input focus after dismissal, so focus alone cannot
    // reject RN's stale visibility during a later reconciliation.
    await act(() => finishTransition());
    await act(() => resume('active'));
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 0 });
  });

  it('avoids an already visible controller keyboard when RN missed its opening', async () => {
    controllerVisible = true;
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 300 });
  });

  it('rejects controller visibility when its focused input has detached', async () => {
    controllerVisible = true;
    jest.mocked(TextInput.State.currentlyFocusedInput).mockReturnValue(noFocusedInput);
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 0 });
  });

  it('does not disable an opening iOS keyboard before cached visibility catches up', async () => {
    if (Platform.OS !== 'ios') return;
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    await act(() => events.keyboardWillShow());
    await act(() => finishTransition());
    expect(result.current.enabled).toBe(true);
    await act(() => events.keyboardDidHide());
    await act(() => finishTransition());
    expect(result.current.enabled).toBe(false);
  });

  it('rejects a cached visible keyboard after its field lost focus', async () => {
    visible = true;
    jest.mocked(TextInput.State.currentlyFocusedInput).mockReturnValue(noFocusedInput);
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    expect(result.current.enabled).toBe(false);
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 0 });
  });

  it('clears cached visibility after navigation detaches the focused field', async () => {
    visible = true;
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    jest.mocked(TextInput.State.currentlyFocusedInput).mockReturnValue(noFocusedInput);
    await act(() => finishTransition());
    expect(result.current.enabled).toBe(false);
  });

  it('follows opening and keeps avoidance until closing finishes', async () => {
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    await act(() => events[Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow']());
    expect(result.current.enabled).toBe(true);
    // A will-hide event must not snap the composer down mid-animation.
    await act(() => events.keyboardWillHide?.());
    expect(result.current.enabled).toBe(true);
    await act(() => events.keyboardDidHide());
    expect(result.current.enabled).toBe(false);
  });

  it('reconciles a dismissal during navigation without a hide event', async () => {
    visible = true;
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    await act(() => advanceFrame());
    expect(result.current.enabled).toBe(true);
    visible = false;
    await act(() => finishTransition());
    expect(result.current.enabled).toBe(false);
  });

  it('reconciles an already-detached field on the frame without a stack event', async () => {
    visible = true;
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    jest.mocked(TextInput.State.currentlyFocusedInput).mockReturnValue(noFocusedInput);
    await act(() => advanceFrame());
    expect(result.current.enabled).toBe(false);
  });

  it('catches an opening that began before the session subscribed', async () => {
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    await act(() => events.keyboardDidShow());
    expect(result.current.enabled).toBe(true);
  });

  it('reconciles visibility when returning to a retained session', async () => {
    visible = true;
    const { result, rerender } = await renderHook(useSessionKeyboardAvoidance);
    mockFocused = false;
    await rerender({});
    expect(result.current.enabled).toBe(false);
    expect(result.current.frameStyle).toMatchObject({ paddingBottom: 0 });
    visible = false;
    mockFocused = true;
    await rerender({});
    expect(result.current.enabled).toBe(false);
  });

  it('recovers after returning from the background without a hide event', async () => {
    visible = true;
    const { result } = await renderHook(useSessionKeyboardAvoidance);
    visible = false;
    await act(() => resume('background'));
    expect(result.current.enabled).toBe(true);
    await act(() => resume('active'));
    expect(result.current.enabled).toBe(false);
  });

  it('removes listeners and cancels pending reconciliation on leaving', async () => {
    const { unmount } = await renderHook(useSessionKeyboardAvoidance);
    await unmount();
    expect(cancelTransition).toHaveBeenCalledTimes(1);
    expect(removeTransitionListener).toHaveBeenCalledTimes(1);
    expect(removals).toHaveLength(Platform.OS === 'ios' ? 7 : 6);
    for (const remove of removals) expect(remove).toHaveBeenCalledTimes(1);
  });
});
