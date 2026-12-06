import { act, renderHook, waitFor } from '@testing-library/react-native';
import { captureTask, startTasksStore, useTaskView, useTasks } from './tasksStore';
import Storage from 'expo-sqlite/kv-store';
import { subscribeLiveRefresh } from './liveConnection';
jest.mock('./liveConnection', () => ({ subscribeLiveRefresh: jest.fn(() => jest.fn()) }));

let mockCredential: string | null = 'first';
let mockUrl = 'https://first.test';
const mockListeners = new Set<() => void>();
const mockClient = {
  listTasks: jest.fn(async () => []),
  saveTask: jest.fn(async () => {
    throw new Error('offline');
  }),
  updateTask: jest.fn(),
  deleteTask: jest.fn(),
};
jest.mock('expo-sqlite/kv-store', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('./client', () => ({
  createVerityClient: () => mockClient,
  getVerityBaseUrl: () => mockUrl,
  subscribeVerityBaseUrl: (listener: () => void) => {
    mockListeners.add(listener);
    return () => mockListeners.delete(listener);
  },
}));
jest.mock('./authToken', () => ({
  getAuthToken: () => (mockCredential ? 'bearer' : null),
  getAuthTokenId: () => mockCredential,
  subscribeAuthToken: (listener: () => void) => {
    mockListeners.add(listener);
    return () => mockListeners.delete(listener);
  },
}));
jest.mock('./browserSession', () => ({
  getBrowserSession: () => null,
  subscribeBrowserSession: () => () => undefined,
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => '11111111-1111-4111-8111-111111111111' }));
function holdNextCacheRead() {
  const readStoredValue = jest.mocked(Storage.getItem).getMockImplementation()!;
  const gate = Promise.withResolvers<void>();
  jest.mocked(Storage.getItem).mockImplementationOnce(async (key) => {
    const value = await readStoredValue(key);
    await gate.promise;
    return value;
  });
  return () => gate.resolve();
}

it('hides the previous credential cache immediately and keeps its outbox isolated', async () => {
  await Storage.clear();
  jest.mocked(subscribeLiveRefresh).mockClear();
  const stop = startTasksStore();
  const { result } = await renderHook(() => useTasks());
  await act(async () => {
    await captureTask({
      title: 'Private capture',
      detail: 'Full original description',
      generateTitle: true,
      projectId: 'p',
    });
  });
  expect(result.current.tasks[0]?.title).toBe('Private capture');
  expect(result.current.tasks[0]).toMatchObject({
    detail: 'Full original description',
    titleGenerationStatus: 'pending',
  });
  // Nothing shows tasks here: the capture is delivered, the list is not read.
  expect(subscribeLiveRefresh).not.toHaveBeenCalled();
  expect(mockClient.listTasks).not.toHaveBeenCalled();
  const calls = mockClient.saveTask.mock.calls.length;
  const release = holdNextCacheRead();
  await act(() => {
    mockCredential = 'second';
    for (const listener of mockListeners) listener();
  });
  expect(result.current.tasks).toHaveLength(0);
  await act(() => release());
  expect(result.current.tasks).toHaveLength(0);
  await waitFor(() => expect(result.current.pending).toHaveLength(0));
  expect(mockClient.saveTask).toHaveBeenCalledTimes(calls);
  await act(() => {
    mockCredential = null;
    for (const listener of mockListeners) listener();
  });
  await expect(captureTask({ title: 'Locked', projectId: 'p' })).rejects.toThrow('Sign in');
  stop();
});
it('does not restore another server cache with the same credential identifier', async () => {
  mockCredential = 'first';
  mockUrl = 'https://first.test';
  await Storage.clear();
  const stop = startTasksStore();
  await act(async () => {
    await captureTask({ title: 'Private capture', projectId: 'p' });
  });
  const { result } = await renderHook(() => useTasks());
  await waitFor(() => expect(result.current.tasks[0]?.title).toBe('Private capture'));
  const release = holdNextCacheRead();
  await act(() => {
    mockUrl = 'https://other.test';
    for (const listener of mockListeners) listener();
  });
  expect(result.current.tasks).toHaveLength(0);
  await act(() => release());
  expect(result.current.tasks).toHaveLength(0);
  await waitFor(() => expect(result.current.pending).toHaveLength(0));
  stop();
});

it('rejects a projectless capture before it enters the offline outbox', async () => {
  mockCredential = 'first';
  const stop = startTasksStore();
  await expect(captureTask({ title: 'Projectless', projectId: null })).rejects.toThrow(
    'Choose a project',
  );
  stop();
});

it('follows task updates only while a view is open, also across a restart', async () => {
  mockCredential = 'restart';
  mockUrl = 'https://restart.test';
  jest.mocked(subscribeLiveRefresh).mockClear();
  mockClient.listTasks.mockClear();
  const stop = startTasksStore();
  expect(subscribeLiveRefresh).not.toHaveBeenCalled();
  const view = await renderHook(() => useTaskView('s1'));
  expect(subscribeLiveRefresh).toHaveBeenCalledWith(
    mockClient,
    expect.any(Function),
    expect.any(Function),
    [{ path: '/tasks' }],
  );
  await waitFor(() =>
    expect(mockClient.listTasks).toHaveBeenCalledWith(
      expect.stringMatching(/^\?origin=user&status=open,in_progress,done&doneSince=/),
    ),
  );
  expect(mockClient.listTasks).toHaveBeenCalledWith(
    expect.stringMatching(
      /^\?origin=agent&status=open,in_progress,done&doneSince=[^&]+&sessionId=s1$/,
    ),
  );
  const detach = jest.mocked(subscribeLiveRefresh).mock.results[0]!.value;
  stop();
  expect(detach).toHaveBeenCalledTimes(1);
  const stopAgain = startTasksStore();
  expect(subscribeLiveRefresh).toHaveBeenCalledTimes(2);
  await view.unmount();
  expect(jest.mocked(subscribeLiveRefresh).mock.results[1]!.value).toHaveBeenCalledTimes(1);
  stopAgain();
});
