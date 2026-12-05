// Concurrency-sensitive glue in the useUnread hook (#387): the optimistic override,
// the sentRef dedup gate (the split-pane auto-mark effect calls markSeen for the open
// session on EVERY 2s poll), the PATCH-failure rollback, and the reconcile-on-poll
// that hands control back to the server value. The pure compare/advance/reconcile
// logic is unit-tested in packages/mobile (unread.test.ts); this pins the wiring.
import type { VerityClient, SessionSummary } from '@verity/mobile';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useUnread } from '../hooks/useUnread';

const ZERO_USAGE = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  turns: 0,
};

function session(
  id: string,
  eventCount: number,
  lastSeenEventCount: number | null,
): SessionSummary {
  return {
    sessionId: id,
    worktree: `/wt/${id}`,
    model: 'm',
    name: null,
    status: 'idle',
    usage: ZERO_USAGE,
    eventCount,
    lastSeenEventCount,
  };
}

/** A fake client whose setSessionSeen resolves (or rejects) on demand. */
function fakeClient(impl: (id: string, eventCount: number) => Promise<unknown>) {
  const setSessionSeen = jest.fn(impl);
  return { client: { setSessionSeen } as unknown as VerityClient, setSessionSeen };
}

describe('useUnread', () => {
  it('clears the dot optimistically and PATCHes the seen count', async () => {
    const { client, setSessionSeen } = fakeClient((id, n) =>
      Promise.resolve({ sessionId: id, lastSeenEventCount: n }),
    );
    const sessions = [session('a', 10, 5)]; // eventCount 10 > seen 5 → unread
    const { result } = await renderHook(() => useUnread(client, sessions));
    expect(result.current.unread.has('a')).toBe(true);

    await act(() => result.current.markSeen('a', 10, 'agent-text-v2'));

    expect(result.current.unread.has('a')).toBe(false); // override cleared it at once
    expect(setSessionSeen).toHaveBeenCalledWith('a', 10, 'agent-text-v2');
    await waitFor(() => expect(setSessionSeen).toHaveBeenCalledTimes(1));
  });

  it('drops optimistic legacy marks when the server counter version changes', async () => {
    const { client } = fakeClient((id, n) =>
      Promise.resolve({ sessionId: id, lastSeenEventCount: n }),
    );
    const { result, rerender } = await renderHook(
      ({ sessions }: { sessions: SessionSummary[] }) => useUnread(client, sessions),
      {
        initialProps: { sessions: [session('a', 10, 5)] },
      },
    );
    await act(() => result.current.markSeen('a', 10));
    expect(result.current.unread.has('a')).toBe(false);
    await rerender({
      sessions: [{ ...session('a', 2, 1), eventCountVersion: 'agent-text-v2' }],
    });
    expect(result.current.unread.has('a')).toBe(true);
  });

  it('does not re-PATCH an unchanged mark (the 2s auto-mark gate)', async () => {
    const { client, setSessionSeen } = fakeClient((id, n) =>
      Promise.resolve({ sessionId: id, lastSeenEventCount: n }),
    );
    const { result } = await renderHook(() => useUnread(client, [session('a', 10, 5)]));

    await act(() => result.current.markSeen('a', 10));
    await act(() => result.current.markSeen('a', 10)); // same count → skipped
    await act(() => result.current.markSeen('a', 8)); // older count → skipped

    expect(setSessionSeen).toHaveBeenCalledTimes(1);
  });

  it('keeps a new read mark when a pre-migration write with the same count fails late', async () => {
    let rejectOld!: (error: Error) => void;
    const oldWrite = new Promise((_, reject) => {
      rejectOld = reject;
    });
    const { client, setSessionSeen } = fakeClient(() => Promise.resolve({}));
    setSessionSeen.mockReturnValueOnce(oldWrite);
    const { result, rerender } = await renderHook(
      ({ sessions }: { sessions: SessionSummary[] }) => useUnread(client, sessions),
      {
        initialProps: {
          sessions: [{ ...session('a', 2, 1), eventCountVersion: 'dev-servers-excluded-v1' }],
        },
      },
    );
    await act(() => result.current.markSeen('a', 2, 'dev-servers-excluded-v1'));
    await rerender({ sessions: [{ ...session('a', 2, 1), eventCountVersion: 'agent-text-v2' }] });
    await act(() => result.current.markSeen('a', 2, 'agent-text-v2'));
    await act(async () => {
      rejectOld(new Error('counter incompatible'));
    });
    expect(result.current.unread.has('a')).toBe(false);
    await act(() => result.current.markSeen('a', 2, 'agent-text-v2'));
    expect(setSessionSeen).toHaveBeenCalledTimes(2);
  });

  it('re-PATCHes once new activity advances the count', async () => {
    const { client, setSessionSeen } = fakeClient((id, n) =>
      Promise.resolve({ sessionId: id, lastSeenEventCount: n }),
    );
    const { result } = await renderHook(() => useUnread(client, [session('a', 10, 5)]));

    await act(() => result.current.markSeen('a', 10));
    await act(() => result.current.markSeen('a', 14)); // new events → fresh write

    expect(setSessionSeen).toHaveBeenNthCalledWith(1, 'a', 10, undefined);
    expect(setSessionSeen).toHaveBeenNthCalledWith(2, 'a', 14, undefined);
  });

  it('rolls the dot back when the write fails', async () => {
    let rejectWrite!: (error: Error) => void;
    const pendingWrite = new Promise((_, reject) => {
      rejectWrite = reject;
    });
    const { client } = fakeClient(() => pendingWrite);
    const { result } = await renderHook(() => useUnread(client, [session('a', 10, 5)]));

    await act(() => result.current.markSeen('a', 10));
    expect(result.current.unread.has('a')).toBe(false); // optimistic clear

    await act(() => rejectWrite(new Error('offline')));
    expect(result.current.unread.has('a')).toBe(true); // rolled back
  });

  it('drops the override once the polled server mark catches up', async () => {
    const { client } = fakeClient((id, n) =>
      Promise.resolve({ sessionId: id, lastSeenEventCount: n }),
    );
    const { result, rerender } = await renderHook(
      ({ sessions }: { sessions: SessionSummary[] }) => useUnread(client, sessions),
      { initialProps: { sessions: [session('a', 10, 5)] } },
    );

    await act(() => result.current.markSeen('a', 10));
    // Server confirms the mark on the next poll; the override is now redundant, and a
    // freshly-arrived event (eventCount 12 > server mark 10) must read as unread again.
    await act(async () => {
      await rerender({ sessions: [session('a', 12, 10)] });
    });

    expect(result.current.unread.has('a')).toBe(true);
  });
});
