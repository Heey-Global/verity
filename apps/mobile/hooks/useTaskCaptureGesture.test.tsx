import type { GestureResponderEvent } from 'react-native';
import { renderHook } from '@testing-library/react-native';
import { useTaskCaptureGesture } from './useTaskCaptureGesture';

const touch = { nativeEvent: { identifier: 0 } } as unknown as GestureResponderEvent;

async function setup() {
  const capture = jest.fn();
  const openTasks = jest.fn();
  const { result, rerender } = await renderHook(() => useTaskCaptureGesture(capture, openTasks));
  result.current.onPressIn();
  return { result, rerender, capture, openTasks };
}

it('records on a tap, allowing slight finger movement', async () => {
  const { result, capture, openTasks } = await setup();
  expect(result.current.claimDrag(3, 4)).toBe(false);
  result.current.onPress(touch);
  expect(capture).toHaveBeenCalledTimes(1);
  expect(openTasks).not.toHaveBeenCalled();
});

it('opens tasks on a stationary hold without recording on release', async () => {
  const { result, capture, openTasks } = await setup();
  result.current.onLongPress();
  result.current.onPress(touch);
  expect(openTasks).toHaveBeenCalledTimes(1);
  expect(capture).not.toHaveBeenCalled();
});

it('does not record when a quick drag ends before the long press delay', async () => {
  const { result, capture, openTasks } = await setup();
  result.current.claimDrag(20, 0);
  result.current.onPress(touch);
  expect(capture).not.toHaveBeenCalled();
  expect(openTasks).not.toHaveBeenCalled();
});

it.each([
  [9, 0],
  [0, -9],
  [6, 6],
])(
  'suppresses hold and release after dragging by %s, %s, including after rerender',
  async (dx, dy) => {
    const { result, rerender, capture, openTasks } = await setup();
    expect(result.current.claimDrag(dx, dy)).toBe(true);
    await rerender({});
    // Returning to the starting point does not turn a drag back into a tap.
    result.current.claimDrag(0, 0);
    result.current.onLongPress();
    result.current.onPress(touch);
    expect(capture).not.toHaveBeenCalled();
    expect(openTasks).not.toHaveBeenCalled();
    result.current.onPressIn();
    result.current.onPress(touch);
    expect(capture).toHaveBeenCalledTimes(1);
  },
);

it('allows repeated accessibility activation without press-in events', async () => {
  const { result, capture, openTasks } = await setup();
  result.current.onPress();
  result.current.onPress();
  expect(capture).toHaveBeenCalledTimes(2);
  expect(openTasks).not.toHaveBeenCalled();
});

it.each(['drag', 'hold'])(
  'allows accessibility activation after a completed %s',
  async (gesture) => {
    const { result, capture } = await setup();
    if (gesture === 'drag') result.current.claimDrag(20, 0);
    else result.current.onLongPress();
    const click = { nativeEvent: {} } as unknown as GestureResponderEvent;
    result.current.onPress(click);
    result.current.onPress(click);
    expect(capture).toHaveBeenCalledTimes(2);
  },
);
