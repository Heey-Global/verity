import { beginSessionSwitch, subscribeSettledPermissions } from '@verity/mobile';
import type { SessionModelState, VerityClient } from '@verity/mobile';
import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { useSession, type UseSession } from './useSession';

interface MockModel {
  state: SessionModelState;
  onChange: (snapshot: SessionModelState) => void;
  start: jest.Mock;
  stop: jest.Mock;
  pause: jest.Mock;
  resume: jest.Mock;
  setView: jest.Mock;
  refreshActivity: jest.Mock;
  refreshMetadata: jest.Mock;
  retryHistory: jest.Mock;
  onPermissionSettled?: (toolUseId: string, accepted: boolean) => void;
}
const mockModels: MockModel[] = [];
jest.mock('@verity/mobile', () => ({
  ...jest.requireActual<typeof import('@verity/mobile')>('@verity/mobile'),
  SessionModel: jest
    .fn()
    .mockImplementation(
      (options: {
        onChange: MockModel['onChange'];
        onPermissionSettled?: MockModel['onPermissionSettled'];
      }) => {
        const model: MockModel = {
          state: { loaded: false, name: 'initial' } as SessionModelState,
          onChange: options.onChange,
          onPermissionSettled: options.onPermissionSettled,
          start: jest.fn(),
          stop: jest.fn(),
          pause: jest.fn(),
          resume: jest.fn(),
          setView: jest.fn(),
          refreshActivity: jest.fn(),
          refreshMetadata: jest.fn(),
          retryHistory: jest.fn(),
        };
        mockModels.push(model);
        return model;
      },
    ),
}));
const mockRefreshSubscriptions: { refresh: () => unknown; filter: (path: string) => boolean }[] =
  [];
jest.mock('../lib/liveConnection', () => ({
  liveConnectionFor: jest.fn(() => ({})),
  useLiveHints: jest.fn(),
  subscribeLiveRefresh: (
    _client: unknown,
    refresh: () => unknown,
    filter: (path: string) => boolean,
  ) => {
    mockRefreshSubscriptions.push({ refresh, filter });
    return () => {};
  },
}));
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => (() => void) | undefined) => {
    const React = require('react') as typeof import('react');
    React.useEffect(() => callback(), [callback]);
  },
}));

function emit(model: MockModel, name: string): void {
  model.state = { ...model.state, name, loaded: true };
  model.onChange(model.state);
}

