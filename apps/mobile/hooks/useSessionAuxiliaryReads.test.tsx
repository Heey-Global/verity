import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { SessionGoogleStatus, VerityClient } from '@verity/mobile';
import { useSessionGoogleStatus } from './useSessionGoogleStatus';
import { useFocusedSessionRead } from './useFocusedSessionRead';
import { useGoogleAccountAvailability } from './useGoogleAccountAvailability';
import { subscribeLiveRefresh } from '../lib/liveConnection';
import { readFileSync } from 'node:fs';

jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]),
}));
jest.mock('../lib/liveConnection', () => ({ subscribeLiveRefresh: jest.fn(() => jest.fn()) }));
// Keep account discovery real; native OAuth is never invoked by these read hooks.
jest.mock('../lib/googleDrive', () => ({ runGoogleAccountAuth: jest.fn() }));
beforeEach(() => jest.clearAllMocks());
const connection = {
  enabled: true,
  connected: true,
  accountEmail: 'a@example.test',
  clientId: null,
  source: 'project' as const,
  mode: 'inherit' as const,
};
const summary: SessionGoogleStatus = {
  gmail: connection,
  calendar: connection,
  contacts: connection,
  workspaceFile: {
    assignmentId: 'assigned',
    fileId: 'doc',
    name: 'Document',
    kind: 'docs',
    webViewLink: 'https://docs.google.com/document/d/doc',
    revisionId: null,
  },
};
function client() {
  return {
    getSessionGoogleStatus: jest.fn().mockResolvedValue(summary),
    getSessionGmailConnection: jest.fn().mockResolvedValue(connection),
    getSessionCalendarConnection: jest.fn().mockResolvedValue(connection),
    getSessionContactsConnection: jest.fn().mockResolvedValue(connection),
    getSessionGoogleWorkspaceFile: jest.fn().mockResolvedValue(summary.workspaceFile),
    listGoogleAccounts: jest.fn().mockResolvedValue([{ id: 'account' }]),
  } as unknown as VerityClient;
}

it('shows grants and document from session details without a standalone Google or account read', async () => {
  const api = client();
  const hook = await renderHook(() => useSessionGoogleStatus(api, 's1', summary, true, false));
  expect(hook.result.current.status).toEqual(summary);
  for (const read of Object.values(api)) expect(read).not.toHaveBeenCalled();
});

it('refreshes compact status on live change and aborts delivery after navigation', async () => {
  const api = client();
  const hook = await renderHook(
    ({ id }: { id: string }) => useSessionGoogleStatus(api, id, summary, true, true),
    {
      initialProps: { id: 's1' },
    },
  );
  const refresh = jest.mocked(subscribeLiveRefresh).mock.calls[0]![1];
  const changed = { ...summary, gmail: { ...connection, enabled: false } };
  jest.mocked(api.getSessionGoogleStatus).mockResolvedValueOnce(changed);
  await act(async () => {
    await refresh();
  });
  expect(hook.result.current.status?.gmail.enabled).toBe(false);
  expect(api.listGoogleAccounts).not.toHaveBeenCalled();
  let resolve!: (status: SessionGoogleStatus) => void;
  jest.mocked(api.getSessionGoogleStatus).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  let pending!: unknown;
  await act(() => {
    pending = refresh();
  });
  const signal = jest.mocked(api.getSessionGoogleStatus).mock.calls.at(-1)![1]!;
  await hook.rerender({ id: 's2' });
  expect(signal.aborted).toBe(true);
  await act(async () => {
    resolve(changed);
    await pending;
  });
  expect(hook.result.current.status?.gmail.enabled).toBe(true);
});

