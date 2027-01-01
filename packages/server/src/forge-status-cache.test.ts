import { describe, expect, it, vi } from 'vitest';
import {
  SETTLED_MERGED_READ_MS,
  createForgeStatusCache,
  selectBranchStatus,
} from './forge-status-cache.js';
import type { PullRequestStatus } from './forge-provider.js';
const id = { authority: 'connection:v1', owner: 'team', repo: 'app' };
const status: PullRequestStatus = {
  number: 1,
  title: 'Update',
  url: 'https://example.test/1',
  phase: 'open',
  pipeline: 'failure',
  mergeable: false,
  checks: { completed: 1, total: 1, failed: 1, pending: 0, successful: 0 },
};
describe('shared forge status', () => {
  it('coalesces UI and repair readers across worktrees', async () => {
    const cache = createForgeStatusCache();
    const load = vi.fn(async () => status);
    await Promise.all([cache.read(id, 'renovate/x', load), cache.read(id, 'renovate/x', load)]);
    await cache.read(id, 'renovate/x', load);
    expect(load).toHaveBeenCalledTimes(1);
  });
  // Kept apart, the two readers named different pull requests of a reused branch.
  it('answers readers that report failures from the same observation', async () => {
    const cache = createForgeStatusCache();
    const merged = { ...status, phase: 'merged' as const };
    const load = vi.fn(async () => merged);
    const [first, second] = await Promise.all([
      cache.read(id, 'x', load),
      cache.read(id, 'x', load, true),
    ]);
    expect([first, second, await cache.read(id, 'x', load, true)]).toEqual([
      merged,
      merged,
      merged,
    ]);
    expect(load).toHaveBeenCalledTimes(1);

    const fail = async () => {
      throw new Error('offline');
    };
    const failed = await Promise.allSettled([
      cache.read(id, 'y', fail),
      cache.read(id, 'y', fail, true),
    ]);
    expect(failed.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
  });
  it('does not share status across credentials or repositories', async () => {
    const cache = createForgeStatusCache();
    const load = vi.fn(async () => status);
    await cache.read(id, 'x', load);
    await cache.read({ ...id, authority: 'connection:v2' }, 'x', load);
    await cache.read({ ...id, repo: 'other' }, 'x', load);
    expect(load).toHaveBeenCalledTimes(3);
  });
  it('clears actionable stale failures on errors and backs off', async () => {
    let now = 0;
    const cache = createForgeStatusCache(() => now);
    await cache.read(id, 'x', async () => status);
    now = 31_000;
    const fail = vi.fn(async () => {
      throw new Error('offline');
    });
    expect(await cache.read(id, 'x', fail)).toMatchObject({
      pipeline: 'unknown',
      checks: { failed: 0 },
    });
    now += 10_000;
    await cache.read(id, 'x', fail);
    expect(fail).toHaveBeenCalledTimes(1);
  });
});

it('disowns a pending response after a repository mutation', async () => {
  const cache = createForgeStatusCache();
  let finish!: (value: PullRequestStatus) => void;
  const old = cache.read(
    id,
    'x',
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await Promise.resolve();
  cache.invalidate(id);
  await cache.read(id, 'x', () => Promise.resolve({ ...status, headSha: 'new' }));
  finish(status);
  expect(await old).toMatchObject({ pipeline: 'unknown' });
  const load = vi.fn(() => Promise.resolve(status));
  expect(await cache.read(id, 'x', load)).toMatchObject({ headSha: 'new' });
  expect(load).not.toHaveBeenCalled();
});

it('preserves the forge-specific fallback when the first branch has no PR', () => {
  const merged: PullRequestStatus = { ...status, phase: 'merged' };
  expect(selectBranchStatus([null, merged], 'forgejo')).toBe(merged);
  expect(selectBranchStatus([null, merged], 'github')).toBeNull();
  expect(selectBranchStatus([merged, status], 'forgejo')).toBe(status);
});

it('keeps healthy unknown CI on the fast discovery cadence', async () => {
  let now = 0;
  const cache = createForgeStatusCache(() => now);
  const load = vi.fn(async () => ({
    ...status,
    pipeline: 'unknown' as const,
    mergeable: null,
    checks: { completed: 0, total: 0, successful: 0, failed: 0, pending: 0 },
  }));
  for (now = 0; now <= 60_000; now += 15_000) await cache.read(id, 'x', load);
  expect(load).toHaveBeenCalledTimes(5);
});

it('does not start an invalidated read that was waiting for an upstream slot', async () => {
  const cache = createForgeStatusCache();
  let finish!: (value: PullRequestStatus) => void;
  const held = new Promise<PullRequestStatus>((resolve) => {
    finish = resolve;
  });
  const first = cache.read(id, 'first', () => held);
  const second = cache.read(id, 'second', () => held);
  const queuedLoad = vi.fn(async () => status);
  const queued = cache.read(id, 'queued', queuedLoad);
  await Promise.resolve();
  cache.invalidate(id);
  finish(status);
  await Promise.all([first, second, queued]);
  expect(queuedLoad).not.toHaveBeenCalled();
});

it('shares an opaque observation scope until mutation or credential change', async () => {
  const cache = createForgeStatusCache();
  const load = vi.fn<(scope: object) => Promise<null>>(async () => null);
  await cache.read(id, 'a', load);
  await cache.read(id, 'b', load);
  const generation = load.mock.calls[0]![0];
  expect(generation).toBeDefined();
  expect(load.mock.calls[1]![0]).toBe(generation);
  cache.invalidate(id);
  await cache.read(id, 'a', load);
  expect(load.mock.calls[2]![0]).not.toBe(generation);
  await cache.read({ ...id, authority: 'new-credential' }, 'a', load);
  expect(load.mock.calls[3]![0]).not.toBe(load.mock.calls[2]![0]);
});

it('evicts idle observation scopes without disowning running scopes', async () => {
  const cache = createForgeStatusCache();
  let finish!: (value: null) => void;
  const pending = cache.read(
    id,
    'held',
    () =>
      new Promise<null>((resolve) => {
        finish = resolve;
      }),
  );
  await Promise.resolve();
  let firstScope: object | undefined;
  const oldest = { ...id, repo: 'oldest' };
  await cache.read(oldest, 'x', async (scope) => {
    firstScope = scope;
    return null;
  });
  for (let index = 0; index < 4096; index++)
    await cache.read({ ...id, repo: `repo-${index}` }, 'x', async () => null);
  let nextScope: object | undefined;
  await cache.read(oldest, 'y', async (scope) => {
    nextScope = scope;
    return null;
  });
  expect(firstScope).toBeDefined();
  expect(nextScope).toBeDefined();
  expect(nextScope).not.toBe(firstScope);
  const unexpected = vi.fn(async () => null);
  const joined = cache.read(id, 'held', unexpected);
  finish(null);
  await Promise.all([pending, joined]);
  expect(unexpected).not.toHaveBeenCalled();
});

it('clears actionable fields on explicitly failed provider observations', async () => {
  let now = 0;
  const cache = createForgeStatusCache(() => now);
  const load = vi.fn(async () => ({
    ...status,
    observationFailed: true,
    mergeState: 'dirty' as const,
  }));
  expect(await cache.read(id, 'x', load)).toMatchObject({
    pipeline: 'unknown',
    observationFailed: true,
    mergeable: null,
    checks: { failed: 0 },
  });
  expect(await cache.read(id, 'x', load)).not.toHaveProperty('mergeState');
  now = 14_999;
  await cache.read(id, 'x', load);
  expect(load).toHaveBeenCalledTimes(1);
  // The sweep backs off; a viewer waiting for Merge asks again soon.
  now = 15_000;
  await cache.read(id, 'x', load, false, { background: true });
  expect(load).toHaveBeenCalledTimes(1);
  await cache.read(id, 'x', load);
  expect(load).toHaveBeenCalledTimes(2);
});

describe('branch-scoped invalidation', () => {
  it('re-reads only the invalidated branch and keeps the rest of the repository cached', async () => {
    const cache = createForgeStatusCache();
    const load = vi.fn(async () => status);
    const other = vi.fn(async () => ({ ...status, number: 2 }));
    await cache.read(id, 'active', load);
    await cache.read(id, 'idle', other);
    cache.invalidateBranches(id, ['active']);
    await cache.read(id, 'active', load);
    await cache.read(id, 'idle', other);
    // Project-wide invalidation on every agent tool call re-read every other PR.
    expect(load).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('does not let a read that started before the invalidation become the cached answer', async () => {
    const cache = createForgeStatusCache();
    let finish!: (value: PullRequestStatus) => void;
    const old = cache.read(
      id,
      'active',
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await vi.waitFor(() => expect(finish).toBeDefined());
    cache.invalidateBranches(id, ['active']);
    finish(status);
    await old;
    const fresh = vi.fn(async () => ({ ...status, pipeline: 'success' as const }));
    expect(await cache.read(id, 'active', fresh)).toMatchObject({ pipeline: 'success' });
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it('keeps coalescing onto the replacement read when the superseded one settles', async () => {
    const cache = createForgeStatusCache();
    const finishers: ((value: PullRequestStatus) => void)[] = [];
    const load = vi.fn(
      () =>
        new Promise<PullRequestStatus>((resolve) => {
          finishers.push(resolve);
        }),
    );
    const old = cache.read(id, 'active', load);
    await vi.waitFor(() => expect(finishers).toHaveLength(1));
    cache.invalidateBranches(id, ['active']);
    const replacement = cache.read(id, 'active', load);
    await vi.waitFor(() => expect(finishers).toHaveLength(2));
    finishers[0]!(status);
    await old;
    // The superseded read must not clear the replacement's pending entry.
    const joined = cache.read(id, 'active', load);
    finishers[1]!(status);
    await Promise.all([replacement, joined]);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('background cadence', () => {
  const quiet: PullRequestStatus = {
    ...status,
    pipeline: 'success',
    mergeable: true,
    checks: { completed: 1, total: 1, failed: 0, pending: 0, successful: 1 },
  };
  /** Forge reads of one branch over ten minutes of 30-second sweeps. */
  const sweepReads = async (value: PullRequestStatus | null, background: boolean) => {
    let now = 0;
    const cache = createForgeStatusCache(() => now);
    const load = vi.fn(async () => value);
    for (; now < 600_000; now += 30_000)
      await cache.read(id, 'feature', load, true, { background });
    return load.mock.calls.length;
  };

  // The sweep reads every branch of every session, watched or not. At a
  // viewer's cadence each pass re-read a branch without a pull request (5 s)
  // and a quiet open one (30 s), so the sweep alone spent most of the quota.
  it('reads quiet branches a quarter as often as a viewer would', async () => {
    expect(await sweepReads(null, false)).toBe(20);
    expect(await sweepReads(null, true)).toBe(5);
    expect(await sweepReads(quiet, false)).toBe(20);
    expect(await sweepReads(quiet, true)).toBe(5);
  });

  // A repair or a ready notification waits for CI to finish.
  it('keeps following running CI at every sweep', async () => {
    expect(await sweepReads({ ...quiet, pipeline: 'running' }, true)).toBe(20);
  });

  // Opening a session must not show the sweep's older answer.
  it('lets a viewer read past an observation the sweep would still accept', async () => {
    let now = 0;
    const cache = createForgeStatusCache(() => now);
    const load = vi.fn(async () => quiet);
    await cache.read(id, 'feature', load, true, { background: true });
    now = 60_000;
    await cache.read(id, 'feature', load, true, { background: true });
    expect(load).toHaveBeenCalledTimes(1);
    await cache.read(id, 'feature', load, true);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('settled heads', () => {
  const finished: PullRequestStatus = {
    ...status,
    headSha: 'aaa',
    pipeline: 'success',
    mergeable: true,
    checks: { completed: 1, total: 1, failed: 0, pending: 0, successful: 1 },
  };
  /** Forge reads over twenty minutes of QA monitoring passes, two minutes apart,
   * each naming the head the pull request listing showed at that time. */
  const monitoringReads = async (
    value: PullRequestStatus,
    headAt: (now: number) => string = () => 'aaa',
    { background = true, hint = true } = {},
  ) => {
    let now = 0;
    const cache = createForgeStatusCache(() => now);
    const load = vi.fn(async () => ({ ...value, headSha: headAt(now) }));
    for (; now < 1_200_000; now += 120_000)
      await cache.read(id, 'feature', load, false, {
        background,
        ...(hint ? { headSha: headAt(now) } : {}),
      });
    return load.mock.calls.length;
  };

  // QA monitoring lists every open pull request with its head every two
  // minutes; re-reading each status at about four calls apiece made it the
  // largest consumer of the GitHub quota.
  it('keeps finished CI on a head that has not moved for ten minutes', async () => {
    expect(await monitoringReads(finished)).toBe(2);
    expect(await monitoringReads(finished, undefined, { hint: false })).toBe(10);
  });

  // A push must be seen at the next pass, running CI must be followed, and a
  // viewer never gets the monitoring's older answer.
  it('reads again for a new head, unfinished CI or a viewer', async () => {
    expect(await monitoringReads(finished, (now) => (now < 240_000 ? 'aaa' : 'bbb'))).toBe(3);
    expect(await monitoringReads({ ...finished, pipeline: 'running' })).toBe(10);
    const unchecked = { ...finished.checks, completed: 0, total: 0, successful: 0 };
    expect(await monitoringReads({ ...finished, checks: unchecked })).toBe(10);
    expect(await monitoringReads(finished, undefined, { background: false })).toBe(10);
  });

  // A re-run on the same head is the usual next step after a failure, and
  // GitHub answers `mergeable: null` while it still computes it after a push.
  it('keeps the usual cadence for a failure or unknown mergeability', async () => {
    expect(await monitoringReads({ ...finished, pipeline: 'failure' })).toBe(10);
    expect(await monitoringReads({ ...finished, mergeable: null })).toBe(10);
    let unnamed = 0;
    const cache = createForgeStatusCache(() => unnamed);
    const load = vi.fn(async (): Promise<PullRequestStatus> => {
      const withoutHead = { ...finished };
      delete withoutHead.headSha;
      return withoutHead;
    });
    for (; unnamed < 1_200_000; unnamed += 120_000)
      await cache.read(id, 'feature', load, false, { background: true, headSha: 'aaa' });
    expect(load).toHaveBeenCalledTimes(10);
  });

  // A viewer may have refreshed the old head moments before the push.
  it('reads at once when the listed head differs from a fresh observation', async () => {
    let now = 0;
    const cache = createForgeStatusCache(() => now);
    let head = 'aaa';
    const load = vi.fn(async () => ({ ...finished, headSha: head }));
    await cache.read(id, 'feature', load);
    head = 'bbb';
    now = 10_000;
    expect(
      (await cache.read(id, 'feature', load, false, { background: true, headSha: 'bbb' }))?.headSha,
    ).toBe('bbb');
    expect(load).toHaveBeenCalledTimes(2);
  });
});

// The session sweep reads every pull request a session has recorded, merged
// ones included, through this cache. At five minutes each merged one cost a
// head lookup and the merge commit's workflow runs, forever; the session cache
// above it had the longer cadence, but this one read again regardless.
describe('a merged pull request read in the background', () => {
  const WINDOW_MS = 2 * 60 * 60_000;
  const reads = async (value: PullRequestStatus, background: boolean) => {
    let now = 0;
    const cache = createForgeStatusCache(() => now);
    const load = vi.fn(async () => value);
    for (; now < WINDOW_MS; now += 30_000)
      await cache.read(id, 'feature\u00007', load, false, { background });
    return load.mock.calls.length;
  };
  const merged: PullRequestStatus = {
    ...status,
    phase: 'merged',
    pipeline: 'success',
    checks: { completed: 2, total: 2, failed: 0, pending: 0, successful: 2 },
  };

  it('is read every half hour once its merge commit has finished, green or red', async () => {
    expect(await reads(merged, true)).toBe(WINDOW_MS / SETTLED_MERGED_READ_MS);
    expect(
      await reads(
        {
          ...merged,
          pipeline: 'failure',
          checks: { completed: 2, total: 2, failed: 1, pending: 0, successful: 1 },
        },
        true,
      ),
    ).toBe(WINDOW_MS / SETTLED_MERGED_READ_MS);
  });

  // New work on the branch reaches the sweep through the session's activity,
  // which invalidates the branch; the half hour must not hide it.
  it('reads again at once after its branch is invalidated', async () => {
    let now = 0;
    const cache = createForgeStatusCache(() => now);
    const load = vi.fn(async () => merged);
    await cache.read(id, 'feature\u00007', load, false, { background: true });
    now = 60_000;
    await cache.read(id, 'feature\u00007', load, false, { background: true });
    expect(load).toHaveBeenCalledTimes(1);
    cache.invalidateBranches(id, ['feature']);
    await cache.read(id, 'feature\u00007', load, false, { background: true });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps five minutes for a viewer, a closed one and unfinished CI', async () => {
    expect(await reads(merged, false)).toBe(24);
    expect(await reads({ ...merged, phase: 'closed' }, true)).toBe(24);
    expect(
      await reads(
        {
          ...merged,
          pipeline: 'failure',
          checks: { completed: 1, total: 2, failed: 1, pending: 1, successful: 0 },
        },
        true,
      ),
    ).toBe(24);
  });
});
