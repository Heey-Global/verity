import { VerityApiError } from '@verity/mobile';
import type { BranchList, SessionSummary, VerityClient } from '@verity/mobile';
import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { useBranches } from './useBranches';
import { cachedBranches, rememberBranches, seedSessionBranches } from '../lib/branchesPrefetch';

const mockLive = new Set<() => void | Promise<unknown>>();
jest.mock('../lib/liveConnection', () => ({
  subscribeLiveRefresh: (_client: unknown, refresh: () => void | Promise<unknown>) => {
    mockLive.add(refresh);
    return () => mockLive.delete(refresh);
  },
}));
const changed = async () => {
  await act(async () => {
    for (const refresh of mockLive) void refresh();
  });
};

let mockFocused = true;
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => (() => void) | undefined) => {
    const React = require('react') as typeof import('react');
    React.useEffect(() => (mockFocused ? callback() : undefined), [callback, mockFocused]);
  },
}));

function branches(phase: 'open' | 'merged' | 'closed' = 'open', pipeline = 'running'): BranchList {
  return {
    current: 'fix/status',
    switchable: [],
    currentPr: 42,
    pullRequest: {
      number: 42,
      title: 'Status',
      url: 'https://github.com/example/repo/pull/42',
      phase,
      headSha: 'abc',
      pipeline: pipeline as NonNullable<BranchList['pullRequest']>['pipeline'],
      checks: { completed: 0, total: 1, successful: 0, failed: 0, pending: 1 },
      mergeable: false,
    },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const advance = async (ms: number) => {
  await act(async () => jest.advanceTimersByTimeAsync(ms));
};

describe('useBranches live updates', () => {
  let listeners: Set<(state: AppStateStatus) => void>;
  let previousState: typeof AppState.currentState;
  beforeEach(() => {
    mockLive.clear();
    jest.useFakeTimers();
    mockFocused = true;
    previousState = AppState.currentState;
    AppState.currentState = 'active';
    listeners = new Set();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
      listeners.add(listener);
      return {
        remove: () => {
          listeners.delete(listener);
        },
      };
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    AppState.currentState = previousState;
    jest.useRealTimers();
  });

  // Opening the session asks the server to read the forge now; the reads a
  // change announces take its cached status, so events keep the bar current.
  it('reads fresh when the session opens, and from the cache for announced changes', async () => {
    const getBranches = jest.fn().mockResolvedValue(branches());
    const client = { getBranches } as unknown as VerityClient;
    await renderHook(() => useBranches(client, 'fresh-open'));
    await act(async () => {});
    expect(getBranches).toHaveBeenCalledTimes(1);
    expect(getBranches.mock.calls[0]![2]).toBe(true);
    await changed();
    expect(getBranches).toHaveBeenCalledTimes(2);
    expect(getBranches.mock.calls[1]![2]).toBe(false);
  });

  it('receives delayed repository PRs without a primary checkout', async () => {
    const initial: BranchList = {
      current: '',
      switchable: [],
      workspaceMissing: true,
      pullRequest: null,
      pullRequests: null,
    };
    const row = {
      ...branches().pullRequest!,
      repository: { id: 'api', name: 'api', owner: 'example', repo: 'api', isDefault: false },
    };
    const getBranches = jest
      .fn()
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce({ ...initial, pullRequests: [row] });
    const client = { getBranches } as unknown as VerityClient;
    const { result } = await renderHook(() => useBranches(client, 's'));
    await act(async () => {});
    expect(result.current.workspaceMissing).toBe(true);
    expect(result.current.pullRequests).toEqual([]);
    await changed();
    expect(result.current.pullRequests).toEqual([row]);
  });

  it('waits for filtered repository rows before displaying a completed PR', async () => {
    const pullRequest = { ...branches().pullRequest!, phase: 'merged' as const };
    const getBranches = jest
      .fn()
      .mockResolvedValue({ ...branches(), pullRequest, pullRequests: null });
    const client = { getBranches } as unknown as VerityClient;
    const { result } = await renderHook(() => useBranches(client, 'pending-terminal'));
    await act(async () => {});
    expect(result.current.pullRequest).toEqual(pullRequest);
    expect(result.current.pullRequests).toEqual([]);
  });

  // A list read that returns before its repository rows answers them as
  // `null`. The default repository's row of the pull request the read names
  // follows that status; masking it left a lone Refresh in place of Merge.
  // Rows of other repositories stay unknown until they are read again.
  it('keeps the named pull request row while a read has not brought the rows', async () => {
    const good = { ...branches('open', 'success').pullRequest!, mergeable: true };
    const main = {
      ...good,
      repository: { id: 'app', name: 'app', owner: 'example', repo: 'repo', isDefault: true },
    };
    const api = {
      ...good,
      number: 7,
      repository: { id: 'api', name: 'api', owner: 'example', repo: 'api', isDefault: false },
    };
    const getBranches = jest
      .fn()
      .mockResolvedValueOnce({ ...branches(), pullRequest: good, pullRequests: [main, api] })
      .mockResolvedValueOnce({ ...branches(), pullRequest: good, pullRequests: null });
    const client = { getBranches } as unknown as VerityClient;
    const { result } = await renderHook(() => useBranches(client, 'rows-pending'));
    await act(async () => {});
    await changed();
    expect(getBranches).toHaveBeenCalledTimes(2);
    expect(result.current.pullRequests[0]).toMatchObject({ number: 42, mergeable: true });
    expect(result.current.pullRequests[1]).toMatchObject({
      number: 7,
      pipeline: 'unknown',
      mergeable: null,
    });
  });

  // The branch of a merged pull request can open the next one. Until the rows are
  // read again the old one is only known as open; as "Status unavailable" it took
  // the progress bar from the new one.
  it.each([
    ['not read yet', null],
    ['kept as unavailable by the server', 'masked'],
  ])('replaces a pull request by the next one of its branch, rows %s', async (_, rows) => {
    const first = { ...branches('open', 'success').pullRequest!, headRef: 'fix/status' };
    const repository = { id: 'app', name: 'app', owner: 'example', repo: 'repo', isDefault: true };
    const row = { ...first, repository };
    const next = { ...first, number: 43, pipeline: 'running' as const };
    const masked = { ...row, pipeline: 'unknown' as const, mergeable: null };
    const stacked = { ...masked, number: 41, headRef: 'fix/base' };
    const getBranches = jest
      .fn()
      .mockResolvedValueOnce({ ...branches(), pullRequest: first, pullRequests: [row, stacked] })
      .mockResolvedValueOnce({
        ...branches(),
        pullRequest: next,
        pullRequests: rows === null ? null : [masked, stacked],
      });
    const client = { getBranches } as unknown as VerityClient;
    const { result } = await renderHook(() => useBranches(client, `reused-${String(rows)}`));
    await act(async () => {});
    await changed();
    expect(result.current.pullRequests.map((pr) => [pr.number, pr.headRef])).toEqual([
      [43, 'fix/status'],
      [41, 'fix/base'],
    ]);
  });

  it('shows the merge of a listed pull request before the rows are read again', async () => {
    const open = branches('open', 'success').pullRequest!;
    const repository = { id: 'app', name: 'app', owner: 'example', repo: 'repo', isDefault: true };
    const getBranches = jest
      .fn()
      .mockResolvedValueOnce({
        ...branches(),
        pullRequest: open,
        pullRequests: [{ ...open, repository }],
      })
      .mockResolvedValueOnce({ ...branches('merged', 'running'), pullRequests: null });
    const client = { getBranches } as unknown as VerityClient;
    const { result } = await renderHook(() => useBranches(client, 'merged-elsewhere'));
    await act(async () => {});
    await changed();
    expect(result.current.pullRequests).toMatchObject([
      { number: 42, phase: 'merged', pipeline: 'running' },
    ]);
  });

  // The status can be the last observed one while the rows were read after the
  // merge; taking it would offer Merge on a merged pull request.
  it('keeps a row read as merged beside an older open status', async () => {
    const open = { ...branches('open', 'success').pullRequest!, mergeable: true };
    const repository = { id: 'app', name: 'app', owner: 'example', repo: 'repo', isDefault: true };
    const row = { ...open, phase: 'merged' as const, mergeable: null, repository };
    const getBranches = jest
      .fn()
      .mockResolvedValue({ ...branches(), pullRequest: open, pullRequests: [row] });
    const client = { getBranches } as unknown as VerityClient;
    const { result } = await renderHook(() => useBranches(client, 'merged-row'));
    await act(async () => {});
    expect(result.current.pullRequests).toEqual([row]);
  });

  // A read that failed must not leave Merge on the row it no longer refreshed.
  it('shows the status a read names on the kept row of the same pull request', async () => {
    const good = { ...branches('open', 'success').pullRequest!, mergeable: true };
    const row = {
      ...good,
      repository: { id: 'app', name: 'app', owner: 'example', repo: 'repo', isDefault: true },
    };
    const failed = { ...good, pipeline: 'unknown' as const, mergeable: null };
    const getBranches = jest
      .fn()
      .mockResolvedValueOnce({ ...branches(), pullRequest: good, pullRequests: [row] })
      .mockResolvedValueOnce({ ...branches(), pullRequest: failed, pullRequests: null });
    const client = { getBranches } as unknown as VerityClient;
    const { result } = await renderHook(() => useBranches(client, 'rows-failed'));
    await act(async () => {});
    expect(result.current.pullRequests[0]).toMatchObject({ mergeable: true });
    await changed();
    expect(result.current.pullRequests[0]).toMatchObject({
      pipeline: 'unknown',
      mergeable: null,
      repository: { id: 'app' },
    });
  });

  it('aborts the previous identity and ignores its late response', async () => {
    const old = deferred<BranchList>();
    const next = deferred<BranchList>();
    const getBranches = jest.fn().mockReturnValueOnce(old.promise).mockReturnValue(next.promise);
    const client = { getBranches } as unknown as VerityClient;
    const hook = await renderHook(({ id }: { id: string }) => useBranches(client, id), {
      initialProps: { id: 'old' },
    });
    const signal = getBranches.mock.calls[0][1] as AbortSignal;
    expect(signal.aborted).toBe(false);
    await hook.rerender({ id: 'next' });
    expect(signal.aborted).toBe(true);
    await act(async () => old.resolve({ ...branches(), current: 'stale' }));
    expect(hook.result.current.current).not.toBe('stale');
    await act(async () => next.resolve({ ...branches(), current: 'next' }));
    expect(hook.result.current.current).toBe('next');
  });

  it('aborts an unfinished read on blur without publishing its late snapshot', async () => {
    const slow = deferred<BranchList>();
    const getBranches = jest.fn().mockReturnValue(slow.promise);
    const client = { getBranches } as unknown as VerityClient;
    const hook = await renderHook(() => useBranches(client, 's'));
    const signal = getBranches.mock.calls[0][1] as AbortSignal;
    mockFocused = false;
    await hook.rerender({});
    expect(signal.aborted).toBe(true);
    await act(async () => slow.resolve(branches()));
    expect(hook.result.current.current).toBeUndefined();
  });

  it('defers automatic refreshes while blurred or backgrounded until focus returns', async () => {
    const client = {
      getBranches: jest.fn().mockResolvedValue(branches()),
    } as unknown as VerityClient;
    const hook = await renderHook(() => useBranches(client, 's'));
    await advance(0);
    mockFocused = false;
    await hook.rerender({});
    await act(() => hook.result.current.refresh());
    await advance(0);
    expect(client.getBranches).toHaveBeenCalledTimes(1);
    mockFocused = true;
    await hook.rerender({});
    await advance(0);
    expect(client.getBranches).toHaveBeenCalledTimes(2);
    await act(() => listeners.forEach((listener) => listener('background')));
    await act(() => hook.result.current.refresh());
    await advance(0);
    expect(client.getBranches).toHaveBeenCalledTimes(2);
    await act(() => listeners.forEach((listener) => listener('active')));
    await advance(0);
    expect(client.getBranches).toHaveBeenCalledTimes(3);
    await hook.unmount();
  });

  it('paints a known PR synchronously and revalidates without hiding it', async () => {
    const slow = deferred<BranchList>();
    const getBranches = jest.fn().mockReturnValue(slow.promise);
    const client = { getBranches } as unknown as VerityClient;
    rememberBranches(client, 's', branches());
    const hook = await renderHook(() => useBranches(client, 's'));
    expect(hook.result.current.pullRequest?.number).toBe(42);
    expect(hook.result.current.loading).toBe(false);
    await act(async () => slow.resolve(branches('closed', 'success')));
    expect(hook.result.current.pullRequest?.phase).toBe('closed');
  });

  it('paints a PR carried by the overview before a slow opening request resolves', async () => {
    const slow = deferred<BranchList>();
    const client = {
      getBranches: jest.fn().mockReturnValue(slow.promise),
    } as unknown as VerityClient;
    const known = branches();
    seedSessionBranches(client, {
      sessionId: 's',
      branch: known.current,
      pullRequest: known.pullRequest,
    } as SessionSummary);
    const hook = await renderHook(() => useBranches(client, 's'));
    expect(hook.result.current.pullRequest).toEqual(known.pullRequest);
    await act(async () => slow.resolve(branches('merged', 'success')));
    expect(hook.result.current.pullRequest?.phase).toBe('merged');
    await hook.unmount();
    const reopened = await renderHook(() => useBranches(client, 's'));
    expect(reopened.result.current.pullRequest?.phase).toBe('merged');
    await reopened.unmount();
  });

  it('never carries cached PR state into a different session or client', async () => {
    const slow = deferred<BranchList>();
    const client = {
      getBranches: jest.fn().mockReturnValue(slow.promise),
    } as unknown as VerityClient;
    rememberBranches(client, 's', branches());
    const hook = await renderHook<
      ReturnType<typeof useBranches>,
      { id: string; api: VerityClient }
    >(({ id, api }) => useBranches(api, id), {
      initialProps: { id: 's', api: client },
    });
    expect(hook.result.current.currentPr).toBe(42);
    await hook.rerender({ id: 'other', api: client });
    expect(hook.result.current.currentPr).toBeNull();
    const other = {
      getBranches: jest.fn().mockReturnValue(slow.promise),
    } as unknown as VerityClient;
    await hook.rerender({ id: 's', api: other });
    expect(hook.result.current.currentPr).toBeNull();
    await hook.unmount();
    await act(async () => slow.resolve(branches()));
  });

  it('preserves the permission rejection reason for the PR bar', async () => {
    const client = {
      getBranches: jest.fn().mockResolvedValue(branches()),
      mergePullRequest: jest.fn().mockRejectedValue(
        new VerityApiError(403, 'A maintainer must merge it.', {
          code: 'merge_permission_denied',
        }),
      ),
    } as unknown as VerityClient;
    const hook = await renderHook(() => useBranches(client, 's'));
    await advance(0);
    await act(async () => {
      expect(await hook.result.current.mergePullRequest(42)).toEqual({
        ok: false,
        message: 'A maintainer must merge it.',
        permissionDenied: true,
      });
    });
    expect(hook.result.current.pullRequest?.phase).toBe('open');
  });

  it.each(['merge_status_pending', 'merge_status_unavailable'])(
    'preserves %s as retryable while refreshing status',
    async (code) => {
      const slow = deferred<BranchList>();
      const client = {
        getBranches: jest.fn().mockResolvedValueOnce(branches()).mockReturnValue(slow.promise),
        mergePullRequest: jest.fn().mockRejectedValue(
          new VerityApiError(code === 'merge_status_pending' ? 409 : 503, 'Refresh status.', {
            code,
          }),
        ),
      } as unknown as VerityClient;
      const hook = await renderHook(() => useBranches(client, 's'));
      await advance(0);
      await act(async () => {
        expect(await hook.result.current.mergePullRequest(42)).toMatchObject({
          ok: false,
          retryable: true,
        });
      });
      expect(client.getBranches).toHaveBeenCalledTimes(2);
      await hook.unmount();
      await act(async () => slow.resolve(branches()));
    },
  );

  it.each([
    [
      'a dropped connection',
      new Error('Direct Core request failed: Pinned TLS transport failed [NSURLErrorDomain:-1005]'),
    ],
    ['a relay 502', new VerityApiError(502, 'Direct Core request failed: upstream')],
    ['a relay 504', new VerityApiError(504, 'Direct Core request failed: timeout')],
  ])('treats a merge ending in %s as unconfirmed, not refused', async (_case, failure) => {
    // Leaving the app mid-request drops the connection, and a relay's 502/504 says
    // nothing about Core either; the merge may have gone through. Showing the
    // diagnostics as a refusal would block the button.
    const slow = deferred<BranchList>();
    const client = {
      getBranches: jest.fn().mockResolvedValueOnce(branches()).mockReturnValue(slow.promise),
      mergePullRequest: jest.fn().mockRejectedValue(failure),
    } as unknown as VerityClient;
    const hook = await renderHook(() => useBranches(client, 's'));
    await advance(0);
    await act(async () => {
      const result = await hook.result.current.mergePullRequest(42);
      expect(result).toMatchObject({ ok: false, retryable: true });
      expect(result.ok ? '' : result.message).not.toMatch(/Direct Core|NSURLErrorDomain/u);
    });
    expect(client.getBranches).toHaveBeenCalledTimes(2);
    await hook.unmount();
    await act(async () => slow.resolve(branches()));
  });

  it('uses the legacy PR snapshot when the server omits the list', async () => {
    const client = {
      getBranches: jest.fn().mockResolvedValue(branches()),
    } as unknown as VerityClient;
    const legacy = branches();
    rememberBranches(client, 's', legacy);
    const hook = await renderHook(() => useBranches(client, 's'));
    expect(hook.result.current.pullRequests).toEqual([legacy.pullRequest]);
    await advance(0);
  });

  it.each([false, true])(
    'shows an omitted open primary PR (with other rows: %s)',
    async (otherRows) => {
      const snapshot = branches();
      const primary = snapshot.pullRequest!;
      const rows = otherRows
        ? [
            {
              ...primary,
              number: 41,
              url: 'https://github.com/example/repo/pull/41',
              repository: {
                id: 'main',
                name: 'repo',
                owner: 'example',
                repo: 'repo',
                isDefault: true,
              },
            },
            {
              ...primary,
              url: 'https://github.com/example/api/pull/42',
              repository: {
                id: 'api',
                name: 'api',
                owner: 'example',
                repo: 'api',
                isDefault: false,
              },
            },
          ]
        : [];
      const client = {
        getBranches: jest.fn().mockResolvedValue({ ...snapshot, pullRequests: rows }),
      } as unknown as VerityClient;
      const { result } = await renderHook(() => useBranches(client, 's'));
      await advance(0);
      expect(result.current.pullRequests).toEqual([primary, ...rows]);
    },
  );

  it('updates cached merge state immediately while revalidation is pending', async () => {
    const slow = deferred<BranchList>();
    const client = {
      getBranches: jest.fn().mockReturnValue(slow.promise),
      mergePullRequest: jest.fn().mockResolvedValue(undefined),
    } as unknown as VerityClient;
    rememberBranches(client, 's', branches());
    const hook = await renderHook(() => useBranches(client, 's'));
    let merged!: ReturnType<typeof hook.result.current.mergePullRequest>;
    await act(() => {
      merged = hook.result.current.mergePullRequest(42);
    });
    await advance(0);
    expect(cachedBranches(client, 's')?.pullRequest?.phase).toBe('merged');
    await act(async () => {
      slow.resolve(branches('merged', 'success'));
      await merged;
    });
  });

  it('makes live refreshes silent and preserves an in-flight response', async () => {
    const slow = deferred<BranchList>();
    const getBranches = jest.fn().mockImplementation(() => Promise.resolve(branches()));
    const client = { getBranches } as unknown as VerityClient;
    const hook = await renderHook(() => useBranches(client, 's'));
    await advance(0);
    await advance(3_000);
    await act(async () => hook.result.current.refresh());
    getBranches.mockReturnValueOnce(slow.promise);
    await changed();
    expect(getBranches).toHaveBeenCalledTimes(3);
    expect(hook.result.current.loading).toBe(false);
    await advance(15_000);
    expect(getBranches).toHaveBeenCalledTimes(3);
    await act(async () => slow.resolve(branches()));
  });

  it('queues only one explicit followup behind an in-flight poll', async () => {
    const slow = deferred<BranchList>();
    const getBranches = jest.fn().mockResolvedValue(branches()).mockReturnValueOnce(slow.promise);
    const client = { getBranches } as unknown as VerityClient;
    const hook = await renderHook(() => useBranches(client, 's'));
    await act(() => {
      hook.result.current.refresh();
      hook.result.current.refresh();
    });
    await advance(10_000);
    expect(getBranches).toHaveBeenCalledTimes(1);
    await act(async () => slow.resolve(branches()));
    expect(getBranches).toHaveBeenCalledTimes(2);
  });

  it('reads again after a branch mutation even when an older poll is pending', async () => {
    const old = deferred<BranchList>();
    const getBranches = jest.fn().mockResolvedValue(branches());
    const switchBranch = jest.fn().mockResolvedValue(undefined);
    const client = { getBranches, switchBranch } as unknown as VerityClient;
    const hook = await renderHook(() => useBranches(client, 's'));
    await advance(0);
    getBranches.mockReturnValueOnce(old.promise);
    await changed();
    let switched!: ReturnType<typeof hook.result.current.switchTo>;
    await act(() => {
      switched = hook.result.current.switchTo({ branch: 'fix/new' });
    });
    await advance(0);
    getBranches.mockResolvedValue({ ...branches(), current: 'fix/new' });
    await act(async () => {
      old.resolve(branches());
      await switched;
    });
    expect(getBranches).toHaveBeenCalledTimes(3);
    expect(hook.result.current.current).toBe('fix/new');
  });

  it.each(['open', 'merged', 'closed'] as const)(
    'refreshes %s PRs on hints without periodic HTTP requests',
    async (phase) => {
      const getBranches = jest.fn().mockResolvedValue(branches(phase));
      const client = { getBranches } as unknown as VerityClient;
      await renderHook(() => useBranches(client, 's'));
      await advance(0);
      await advance(60_000);
      expect(getBranches).toHaveBeenCalledTimes(1);
      await changed();
      expect(getBranches).toHaveBeenCalledTimes(2);
    },
  );

  it('ignores an in-flight background response and pauses until foreground', async () => {
    const slow = deferred<BranchList>();
    const getBranches = jest.fn().mockResolvedValue(branches()).mockReturnValueOnce(slow.promise);
    const client = { getBranches } as unknown as VerityClient;
    const hook = await renderHook(() => useBranches(client, 's'));
    await act(() => listeners.forEach((listener) => listener('background')));
    await act(async () => slow.resolve(branches()));
    expect(hook.result.current.current).toBeUndefined();
    await advance(60_000);
    expect(getBranches).toHaveBeenCalledTimes(1);
    await act(() => listeners.forEach((listener) => listener('active')));
    await advance(0);
    expect(getBranches).toHaveBeenCalledTimes(2);
    mockFocused = false;
    await hook.rerender({});
    await advance(60_000);
    expect(getBranches).toHaveBeenCalledTimes(2);
  });
});
