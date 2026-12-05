import { setGestureDiagnosticsEnabled } from '../lib/gestureDiagnostics';
import { AppState, type AppStateStatus } from 'react-native';
import { renderHook, act } from '@testing-library/react-native';
import { beginSessionSwitch } from '@verity/mobile';
import { markInitialListLoad } from '../lib/sessionSwitchTiming';
import { useSwitchFrameTiming } from './useSwitchFrameTiming';
const pollingTimers = new Set<ReturnType<typeof setInterval>>();

beforeEach(() => {
  jest.useFakeTimers();
  const schedule = globalThis.setInterval;
  const cancel = globalThis.clearInterval;
  jest.spyOn(globalThis, 'setInterval').mockImplementation((callback, delay, ...args) => {
    const timer = schedule(callback, delay, ...args);
    pollingTimers.add(timer);
    return timer;
  });
  jest.spyOn(globalThis, 'clearInterval').mockImplementation((timer) => {
    if (timer !== undefined) pollingTimers.delete(timer as ReturnType<typeof setInterval>);
    cancel(timer);
  });
  setGestureDiagnosticsEnabled(true);
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
});
const mockSetActive = jest.fn();
let mockCallback: (info: { timeSincePreviousFrame: number | null }) => void;
const mockFrame = { setActive: mockSetActive };
jest.mock('react-native-reanimated', () => {
  const { useRef } = jest.requireActual('react');
  return {
    useSharedValue: (value: number) => useRef({ value }).current,
    runOnJS: (fn: unknown) => fn,
    runOnUI: (fn: unknown) => fn,
    useFrameCallback: (callback: typeof mockCallback) => {
      mockCallback = callback;
      return mockFrame;
    },
  };
});
it('reports UI frame gaps with bounded delivery and stops on list completion', async () => {
  const trace = beginSessionSwitch('frames');
  const hook = await renderHook(() => useSwitchFrameTiming(trace));
  await act(() => {
    mockCallback({ timeSincePreviousFrame: null });
    mockCallback({ timeSincePreviousFrame: 200 });
    expect(trace.phases).toHaveLength(0);
    mockCallback({ timeSincePreviousFrame: 400 });
  });
  expect(trace.phases.find((p) => p.phase === 'ui-frame-gap-max-ms')?.value).toBe(400);
  markInitialListLoad(trace);
  await act(() => jest.advanceTimersByTime(250));
  expect(mockSetActive).toHaveBeenLastCalledWith(false);
  expect(pollingTimers.size).toBe(0);
  const before = JSON.stringify(trace.phases);
  await act(() => mockCallback({ timeSincePreviousFrame: 900 }));
  // An already queued sample from the completed switch remains attributable.
  expect(trace.phases.find((p) => p.phase === 'ui-frame-gap-max-ms')?.value).toBe(900);
  expect(JSON.stringify(trace.phases)).not.toBe(before);
  await hook.unmount();
});

it('flushes a gap before the first periodic report', async () => {
  const trace = beginSessionSwitch('short');
  const hook = await renderHook<void, { completed: boolean }>(
    ({ completed }) => useSwitchFrameTiming(trace, completed),
    {
      initialProps: { completed: false },
    },
  );
  await act(() => mockCallback({ timeSincePreviousFrame: 300 }));
  expect(trace.phases).toEqual([]);
  markInitialListLoad(trace);
  await hook.rerender({ completed: true });
  expect(trace.phases.find((p) => p.phase === 'ui-frame-gap-max-ms')?.value).toBe(300);
  await hook.unmount();
});

it('retains the UI frame callback across unrelated chat renders', async () => {
  const trace = beginSessionSwitch('stable');
  const hook = await renderHook(() => useSwitchFrameTiming(trace));
  const before = mockCallback;
  await hook.rerender(undefined);
  expect(mockCallback).toBe(before);
  await hook.unmount();
});

afterEach(() => {
  setGestureDiagnosticsEnabled(false);
  jest.restoreAllMocks();
  jest.useRealTimers();
  pollingTimers.clear();
});

