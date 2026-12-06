import { act, renderHook } from '@testing-library/react-native';
import { type ViewInstance, AppState } from 'react-native';
import { measure, scrollTo, withSpring, type AnimatedRef } from 'react-native-reanimated';
import { exportGestureDiagnostics, setGestureDiagnosticsEnabled } from '../lib/gestureDiagnostics';
import { useProjectReorder, useProjectRowDrag, useSessionDragOrder } from './useProjectReorder';

let mockFrame: (frame: { timeSincePreviousFrame: number }) => void;
jest.mock('react-native-reanimated', () => {
  const { useRef } = jest.requireActual<typeof import('react')>('react');
  return {
    ...jest.requireActual('react-native-reanimated/mock'),
    useReducedMotion: () => false,
    withSpring: jest.fn((value: number) => value),
    measure: jest.fn(),
    scrollTo: jest.fn(),
    useAnimatedRef: () =>
      useRef(
        Object.assign(
          jest.fn(() => ({})),
          { current: null },
        ),
      ).current,
    useSharedValue: <T,>(value: T) => useRef({ value }).current,
    useDerivedValue: <T,>(processor: () => T) => {
      const latest = useRef(processor);
      latest.current = processor;
      return useRef({
        get value() {
          return latest.current();
        },
      }).current;
    },
    useAnimatedStyle: (processor: () => Record<string, unknown>) => {
      const latest = useRef(processor);
      latest.current = processor;
      return useRef(
        new Proxy(
          {},
          {
            get: (_target, key) => latest.current()[key as string],
            ownKeys: () => Reflect.ownKeys(latest.current()),
            getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
          },
        ),
      ).current;
    },
    useAnimatedScrollHandler: (handler: unknown) => useRef(handler).current,
    useFrameCallback: (handler: typeof mockFrame) => {
      mockFrame = handler;
    },
  };
});
jest.mock('expo-haptics', () => ({
  ImpactFeedbackStyle: { Medium: 'medium' },
  impactAsync: jest.fn(() => Promise.resolve()),
}));
const order = ['control', 'a', 'b', 'c'];
const rect = (pageY: number, height = 60) => ({ x: 0, y: 0, pageX: 20, pageY, width: 300, height });

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
});
afterEach(async () => {
  await act(() => setGestureDiagnosticsEnabled(false));
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function setup(id = 'c', top = 280, initialOrder = order, visibleIds = initialOrder) {
  const onDrop = jest.fn();
  const hook = await renderHook(() =>
    useProjectReorder({
      order: initialOrder,
      sortable: initialOrder.filter((key) => key !== 'control'),
      onDrop,
    }),
  );
  const refs = visibleIds.map((key) => ({
    id: key,
    row: (() => ({})) as AnimatedRef<ViewInstance>,
    handle: (() => ({})) as AnimatedRef<ViewInstance>,
    slot: (() => ({})) as AnimatedRef<ViewInstance>,
  }));
  let unregister = () => {};
  let scrollY = 0;
  await act(() => {
    for (const entry of refs) {
      const remove = hook.result.current.register(entry);
      if (entry.id === id) unregister = remove;
      hook.result.current.reportCompactHeight(entry.id, 60);
    }
    hook.result.current.onViewportLayout(600);
  });
  jest.mocked(measure).mockImplementation((ref) => {
    if (Object.is(ref, hook.result.current.hostRef)) return rect(100, 600);
    const index = refs.findIndex((entry) => Object.is(ref, entry.slot));
    if (index >= 0) return rect(100 + index * 60 - scrollY);
    const picked = refs.find((entry) => entry.id === id)!;
    return Object.is(ref, picked.row)
      ? rect(top, 300)
      : Object.is(ref, picked.handle)
        ? rect(top)
        : null;
  });
  const start = async () =>
    await act(() =>
      hook.result.current.gesture.handlers.onStart?.({
        absoluteX: 100,
        absoluteY: top + 20,
      } as never),
    );
  const move = async (absoluteY: number) =>
    await act(() =>
      hook.result.current.gesture.handlers.onUpdate?.({ absoluteX: 100, absoluteY } as never),
    );
  const end = async (success = true) =>
    await act(() => hook.result.current.gesture.handlers.onFinalize?.({} as never, success));
  const scroll = async (y: number) => {
    scrollY = y;
    await act(() => hook.result.current.onScroll({ contentOffset: { y } } as never));
  };
  const style = async () => {
    await hook.rerender({});
    return hook.result.current.overlayStyle;
  };
  return {
    hook,
    onDrop,
    start,
    move,
    end,
    scroll,
    style,
    unregister: async () => await act(unregister),
  };
}

it('disables native pickup while the project list is hidden and restores it on return', async () => {
  const { result, rerender } = await renderHook(
    ({ enabled }: { enabled: boolean }) =>
      useProjectReorder({ order, sortable: ['a', 'b', 'c'], onDrop: jest.fn(), enabled }),
    { initialProps: { enabled: false } },
  );
  expect(result.current.gesture.config.enabled).toBe(false);
  await rerender({ enabled: true });
  expect(result.current.gesture.config.enabled).toBe(true);
  await rerender({ enabled: false });
  expect(result.current.gesture.config.enabled).toBe(false);
});

it('keeps a bottom pickup at its screen position across collapse, recycling and continued movement', async () => {
  const test = await setup();
  await test.scroll(900);
  await test.start();
  expect(test.hook.result.current.draggingId).toBe('c');
  expect(await test.style()).toMatchObject({ top: 180, left: 0, width: 300, opacity: 1 });
  // The real list may discard every measured cell after its content shrinks.
  const viewportGesture = test.hook.result.current.gesture;
  await test.unregister();
  expect(test.hook.result.current.gesture).toBe(viewportGesture);
  await test.scroll(0);
  expect(await test.style()).toMatchObject({ top: 180 });
  await test.move(180);
  expect(await test.style()).toMatchObject({ top: 180, transform: [{ translateY: -120 }] });
  expect(test.hook.result.current.drag.value?.order).toEqual(['control', 'c', 'a', 'b']);
  await test.end();
  expect(test.onDrop).toHaveBeenCalledWith(['control', 'c', 'a', 'b']);
  expect(test.hook.result.current.draggingId).toBeNull();
  expect(await test.style()).toMatchObject({ opacity: 0 });
  await test.end();
  expect(test.onDrop).toHaveBeenCalledTimes(1);
});

it('preserves the grab point for a top pickup while the list moves underneath it', async () => {
  const test = await setup('a', 160);
  await test.start();
  await test.scroll(25);
  expect(await test.style()).toMatchObject({ top: 60 });
  await test.move(270);
  expect(await test.style()).toMatchObject({ top: 60, transform: [{ translateY: 90 }] });
  await test.end();
  expect(test.onDrop).toHaveBeenCalledWith(['control', 'b', 'c', 'a']);
});

it('does not pick up pinned rows or a press outside the measured header', async () => {
  const pinned = await setup('control');
  await pinned.start();
  expect(pinned.hook.result.current.draggingId).toBeNull();
  await pinned.hook.unmount();
  const test = await setup();
  jest.mocked(measure).mockReturnValue(null);
  await test.start();
  expect(test.hook.result.current.draggingId).toBeNull();
});

it('unlocks after cancellation without saving and allows the next pickup', async () => {
  const test = await setup();
  await test.start();
  await test.move(180);
  await test.end(false);
  expect(test.onDrop).not.toHaveBeenCalled();
  expect(test.hook.result.current.draggingId).toBeNull();
  await test.start();
  expect(test.hook.result.current.draggingId).toBe('c');
  await test.end();
  expect(test.onDrop).toHaveBeenCalledTimes(1);
});

it('recovers a lost native finalize after the last touch ends', async () => {
  const test = await setup();
  await test.start();
  await act(() =>
    test.hook.result.current.gesture.handlers.onTouchesUp?.({} as never, {} as never),
  );
  await act(() => jest.advanceTimersByTime(250));
  expect(test.hook.result.current.draggingId).toBeNull();
  expect(test.onDrop).not.toHaveBeenCalled();
  await test.start();
  expect(test.hook.result.current.draggingId).toBe('c');
});

it('does not let an old release timeout cancel a newer pickup', async () => {
  const test = await setup();
  await test.start();
  await act(() =>
    test.hook.result.current.gesture.handlers.onTouchesUp?.({} as never, {} as never),
  );
  await test.end();
  await test.start();
  await act(() => jest.advanceTimersByTime(250));
  expect(test.hook.result.current.draggingId).toBe('c');
});

it('cancels when the app backgrounds instead of leaving a locked list on return', async () => {
  const subscribe = jest.spyOn(AppState, 'addEventListener');
  const test = await setup();
  await test.start();
  await act(() => subscribe.mock.calls.at(-1)![1]('background'));
  expect(test.hook.result.current.draggingId).toBeNull();
  expect(test.onDrop).not.toHaveBeenCalled();
});

it('scrolls toward offscreen destinations without moving the overlay', async () => {
  const test = await setup('c', 650);
  await test.start();
  await act(() => test.hook.result.current.onContentSizeChange(300, 1200));
  await act(() => mockFrame({ timeSincePreviousFrame: 16 }));
  expect(scrollTo).toHaveBeenCalledWith(test.hook.result.current.listRef, 0, 7.2, false);
  await test.scroll(7.2);
  expect(await test.style()).toMatchObject({ top: 550 });
  await act(() => test.hook.result.current.onContentSizeChange(300, 480));
  jest.mocked(scrollTo).mockClear();
  await test.scroll(0);
  await act(() => mockFrame({ timeSincePreviousFrame: 16 }));
  expect(scrollTo).not.toHaveBeenCalled();
});

it('uses a hidden slot for the selected row and a visible independent copy', async () => {
  const test = await setup();
  await test.start();
  const row = await renderHook(
    ({ floating }: { floating: boolean }) =>
      useProjectRowDrag({
        id: 'c',
        reorder: test.hook.result.current,
        renderedOrder: order,
        enabled: false,
        floating,
      }),
    { initialProps: { floating: false } },
  );
  expect(row.result.current.style).toMatchObject({ opacity: 0 });
  await row.rerender({ floating: true });
  expect(row.result.current.style).toMatchObject({ opacity: 1 });
});

it('leaves session content and header actions to their own gestures', async () => {
  const test = await setup();
  const fail = jest.fn();
  const down = async (absoluteY: number) =>
    await act(() =>
      test.hook.result.current.gesture.handlers.onTouchesDown?.(
        { allTouches: [{ absoluteX: 100, absoluteY }] } as never,
        { fail } as never,
      ),
    );
  await down(300);
  expect(fail).not.toHaveBeenCalled();
  await down(400);
  expect(fail).toHaveBeenCalledTimes(1);
});

it('records whether it holds or releases a touch only while gesture recording is on', async () => {
  const test = await setup();
  const down = async (absoluteY: number) =>
    await act(() =>
      test.hook.result.current.gesture.handlers.onTouchesDown?.(
        { allTouches: [{ absoluteX: 100, absoluteY }] } as never,
        { fail: jest.fn() } as never,
      ),
    );
  await down(300);
  expect(exportGestureDiagnostics().events).toEqual([]);
  await act(() => setGestureDiagnosticsEnabled(true));
  await down(300);
  await down(400);
  expect(exportGestureDiagnostics().events).toMatchObject([
    {
      source: 'reorder',
      event: 'touch-down-hold',
      detail: { target: 'project', excluded: false, headers: 4 },
    },
    { source: 'reorder', event: 'touch-down-fail', detail: { excluded: false } },
  ]);
});

it('uses visible slot measurements even when earlier rows have never mounted', async () => {
  const longOrder = ['control', ...Array.from({ length: 80 }, (_, index) => `p${index}`)];
  const test = await setup('p79', 280, longOrder, ['p40', 'p41', 'p79']);
  await test.start();
  await test.move(180);
  await test.end();
  const saved = test.onDrop.mock.calls[0]![0] as string[];
  expect(saved.indexOf('p79')).toBe(longOrder.indexOf('p41'));
  expect(saved[saved.indexOf('p79') + 1]).toBe('p41');
  expect(saved.filter((id) => id !== 'p79')).toEqual(longOrder.filter((id) => id !== 'p79'));
});

// An unfinished spring must not survive the layout move and displace the row
// for a second time. Model the residual rather than making springs immediate.
it('removes a neighbour displacement in the same render that commits its new slot', async () => {
  const test = await setup('a', 160);
  await test.start();
  await test.move(300);
  jest.mocked(withSpring).mockImplementation((value) => Number(value) - 15);
  const row = await renderHook(
    ({ renderedOrder }: { renderedOrder: readonly string[] }) =>
      useProjectRowDrag({
        id: 'b',
        reorder: test.hook.result.current,
        renderedOrder,
        enabled: false,
      }),
    { initialProps: { renderedOrder: order } },
  );
  expect(row.result.current.style).toMatchObject({ transform: [{ translateY: -75 }] });
  const dropped = test.hook.result.current.drag.value!.order;
  await act(() => {
    test.hook.result.current.drag.value = {
      ...test.hook.result.current.drag.value!,
      dropping: true,
    };
  });
  await row.rerender({ renderedOrder: dropped });
  expect(row.result.current.style).toMatchObject({ transform: [{ translateY: 0 }] });
  await act(() => {
    test.hook.result.current.drag.value = null;
  });
  await row.rerender({ renderedOrder: dropped });
  expect(row.result.current.style).toMatchObject({ transform: [{ translateY: 0 }] });
  jest.mocked(withSpring).mockImplementation((value) => value);
});

async function setupSessions() {
  const onDrop = jest.fn();
  const onDropSession = jest.fn();
  let sessionOrders = { 'project-a': ['session:a', 'session:b'], 'project-b': ['session:c'] };
  const hook = await renderHook(() =>
    useProjectReorder({
      order: ['project-a', 'project-b'],
      sortable: ['project-a', 'project-b'],
      onDrop,
      sessionOrders,
      onDropSession,
    }),
  );
  const entries = [
    { id: 'project-a', top: 100, scope: undefined },
    { id: 'session:a', top: 160, scope: 'project-a' },
    { id: 'session:b', top: 220, scope: 'project-a' },
    { id: 'project-b', top: 280, scope: undefined },
    { id: 'session:c', top: 340, scope: 'project-b' },
  ].map(({ scope, ...entry }) => ({
    ...entry,
    ...(scope ? { scope } : {}),
    row: (() => ({})) as AnimatedRef<ViewInstance>,
    handle: (() => ({})) as AnimatedRef<ViewInstance>,
    slot: (() => ({})) as AnimatedRef<ViewInstance>,
  }));
  await act(() => {
    entries.forEach((entry) => {
      hook.result.current.register(entry);
      hook.result.current.reportCompactHeight(entry.id, 60);
    });
    hook.result.current.onViewportLayout(600);
  });
  jest.mocked(measure).mockImplementation((ref) => {
    if (Object.is(ref, hook.result.current.hostRef)) return rect(100, 600);
    const entry = entries.find((entry) =>
      [entry.handle, entry.row, entry.slot].some((candidate) => Object.is(candidate, ref)),
    );
    if (!entry) return null;
    // Action/link areas are outside the title's hit rectangle.
    return Object.is(ref, entry.handle)
      ? { ...rect(entry.top), width: 180, height: 19 }
      : rect(entry.top);
  });
  const start = async (y = 225) =>
    await act(() =>
      hook.result.current.gesture.handlers.onStart?.({ absoluteX: 100, absoluteY: y } as never),
    );
  const move = async (y: number) =>
    await act(() =>
      hook.result.current.gesture.handlers.onUpdate?.({ absoluteX: 100, absoluteY: y } as never),
    );
  const end = async (success = true) =>
    await act(() => hook.result.current.gesture.handlers.onFinalize?.({} as never, success));
  const refreshOrder = async () => {
    sessionOrders = { ...sessionOrders, 'project-a': ['session:b', 'session:a'] };
    await hook.rerender({});
  };
  return { hook, onDrop, onDropSession, start, move, end, refreshOrder };
}

it('does not enable manual sorting for an unchanged pickup, but saves a move against the frozen order', async () => {
  const test = await setupSessions();
  await test.start();
  await test.end();
  expect(test.onDropSession).not.toHaveBeenCalled();
  await test.start();
  await test.refreshOrder();
  await test.move(165);
  const picked = await renderHook(() =>
    useProjectRowDrag({
      id: 'session:b',
      scope: 'project-a',
      reorder: test.hook.result.current,
      renderedOrder: ['session:a', 'session:b'],
      enabled: false,
    }),
  );
  await act(() =>
    test.hook.result.current.confirmSessionOverlay(test.hook.result.current.sessionDragToken!),
  );
  await picked.rerender({});
  expect(picked.result.current.style).toMatchObject({
    opacity: 0,
    transform: [{ translateY: -60 }],
  });
  expect(picked.result.current.placeholderStyle).toMatchObject({
    transform: [{ translateY: -60 }],
  });
  await test.end();
  expect(test.onDropSession).toHaveBeenCalledWith('project-a', ['session:b', 'session:a']);
});

it('moves sessions only within the picked project and never saves a project order', async () => {
  const test = await setupSessions();
  await test.start();
  expect(test.hook.result.current.draggingId).toBeNull();
  expect(test.hook.result.current.draggingSessionId).toBe('session:b');
  await test.move(105);
  expect(test.hook.result.current.drag.value?.order).toEqual(['session:b', 'session:a']);
  await test.move(400);
  expect(test.hook.result.current.drag.value?.order).toEqual(['session:a', 'session:b']);
  await test.move(165);
  await test.end();
  expect(test.onDropSession).toHaveBeenCalledWith('project-a', ['session:b', 'session:a']);
  expect(test.onDrop).not.toHaveBeenCalled();
  expect(test.hook.result.current.draggingSessionId).toBeNull();
});

it('keeps other projects and their sessions stationary during a session drag', async () => {
  const test = await setupSessions();
  await test.start();
  await test.move(165);
  const project = await renderHook(() =>
    useProjectRowDrag({
      id: 'project-a',
      reorder: test.hook.result.current,
      renderedOrder: ['project-a', 'project-b'],
      enabled: false,
    }),
  );
  const otherSession = await renderHook(() =>
    useProjectRowDrag({
      id: 'session:c',
      scope: 'project-b',
      reorder: test.hook.result.current,
      renderedOrder: ['session:c'],
      enabled: false,
    }),
  );
  expect(project.result.current.style).toMatchObject({
    opacity: 1,
    transform: [{ translateY: 0 }],
  });
  expect(otherSession.result.current.style).toMatchObject({
    opacity: 1,
    transform: [{ translateY: 0 }],
  });
  await test.end(false);
  expect(test.onDropSession).not.toHaveBeenCalled();
});

it('leaves session links, status and sharing areas outside the drag handle', async () => {
  const test = await setupSessions();
  const fail = jest.fn();
  await act(() =>
    test.hook.result.current.gesture.handlers.onTouchesDown?.(
      {
        allTouches: [{ absoluteX: 280, absoluteY: 225 }],
      } as never,
      { fail } as never,
    ),
  );
  expect(fail).toHaveBeenCalledTimes(1);
  await test.start(247);
  expect(test.hook.result.current.draggingSessionId).toBeNull();
  await test.start();
  // A second start cannot turn a session drag into a project drag.
  await test.start(105);
  expect(test.hook.result.current.draggingId).toBeNull();
  expect(test.hook.result.current.draggingSessionId).toBe('session:b');
});

it('keeps the session visible until the measured overlay is ready and restores it on cancellation', async () => {
  const test = await setupSessions();
  await test.start();
  const row = await renderHook(() =>
    useProjectRowDrag({
      id: 'session:b',
      scope: 'project-a',
      reorder: test.hook.result.current,
      renderedOrder: ['session:a', 'session:b'],
      enabled: false,
    }),
  );
  expect(row.result.current.style).toMatchObject({ opacity: 1 });
  expect(test.hook.result.current.overlayStyle).toMatchObject({
    width: 300,
    height: 60,
    opacity: 1,
  });
  const token = test.hook.result.current.sessionDragToken!;
  await act(() => test.hook.result.current.confirmSessionOverlay(token));
  await row.rerender({});
  expect(row.result.current.style).toMatchObject({ opacity: 0 });
  await test.end(false);
  await row.rerender({});
  expect(row.result.current.style).toMatchObject({ opacity: 1, transform: [{ translateY: 0 }] });
  await act(() => test.hook.result.current.confirmSessionOverlay(token));
  await test.start();
  await row.rerender({});
  expect(row.result.current.style).toMatchObject({ opacity: 1 });
});

it('restores a hidden session after a drop and ignores a late overlay layout', async () => {
  const test = await setupSessions();
  await test.start();
  const token = test.hook.result.current.sessionDragToken!;
  await act(() => test.hook.result.current.confirmSessionOverlay(token));
  await test.move(165);
  await test.end();
  await act(() => test.hook.result.current.confirmSessionOverlay(token));
  expect(test.hook.result.current.sessionOverlayReady.value).toBeNull();
  expect(test.hook.result.current.drag.value).toBeNull();
  const row = await renderHook(() =>
    useProjectRowDrag({
      id: 'session:b',
      scope: 'project-a',
      reorder: test.hook.result.current,
      renderedOrder: ['session:b', 'session:a'],
      enabled: false,
    }),
  );
  expect(row.result.current.style).toMatchObject({ opacity: 1, transform: [{ translateY: 0 }] });
});

it('preserves the session order input across unread and polling renders', async () => {
  const first = [{ sessionId: 'a' }, { sessionId: 'b' }];
  const hook = await renderHook(
    ({ sessions }: { sessions: { sessionId: string }[] }) => useSessionDragOrder(sessions),
    {
      initialProps: { sessions: first },
    },
  );
  const order = hook.result.current;
  await hook.rerender({ sessions: first.map((session) => ({ ...session })) });
  expect(hook.result.current).toBe(order);
  await hook.rerender({ sessions: [first[1]!, first[0]!] });
  expect(hook.result.current).not.toBe(order);
  expect(hook.result.current).toEqual(['session:b', 'session:a']);
});

it('preserves the controller identity on unrelated renders, but publishes drag changes', async () => {
  const test = await setupSessions();
  const controller = test.hook.result.current;
  await test.hook.rerender({});
  expect(test.hook.result.current).toBe(controller);
  await test.start();
  expect(test.hook.result.current).not.toBe(controller);
  expect(test.hook.result.current.draggingSessionId).toBe('session:b');
});

it('rejects link touches at pickup and start while allowing free row space', async () => {
  const test = await setup('a', 160);
  const excluded = (() => ({})) as AnimatedRef<ViewInstance>;
  const row = (() => ({})) as AnimatedRef<ViewInstance>;
  const handle = (() => ({})) as AnimatedRef<ViewInstance>;
  const slot = (() => ({})) as AnimatedRef<ViewInstance>;
  await act(() => {
    test.hook.result.current.register({ id: 'b', row, handle, slot, excluded: [excluded] });
  });
  const previous = jest.mocked(measure).getMockImplementation()!;
  jest.mocked(measure).mockImplementation((ref) => {
    if (Object.is(ref, excluded)) return { ...rect(280), pageX: 200, width: 30, height: 20 };
    if ([handle, row, slot].some((candidate) => Object.is(ref, candidate))) return rect(280);
    return previous(ref);
  });
  const fail = jest.fn();
  await act(() => {
    test.hook.result.current.gesture.handlers.onTouchesDown?.(
      { allTouches: [{ absoluteX: 195, absoluteY: 290 }] } as never,
      { fail } as never,
    );
    test.hook.result.current.gesture.handlers.onStart?.({
      absoluteX: 195,
      absoluteY: 290,
    } as never);
  });
  expect(fail).toHaveBeenCalledTimes(1);
  expect(test.hook.result.current.draggingId).toBeNull();
  await act(() => {
    test.hook.result.current.gesture.handlers.onStart?.({
      absoluteX: 270,
      absoluteY: 330,
    } as never);
  });
  expect(test.hook.result.current.draggingId).toBe('b');
});

it('allows pickup when the optional issue link has never mounted', async () => {
  const test = await setup('a', 160);
  const excluded = uiRef(() => null);
  const row = (() => ({})) as AnimatedRef<ViewInstance>;
  const handle = (() => ({})) as AnimatedRef<ViewInstance>;
  const slot = (() => ({})) as AnimatedRef<ViewInstance>;
  await act(() => {
    test.hook.result.current.register({ id: 'b', row, handle, slot, excluded: [excluded] });
  });
  const previous = jest.mocked(measure).getMockImplementation()!;
  jest.mocked(measure).mockImplementation((ref) => {
    if (Object.is(ref, excluded)) return null;
    if ([handle, row, slot].some((candidate) => Object.is(ref, candidate))) return rect(280);
    return previous(ref);
  });
  const fail = jest.fn();
  await act(() => {
    test.hook.result.current.gesture.handlers.onTouchesDown?.(
      { allTouches: [{ absoluteX: 270, absoluteY: 290 }] } as never,
      { fail } as never,
    );
    test.hook.result.current.gesture.handlers.onStart?.({
      absoluteX: 270,
      absoluteY: 290,
    } as never);
  });
  expect(fail).not.toHaveBeenCalled();
  expect(measure).toHaveBeenCalledWith(excluded);
  expect(test.hook.result.current.draggingId).toBe('b');
});

it('rejects reorder diagnostics delivered from an earlier recording', async () => {
  const test = await setup();
  await act(() => setGestureDiagnosticsEnabled(true));
  const oldDown = test.hook.result.current.gesture.handlers.onTouchesDown;
  await act(() => {
    setGestureDiagnosticsEnabled(false);
    setGestureDiagnosticsEnabled(true);
  });
  await act(() =>
    oldDown?.(
      { allTouches: [{ absoluteX: 100, absoluteY: 300 }] } as never,
      { fail: jest.fn() } as never,
    ),
  );
  expect(exportGestureDiagnostics().events).toEqual([]);
  await act(() =>
    test.hook.result.current.gesture.handlers.onTouchesDown?.(
      { allTouches: [{ absoluteX: 100, absoluteY: 300 }] } as never,
      { fail: jest.fn() } as never,
    ),
  );
  expect(exportGestureDiagnostics().events).toMatchObject([{ event: 'touch-down-hold' }]);
});

// Reanimated 4.7 maps native refs to objects in the UI runtime.
function uiRef(getValue: () => object | null): AnimatedRef<ViewInstance> {
  return {
    get value() {
      return getValue();
    },
  } as unknown as AnimatedRef<ViewInstance>;
}

// Native refs detach before passive registration cleanup runs.
it.each(['handle', 'row'] as const)(
  'skips a registered row with a detached %s',
  async (detached) => {
    const test = await setup('a', 160);
    let mounted = false;
    const row = uiRef(() => (detached === 'row' && !mounted ? null : {}));
    const handle = uiRef(() => (detached === 'handle' && !mounted ? null : {}));
    const slot = uiRef(() => ({}));
    await act(() => {
      test.hook.result.current.register({ id: 'b', row, handle, slot });
    });
    const previous = jest.mocked(measure).getMockImplementation()!;
    jest.mocked(measure).mockImplementation((ref) => {
      if ([row, handle, slot].some((candidate) => Object.is(ref, candidate))) {
        return (ref as unknown as { value: object | null }).value ? rect(280) : null;
      }
      return previous(ref);
    });
    const touch = async () =>
      await act(() => {
        test.hook.result.current.gesture.handlers.onTouchesDown?.(
          { allTouches: [{ absoluteX: 100, absoluteY: 290 }] } as never,
          { fail: jest.fn() } as never,
        );
        test.hook.result.current.gesture.handlers.onStart?.({
          absoluteX: 100,
          absoluteY: 290,
        } as never);
      });
    await touch();
    expect(measure).toHaveBeenCalledWith(detached === 'row' ? row : handle);
    expect(test.hook.result.current.draggingId).toBeNull();
    mounted = true;
    await touch();
    expect(test.hook.result.current.draggingId).toBe('b');
  },
);

it('skips detached drop slots while continuing a drag', async () => {
  const test = await setup('a', 160);
  const slot = uiRef(() => null);
  await act(() => {
    test.hook.result.current.register({
      id: 'b',
      row: (() => ({})) as AnimatedRef<ViewInstance>,
      handle: (() => ({})) as AnimatedRef<ViewInstance>,
      slot,
    });
  });
  const previous = jest.mocked(measure).getMockImplementation()!;
  jest.mocked(measure).mockImplementation((ref) => {
    if (Object.is(ref, slot)) return null;
    return previous(ref);
  });
  await test.start();
  await test.move(300);
  expect(measure).toHaveBeenCalledWith(slot);
  expect(test.hook.result.current.draggingId).toBe('a');
  await test.end(false);
  expect(test.hook.result.current.draggingId).toBeNull();
});

it('ignores pickup after the viewport detaches', async () => {
  const test = await setup();
  const { hostRef } = test.hook.result.current;
  const previous = jest.mocked(measure).getMockImplementation()!;
  jest
    .mocked(measure)
    .mockImplementation((ref) => (Object.is(ref, hostRef) ? null : previous(ref)));
  await test.start();
  expect(measure).toHaveBeenCalledWith(hostRef);
  expect(test.hook.result.current.draggingId).toBeNull();
});
