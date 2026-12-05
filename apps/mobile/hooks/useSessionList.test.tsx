import {
  type VerityClient,
  SessionListModel,
  publishSettledPermission,
  publishPullRequestStatusMutation,
} from '@verity/mobile';
import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { useSessionList } from './useSessionList';

let mockFocused = true;
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => (() => void) | undefined) => {
    const React = require('react') as typeof import('react');
    React.useEffect(() => (mockFocused ? callback() : undefined), [callback, mockFocused]);
  },
}));

describe('useSessionList focus lifecycle', () => {
  afterEach(() => jest.restoreAllMocks());

  it('changes focus without adding overview renders or losing mutation refreshes', async () => {
    mockFocused = true;
    jest.spyOn(SessionListModel.prototype, 'start').mockImplementation(() => {});
    jest.spyOn(SessionListModel.prototype, 'stop').mockImplementation(() => {});
    const refresh = jest.spyOn(SessionListModel.prototype, 'refresh').mockResolvedValue(undefined);
    const applyPr = jest
      .spyOn(SessionListModel.prototype, 'applyPullRequestStatus')
      .mockImplementation(() => {});
    const renders = jest.fn();
    const client = {} as VerityClient;
    const hook = await renderHook(() => {
      renders();
      return useSessionList(client);
    });
    renders.mockClear();

    // Navigation already renders the route; focus must not schedule another
    // full overview/transcript render while the transition is running.
    mockFocused = false;
    await hook.rerender({});
    expect(renders).toHaveBeenCalledTimes(1);
    await act(() => {
      publishSettledPermission('session-1', 'tool-1');
      publishPullRequestStatusMutation({ sessionId: 'session-1' });
    });
    expect(refresh).not.toHaveBeenCalled();

    renders.mockClear();
    mockFocused = true;
    await hook.rerender({});
    expect(renders).toHaveBeenCalledTimes(1);
    await act(() => {
      publishSettledPermission('session-1', 'tool-1');
      publishPullRequestStatusMutation({
        sessionId: 'session-1',
        number: 119,
        pr: { phase: 'merged', pipeline: 'success', mergeable: false },
      });
    });
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(applyPr).toHaveBeenCalledWith(
      'session-1',
      { phase: 'merged', pipeline: 'success', mergeable: false },
      119,
    );
    expect(refresh).toHaveBeenNthCalledWith(1, { silent: true });
    expect(refresh).toHaveBeenNthCalledWith(2, { silent: true });
    await hook.unmount();
  });
  it('stops on blur and only resumes on app activation while focused', async () => {
    mockFocused = true;
    const start = jest.spyOn(SessionListModel.prototype, 'start').mockImplementation(() => {});
    const stop = jest.spyOn(SessionListModel.prototype, 'stop').mockImplementation(() => {});
    const listeners = new Set<(state: AppStateStatus) => void>();
    const subscription = jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_, listener) => {
        listeners.add(listener);
        return {
          remove: () => {
            listeners.delete(listener);
          },
        };
      });
    const previousState = AppState.currentState;
    AppState.currentState = 'active';
    const client = {} as VerityClient;
    const hook = await renderHook(() => useSessionList(client));
    expect(start).toHaveBeenCalledTimes(1);

    mockFocused = false;
    await hook.rerender({});
    expect(stop).toHaveBeenCalledTimes(1);
    // An app foreground event must not restart a route hidden beneath settings.
    await act(() => listeners.forEach((listener) => listener('active')));
    expect(start).toHaveBeenCalledTimes(1);

    mockFocused = true;
    await hook.rerender({});
    expect(start).toHaveBeenCalledTimes(2);
    await act(() => listeners.forEach((listener) => listener('background')));
    expect(stop).toHaveBeenCalledTimes(2);
    await act(() => listeners.forEach((listener) => listener('active')));
    expect(start).toHaveBeenCalledTimes(3);
    await hook.unmount();
    subscription.mockRestore();
    AppState.currentState = previousState;
    start.mockRestore();
    stop.mockRestore();
  });
});