it('uses four sequential legacy status reads only after readiness, never a catalog or new watcher', async () => {
  const api = client();
  const hook = await renderHook(
    ({ ready }: { ready: boolean }) => useSessionGoogleStatus(api, 'old', undefined, true, ready),
    { initialProps: { ready: false } },
  );
  expect(api.getSessionGmailConnection).not.toHaveBeenCalled();
  await hook.rerender({ ready: true });
  await waitFor(() => expect(hook.result.current.status?.workspaceFile?.name).toBe('Document'));
  for (const method of [
    'getSessionGmailConnection',
    'getSessionCalendarConnection',
    'getSessionContactsConnection',
    'getSessionGoogleWorkspaceFile',
  ] as const)
    expect(api[method]).toHaveBeenCalledTimes(1);
  expect(api.listGoogleAccounts).not.toHaveBeenCalled();
  expect(subscribeLiveRefresh).not.toHaveBeenCalled();
});

it('discards a status response that started before a local grant mutation', async () => {
  const api = client();
  let resolve!: (value: SessionGoogleStatus) => void;
  jest.mocked(api.getSessionGoogleStatus).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const { result } = await renderHook(() => useSessionGoogleStatus(api, 's1', summary, true, true));
  let pending!: unknown;
  await act(() => {
    pending = jest.mocked(subscribeLiveRefresh).mock.calls[0]![1]();
  });
  await act(() => result.current.invalidate());
  await act(async () => {
    resolve({ ...summary, workspaceFile: null });
    await pending;
  });
  expect(result.current.status?.workspaceFile).not.toBeNull();
});

it('does not discover accounts until the menu opens, surfaces errors, and cancels on close', async () => {
  const api = client();
  const hook = await renderHook(
    ({ open }: { open: boolean }) => useGoogleAccountAvailability(api, 's1', open),
    {
      initialProps: { open: false },
    },
  );
  expect(api.listGoogleAccounts).not.toHaveBeenCalled();
  jest.mocked(api.listGoogleAccounts).mockRejectedValueOnce(new Error('offline'));
  await hook.rerender({ open: true });
  await waitFor(() => expect(hook.result.current.error).toContain('Could not load'));
  const signal = jest.mocked(api.listGoogleAccounts).mock.calls[0]![0]!;
  await hook.rerender({ open: false });
  expect(signal.aborted).toBe(true);
  await hook.rerender({ open: true });
  await waitFor(() => expect(hook.result.current.connected).toBe(true));
});

// Without the remembered answer every opening hid the Connect section behind a
// loading line until the read returned, and the menu grew under the finger.
it('shows the remembered answer at once when the menu reopens, refreshing it quietly', async () => {
  const api = client();
  const listAccounts = jest.mocked(api.listGoogleAccounts);
  const accounts = await api.listGoogleAccounts();
  listAccounts.mockClear();
  let finish!: () => void;
  listAccounts.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(accounts);
      }),
  );
  const hook = await renderHook(
    ({ open }: { open: boolean }) => useGoogleAccountAvailability(api, 'remembered', open),
    { initialProps: { open: true } },
  );
  expect(hook.result.current.loading).toBe(true);
  await act(() => finish());
  await waitFor(() => expect(hook.result.current.connected).toBe(true));
  await hook.rerender({ open: false });
  jest.mocked(api.listGoogleAccounts).mockReturnValueOnce(new Promise(() => {}));
  await hook.rerender({ open: true });
  expect(api.listGoogleAccounts).toHaveBeenCalledTimes(2);
  expect(hook.result.current).toEqual({ connected: true, loading: false, error: null });
  // A later session remounting the chat starts from the same answer.
  await hook.unmount();
  const again = await renderHook(() => useGoogleAccountAvailability(api, 'remembered', false));
  expect(again.result.current.connected).toBe(true);
  await again.unmount();
  // A failed refresh keeps it instead of replacing it with an error.
  jest.mocked(api.listGoogleAccounts).mockRejectedValueOnce(new Error('offline'));
  const reopened = await renderHook(() => useGoogleAccountAvailability(api, 'remembered', true));
  await waitFor(() => expect(api.listGoogleAccounts).toHaveBeenCalledTimes(3));
  // Let the rejection reach the hook before judging what it left behind.
  await act(async () => {
    await jest.mocked(api.listGoogleAccounts).mock.results[2]!.value.catch(() => undefined);
  });
  expect(reopened.result.current).toEqual({ connected: true, loading: false, error: null });
});

