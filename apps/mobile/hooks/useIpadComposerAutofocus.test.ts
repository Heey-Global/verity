import { act, renderHook } from '@testing-library/react-native';
import { useIpadComposerAutofocus } from './useIpadComposerAutofocus';

type Transition = (event: { data: { closing: boolean } }) => void;
const mockRemove = jest.fn();
let mockTransition: Transition;
const mockNavigation = {
  addListener: jest.fn((_event: string, callback: Transition) => {
    mockTransition = callback;
    return mockRemove;
  }),
};

let mockFocused = true;
jest.mock('expo-router', () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: (effect: () => (() => void) | undefined) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => (mockFocused ? effect() : undefined), [effect, mockFocused]);
  },
}));
jest.mock('../hardwareKeyboard', () => ({
  hardwareKeyboardDetection: () => 'unknown',
  shouldPreserveComposerFocus: () => true,
}));

beforeEach(() => {
  mockFocused = true;
  jest.useFakeTimers();
  jest.clearAllMocks();
});

afterEach(() => jest.useRealTimers());

it('retries focus when the opening transition outlasts the fallback', async () => {
  const cancel = jest.fn();
  const focus = jest.fn((onFocusAttempt: () => void) => {
    onFocusAttempt();
    return cancel;
  });
  const probing = { current: false };
  const hook = await renderHook(() => useIpadComposerAutofocus(true, false, focus, probing));
  expect(probing.current).toBe(false);
  await act(() => jest.advanceTimersByTime(350));
  expect(probing.current).toBe(true);
  expect(focus).toHaveBeenCalledTimes(1);
  await act(() => mockTransition({ data: { closing: false } }));
  expect(focus).toHaveBeenCalledTimes(2);
  expect(cancel).toHaveBeenCalledTimes(1);
  await hook.unmount();
  expect(cancel).toHaveBeenCalledTimes(2);
  expect(mockRemove).toHaveBeenCalledTimes(1);
  expect(probing.current).toBe(false);
});

it('cancels the timer on an opening transition and never focuses on closing', async () => {
  const focus = jest.fn(() => jest.fn());
  const probing = { current: false };
  const hook = await renderHook(() => useIpadComposerAutofocus(true, false, focus, probing));
  await act(() => mockTransition({ data: { closing: false } }));
  await act(() => jest.advanceTimersByTime(350));
  await act(() => mockTransition({ data: { closing: true } }));
  expect(focus).toHaveBeenCalledTimes(1);
  await hook.unmount();
});

it('cancels a pending embedded-pane fallback when it unmounts', async () => {
  const focus = jest.fn(() => jest.fn());
  const probing = { current: false };
  const hook = await renderHook(() => useIpadComposerAutofocus(true, true, focus, probing));
  expect(mockNavigation.addListener).not.toHaveBeenCalled();
  await hook.unmount();
  await act(() => jest.advanceTimersByTime(350));
  expect(focus).not.toHaveBeenCalled();
});

it('cancels focus attempts when another route covers the mounted session', async () => {
  const cancel = jest.fn();
  const focus = jest.fn((onFocusAttempt: () => void) => {
    onFocusAttempt();
    return cancel;
  });
  const probing = { current: false };
  const hook = await renderHook(() => useIpadComposerAutofocus(true, false, focus, probing));
  await act(() => mockTransition({ data: { closing: false } }));
  expect(probing.current).toBe(true);
  mockFocused = false;
  await hook.rerender(undefined);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(mockRemove).toHaveBeenCalledTimes(1);
  expect(probing.current).toBe(false);
  await act(() => jest.advanceTimersByTime(350));
  expect(focus).toHaveBeenCalledTimes(1);
});

it('does not arm the keyboard probe when the composer already has focus', async () => {
  const focus = jest.fn(() => jest.fn());
  const probing = { current: false };
  const hook = await renderHook(() => useIpadComposerAutofocus(true, false, focus, probing));
  await act(() => mockTransition({ data: { closing: false } }));
  expect(focus).toHaveBeenCalledTimes(1);
  expect(probing.current).toBe(false);
  await hook.unmount();
});