describe('useSession frame publication', () => {
  const frames = new Map<number, FrameRequestCallback>();
  const appListeners = new Set<(state: AppStateStatus) => void>();
  let nextFrame = 0;
  const client = {} as VerityClient;
  let initialAppState: typeof AppState.currentState;

  it('routes an explicit history retry to the current session model', async () => {
    const { result } = await renderHook(() => useSession(client, 's1', 'http://host'));
    await act(() => result.current.retryHistory());
    expect(mockModels[0]?.retryHistory).toHaveBeenCalledTimes(1);
  });

  it('hides a permission elsewhere only after the server accepted the decision', async () => {
    // A refused decision (404) can leave the request pending on the server;
    // announcing it as settled would drop a Home card the server still shows.
    const settled: string[] = [];
    const detach = subscribeSettledPermissions((_sessionId, toolUseId) => settled.push(toolUseId));
    await renderHook(() => useSession(client, 's1', 'http://host'));
    await act(() => mockModels[0]?.onPermissionSettled?.('refused', false));
    await act(() => mockModels[0]?.onPermissionSettled?.('accepted', true));
    detach();
    expect(settled).toEqual(['accepted']);
  });

  it('refreshes metadata after session settings change', async () => {
    const { result } = await renderHook(() => useSession(client, 's1', 'http://host'));
    await act(() => result.current.refreshMetadata());
    expect(mockModels[0]?.refreshMetadata).toHaveBeenCalledTimes(1);
  });

  beforeEach(() => {
    mockModels.length = 0;
    frames.clear();
    appListeners.clear();
    nextFrame = 0;
    initialAppState = AppState.currentState;
    AppState.currentState = 'active';
    jest.spyOn(global, 'requestAnimationFrame').mockImplementation((callback) => {
      const id = ++nextFrame;
      frames.set(id, callback);
      return id;
    });
    jest.spyOn(global, 'cancelAnimationFrame').mockImplementation((id) => {
      if (typeof id === 'number') frames.delete(id);
    });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
      appListeners.add(listener);
      return {
        remove: () => {
          appListeners.delete(listener);
        },
      };
    });
  });

  afterEach(() => {
    AppState.currentState = initialAppState;
    jest.restoreAllMocks();
  });

  async function paint(): Promise<void> {
    await act(() => {
      for (const [id, callback] of [...frames]) {
        frames.delete(id);
        callback(16);
      }
    });
  }

  it('publishes the newest snapshot once per frame without dropping later bursts', async () => {
    const rendered: Array<string | null | undefined> = [];
    const hook = await renderHook(() => {
      const session = useSession(client, 's1', 'http://host');
      rendered.push(session.name);
      return session;
    });
    const model = mockModels[0]!;
    await act(() => emit(model, 'loaded'));
    const before = rendered.length;
    await act(() => {
      emit(model, 'a');
      emit(model, 'ab');
      emit(model, 'abc');
    });
    // Token bursts must not force a screen render for every socket message.
    expect(rendered).toHaveLength(before);
    expect(frames.size).toBe(1);
    await paint();
    expect(rendered).toHaveLength(before + 1);
    expect(hook.result.current.name).toBe('abc');
    await act(() => emit(model, 'abcd'));
    await paint();
    expect(hook.result.current.name).toBe('abcd');
    await hook.unmount();
  });

  it('publishes loaded history without waiting for an animation frame', async () => {
    const trace = beginSessionSwitch('s1');
    const hook = await renderHook(() => useSession(client, 's1', 'http://host'));
    const model = mockModels[0]!;
    await act(() => model.onChange({ ...model.state, loaded: true }));
    expect(hook.result.current.loaded).toBe(true);
    expect(frames.size).toBe(0);
    expect(trace.phases.map((p) => p.phase)).toEqual([
      'loaded-model-state-publish',
      'loaded-model-state-react-dispatch',
    ]);
    await act(() => model.onChange({ ...model.state, loaded: true }));
    await paint();
    expect(trace.phases).toHaveLength(2);
    await hook.unmount();
  });

  it('cancels an older queued snapshot when loaded history arrives', async () => {
    const hook = await renderHook(() => useSession(client, 's1', 'http://host'));
    const model = mockModels[0]!;
    await act(() => model.onChange({ ...model.state, name: 'queued' }));
    expect(frames.size).toBe(1);
    await act(() => emit(model, 'history'));
    expect(frames.size).toBe(0);
    expect(hook.result.current.name).toBe('history');
    await paint();
    expect(hook.result.current.name).toBe('history');
    await hook.unmount();
  });

  it('cancels pending publication and ignores late model callbacks on unmount', async () => {
    const hook = await renderHook(() => useSession(client, 's1', 'http://host'));
    const model = mockModels[0]!;
    await act(() => emit(model, 'loaded'));
    await act(() => emit(model, 'pending'));
    expect(frames.size).toBe(1);
    await hook.unmount();
    expect(frames.size).toBe(0);
    await act(() => emit(model, 'late'));
    expect(frames.size).toBe(0);
    expect(model.stop).toHaveBeenCalledTimes(1);
  });

  it('flushes the latest snapshot before native animation frames stop in background', async () => {
    const hook = await renderHook(() => useSession(client, 's1', 'http://host'));
    const model = mockModels[0]!;
    await act(() => emit(model, 'loaded'));
    await act(() => emit(model, 'tail'));
    await act(() => appListeners.forEach((listener) => listener('background')));
    expect(hook.result.current.name).toBe('tail');
    expect(frames.size).toBe(0);
    expect(model.pause).toHaveBeenCalledTimes(1);
    await act(() => appListeners.forEach((listener) => listener('active')));
    expect(model.resume).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it('discards old-session frames and late callbacks when the session changes', async () => {
    const hook = await renderHook<UseSession, { id: string }>(
      ({ id }) => useSession(client, id, 'http://host'),
      {
        initialProps: { id: 's1' },
      },
    );
    const old = mockModels[0]!;
    await act(() => emit(old, 'loaded'));
    await act(() => emit(old, 'old tail'));
    await hook.rerender({ id: 's2' });
    expect(frames.size).toBe(0);
    const current = mockModels[1]!;
    await act(() => emit(old, 'late old tail'));
    expect(frames.size).toBe(0);
    await act(() => emit(current, 'new tail'));
    await paint();
    expect(hook.result.current.name).toBe('new tail');
    await hook.unmount();
  });

  it('marks the session as viewed while focused, so its own notifications stay quiet', async () => {
    const hook = await renderHook(() => useSession(client, 's1', 'http://host'));
    const model = mockModels[0]!;
    expect(model.setView).toHaveBeenLastCalledWith(true);
    await hook.unmount();
    expect(model.setView).toHaveBeenLastCalledWith(false);
  });

  it('uses one coordinated activity subscription and returns its pending work', async () => {
    mockRefreshSubscriptions.length = 0;
    const hook = await renderHook(() => useSession(client, 's1', 'http://host'));
    const model = mockModels[0]!;
    const pending = new Promise<void>(() => {});
    model.refreshActivity.mockReturnValue(pending);
    const subscription = mockRefreshSubscriptions[0]!;
    expect(mockRefreshSubscriptions).toHaveLength(1);
    expect(subscription.filter('/sessions/s1/activity')).toBe(true);
    expect(subscription.filter('/sessions/other/activity')).toBe(false);
    expect(subscription.refresh()).toBe(pending);
    // A second hint listener silently bypasses the shared debounce/coalescer.
    const { useLiveHints } = require('../lib/liveConnection');
    expect(useLiveHints).not.toHaveBeenCalled();
    await hook.unmount();
  });
});