it('keeps visible link and approval reads focused and deferred, with abort on cleanup', async () => {
  const api = client();
  const read = jest.fn(async (_signal: AbortSignal) => {});
  const hook = await renderHook(
    ({ ready }: { ready: boolean }) =>
      useFocusedSessionRead(api, 's1', 'linked-message-approvals', ready, read),
    { initialProps: { ready: false } },
  );
  expect(subscribeLiveRefresh).not.toHaveBeenCalled();
  await hook.rerender({ ready: true });
  const [, refresh, filter, resources, options] = jest.mocked(subscribeLiveRefresh).mock.calls[0]!;
  expect(filter?.('/sessions/s1/linked-message-approvals')).toBe(true);
  expect(resources).toEqual([{ path: '/sessions/s1/linked-message-approvals' }]);
  expect(options).toEqual({ initial: true });
  await refresh();
  await hook.unmount();
  expect(read.mock.calls[0]![0].aborted).toBe(true);
});

it('wires the production chat to deferred links, compact Google status and demand-only models', () => {
  const source = readFileSync(__dirname + '/../app/session/[id].tsx', 'utf8');
  expect(source).toContain('useSessionGoogleStatus(');
  expect(source).toMatch(
    /connectSessionGoogleService\(\s*client,\s*sessionId,\s*service,\s*accountId,\s*isCurrent,?\s*\)/,
  );
  expect(source).toContain('useModels(client, enginePickerOpen, projectId)');
  expect(source).toContain("'linked-message-approvals',");
  expect(source).toContain('useGoogleAccountAvailability(client, sessionId, attachMenuOpen)');
  expect(source).not.toContain('hasConnectedGoogleAccount(client, sessionId)');
});

it('stops a legacy fallback chain on navigation and isolates server identities', async () => {
  const api = client();
  let resolve!: (value: typeof connection) => void;
  jest.mocked(api.getSessionGmailConnection).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const next = client();
  const hook = await renderHook(
    ({ current }: { current: VerityClient }) =>
      useSessionGoogleStatus(current, 'same-id', undefined, true, true),
    { initialProps: { current: api } },
  );
  await hook.rerender({ current: next });
  await act(async () => {
    resolve(connection);
  });
  expect(api.getSessionCalendarConnection).not.toHaveBeenCalled();
  await waitFor(() => expect(next.getSessionGoogleWorkspaceFile).toHaveBeenCalledTimes(1));
});

it('does not restart compact status when detail metadata changes and invalidates mutation ownership on navigation', async () => {
  const api = client();
  const hook = await renderHook(
    ({ id, detail }: { id: string; detail: SessionGoogleStatus }) =>
      useSessionGoogleStatus(api, id, detail, true, true),
    { initialProps: { id: 's1', detail: summary } },
  );
  const subscriptions = jest.mocked(subscribeLiveRefresh).mock.calls.length;
  let current!: () => boolean;
  await act(() => {
    current = hook.result.current.invalidate();
  });
  expect(current()).toBe(true);
  await hook.rerender({ id: 's1', detail: { ...summary } });
  expect(subscribeLiveRefresh).toHaveBeenCalledTimes(subscriptions);
  await hook.rerender({ id: 's2', detail: summary });
  expect(current()).toBe(false);
});

it('keeps independent connector changes current and supersedes only the same service', async () => {
  const api = client();
  const hook = await renderHook(
    ({ id }: { id: string }) => useSessionGoogleStatus(api, id, summary, true, true),
    { initialProps: { id: 's1' } },
  );
  const gmail = hook.result.current.invalidate('gmail');
  const calendar = hook.result.current.invalidate('calendar');
  hook.result.current.invalidate('refresh');
  expect(gmail()).toBe(true);
  expect(calendar()).toBe(true);
  const newerGmail = hook.result.current.invalidate('gmail');
  expect(gmail()).toBe(false);
  expect(calendar()).toBe(true);
  await hook.rerender({ id: 's2' });
  expect(newerGmail()).toBe(false);
  expect(calendar()).toBe(false);
});