it('keeps frames and polling off until recording is enabled and rejects old delivery', async () => {
  setGestureDiagnosticsEnabled(false);
  const trace = beginSessionSwitch('off');
  const hook = await renderHook(() => useSwitchFrameTiming(trace));
  expect(mockSetActive).toHaveBeenLastCalledWith(false);
  expect(pollingTimers.size).toBe(0);
  await act(() => setGestureDiagnosticsEnabled(true));
  expect(mockSetActive).toHaveBeenLastCalledWith(true);
  const oldCallback = mockCallback;
  await act(() => {
    setGestureDiagnosticsEnabled(false);
    expect(mockSetActive).toHaveBeenLastCalledWith(false);
    expect(pollingTimers.size).toBe(0);
  });
  expect(mockSetActive).toHaveBeenLastCalledWith(false);
  expect(pollingTimers.size).toBe(0);
  await act(() => setGestureDiagnosticsEnabled(true));
  await act(() => oldCallback({ timeSincePreviousFrame: 900 }));
  expect(trace.phases).toEqual([]);
  await act(() => mockCallback({ timeSincePreviousFrame: 600 }));
  expect(trace.phases.find((p) => p.phase === 'ui-frame-gap-max-ms')?.value).toBe(600);
  await hook.unmount();
});

it('creates no polling timer without an open switch', async () => {
  const hook = await renderHook(() => useSwitchFrameTiming(undefined));
  expect(mockSetActive).toHaveBeenLastCalledWith(false);
  expect(pollingTimers.size).toBe(0);
  await hook.unmount();
});

it('resumes a new generation when off and on are batched', async () => {
  const trace = beginSessionSwitch('batched');
  const hook = await renderHook(() => useSwitchFrameTiming(trace));
  const oldCallback = mockCallback;
  await act(() => {
    setGestureDiagnosticsEnabled(false);
    expect(pollingTimers.size).toBe(0);
    setGestureDiagnosticsEnabled(true);
  });
  expect(mockSetActive).toHaveBeenLastCalledWith(true);
  expect(pollingTimers.size).toBe(1);
  expect(mockCallback).not.toBe(oldCallback);
  await act(() => oldCallback({ timeSincePreviousFrame: 900 }));
  expect(trace.phases).toEqual([]);
  await act(() => mockCallback({ timeSincePreviousFrame: 600 }));
  expect(trace.phases.find((p) => p.phase === 'ui-frame-gap-max-ms')?.value).toBe(600);
  await hook.unmount();
});

it('stops frame polling immediately on background and removes its listener on unmount', async () => {
  let change!: (state: AppStateStatus) => void;
  const remove = jest.fn();
  const listener = jest.spyOn(AppState, 'addEventListener').mockImplementation((_, callback) => {
    change = callback;
    return { remove };
  });
  const hook = await renderHook(() => useSwitchFrameTiming(beginSessionSwitch('background')));
  try {
    expect(pollingTimers.size).toBe(1);
    await act(() => change('background'));
    expect(mockSetActive).toHaveBeenLastCalledWith(false);
    expect(pollingTimers.size).toBe(0);
  } finally {
    await hook.unmount();
    expect(remove).toHaveBeenCalled();
    listener.mockRestore();
  }
});

it('does not flush a previous recording gap when a completed switch is recorded again', async () => {
  const trace = beginSessionSwitch('completed-generation');
  const hook = await renderHook<void, { completed: boolean }>(
    ({ completed }) => useSwitchFrameTiming(trace, completed),
    { initialProps: { completed: false } },
  );
  await act(() => mockCallback({ timeSincePreviousFrame: 300 }));
  await act(() => setGestureDiagnosticsEnabled(false));
  markInitialListLoad(trace);
  await hook.rerender({ completed: true });
  await act(() => setGestureDiagnosticsEnabled(true));
  expect(trace.phases.find((p) => p.phase === 'ui-frame-gap-max-ms')).toBeUndefined();
  expect(pollingTimers.size).toBe(0);
  await hook.unmount();
});
