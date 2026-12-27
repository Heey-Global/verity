import { describe, expect, it, vi } from 'vitest';
import type { SessionRecord } from '@verity/store';
import type { PullRequestStatus } from './github.js';
import { SETTLED_MERGED_READ_MS } from './forge-status-cache.js';
import { createSessionPrCache } from './session-pr-cache.js';

const session: SessionRecord = {
  sessionId: 's1',
  worktree: '/wt/s1',
  model: 'm',
  name: null,
  projectId: null,
  lastSeenEventCount: null,
};
const pr: PullRequestStatus = {
  number: 1,
  title: 'Example',
  url: 'https://github.com/example/repo/pull/1',
  phase: 'open',
  pipeline: 'running',
  mergeable: null,
  checks: { completed: 0, total: 1, successful: 0, failed: 0, pending: 1 },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('shared session PR cache', () => {
  it('refreshes terminal status on activity while retaining failure backoff and identity', async () => {
    let now = 0;
    const load = vi
      .fn<() => Promise<PullRequestStatus | null>>()
      .mockResolvedValueOnce({ ...pr, phase: 'merged', pipeline: 'success' })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ ...pr, number: 2 });
    const cache = createSessionPrCache({ load, now: () => now });
    await cache.get(session);
    expect(cache.invalidate(session.worktree, true)).toBe(true);
    expect(await cache.get(session)).toMatchObject({ number: 1, pipeline: 'unknown' });
    now = 1_000;
    expect(cache.invalidate(session.worktree, true)).toBe(false);
    await cache.get(session);
    expect(load).toHaveBeenCalledTimes(2);
    now = 30_000;
    expect(cache.invalidate(session.worktree, true)).toBe(true);
    expect(await cache.get(session)).toMatchObject({ number: 2, phase: 'open' });
  });

  it('uses fresh forge identity and phase when presentation fails', async () => {
    let status = pr;
    let fail = false;
    const cache = createSessionPrCache({
      load: async () => status,
      present: async (_session, current) => {
        if (fail) throw new Error('workspace unavailable');
        return current;
      },
    });
    await cache.get(session);
    status = { ...pr, phase: 'merged' };
    fail = true;
    cache.invalidate(session.worktree, true);
    await cache.get(session);
    expect(cache.peek(session.worktree)?.phase).toBe('merged');
    status = { ...pr, number: 2, url: 'https://example.test/pr/2' };
    cache.invalidate(session.worktree, true);
    await cache.get(session);
    expect(cache.peek(session.worktree)).toEqual(status);
  });

  it('keeps hidden terminal PR status available to automation', async () => {
    const terminal = { ...pr, phase: 'merged' as const };
    const onChange = vi.fn();
    const cache = createSessionPrCache({
      load: async () => terminal,
      present: async () => null,
      onChange,
    });
    expect(await cache.get(session)).toEqual(terminal);
    expect(cache.peek(session.worktree)).toBeNull();
    expect(onChange).toHaveBeenCalledWith(session, null);
  });

  it('shares an in-flight read and its result across foreground and background consumers', async () => {
    const read = deferred<PullRequestStatus>();
    const load = vi.fn(() => read.promise);
    const cache = createSessionPrCache({ load });
    const first = cache.get(session, { background: true });
    const second = cache.get(session);
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    read.resolve(pr);
    expect(await first).toBe(pr);
    expect(await second).toBe(pr);
    expect(await cache.get(session)).toBe(pr);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('publishes changed status from any reader before resolving, without notifying cached reads', async () => {
    let now = 0;
    let status: PullRequestStatus | null = pr;
    const changed = vi.fn();
    const cache = createSessionPrCache({
      load: async () => status,
      now: () => now,
      onChange: changed,
    });
    await cache.get(session, { background: true });
    expect(changed).toHaveBeenLastCalledWith(session, pr);
    await cache.get(session);
    now += 30_000;
    await cache.get(session);
    expect(changed).toHaveBeenCalledTimes(1);
    status = { ...pr, checks: { ...pr.checks, completed: 1, pending: 0 } };
    now += 15_000;
    await cache.get(session);
    expect(changed).toHaveBeenLastCalledWith(session, status);
    status = null;
    now += 15_000;
    await cache.get(session);
    expect(changed).toHaveBeenLastCalledWith(session, null);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('does not publish a disowned read after invalidation', async () => {
    const read = deferred<PullRequestStatus>();
    const changed = vi.fn();
    const cache = createSessionPrCache({ load: () => read.promise, onChange: changed });
    const pending = cache.get(session);
    await Promise.resolve();
    cache.invalidate(session.worktree);
    read.resolve(pr);
    await pending;
    expect(changed).not.toHaveBeenCalled();
  });

  it('limits expensive discovery to one session at a time', async () => {
    const read = deferred<PullRequestStatus>();
    const load = vi
      .fn<(session: SessionRecord) => Promise<PullRequestStatus | null>>()
      .mockReturnValueOnce(read.promise)
      .mockResolvedValue(pr);
    const cache = createSessionPrCache({ load });
    const first = cache.get(session);
    const next = cache.get({ ...session, sessionId: 's2', worktree: '/wt/s2' });
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    read.resolve(pr);
    await Promise.all([first, next]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('prioritizes the opened session over queued overview or background discovery', async () => {
    const read = deferred<PullRequestStatus>();
    const load = vi
      .fn<(session: SessionRecord) => Promise<PullRequestStatus | null>>()
      .mockReturnValueOnce(read.promise)
      .mockResolvedValue(pr);
    const cache = createSessionPrCache({ load });
    const first = cache.get(session);
    await Promise.resolve();
    const background = { ...session, worktree: '/wt/background' };
    const viewed = { ...session, worktree: '/wt/viewed' };
    const slow = cache.get(background, { background: true });
    const view = cache.get(viewed);
    // A foreground request promotes an already queued read instead of duplicating it.
    const promoted = cache.get(viewed, { priority: true });
    read.resolve(pr);
    await Promise.all([first, slow, view, promoted]);
    expect(load.mock.calls.map(([value]) => value.worktree)).toEqual([
      session.worktree,
      viewed.worktree,
      background.worktree,
    ]);
  });

  it('refreshes active CI promptly but polls settled and terminal PRs less often', async () => {
    let now = 0;
    let status = pr;
    const load = vi.fn(async () => status);
    const cache = createSessionPrCache({ load, now: () => now });
    await cache.get(session);
    now = 10_000;
    await cache.get(session);
    expect(load).toHaveBeenCalledTimes(1);
    now = 15_000;
    status = { ...pr, pipeline: 'success', mergeable: true };
    await cache.get(session);
    now = 35_000;
    await cache.get(session);
    expect(load).toHaveBeenCalledTimes(2);
    now = 45_000;
    await cache.get(session);
    expect(load).toHaveBeenCalledTimes(3);
    now = 100_000;
    await cache.get(session, { background: true });
    expect(load).toHaveBeenCalledTimes(3);
    now = 165_000;
    status = { ...status, phase: 'merged' };
    await cache.get(session, { background: true });
    now = 300_000;
    await cache.get(session);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('re-reads a green PR quickly while GitHub is still computing mergeability', async () => {
    // The merge button waits on this answer; a 30s settled cadence left it dead for
    // up to half a minute after GitHub had already finished its merge test.
    let now = 0;
    let status: PullRequestStatus = { ...pr, pipeline: 'success', mergeable: null };
    const load = vi.fn(async () => status);
    const cache = createSessionPrCache({ load, now: () => now });
    await cache.get(session);
    now = 14_999;
    await cache.get(session);
    expect(load).toHaveBeenCalledTimes(1);
    now = 15_000;
    status = { ...status, mergeable: true };
    expect(await cache.get(session)).toMatchObject({ mergeable: true });
    expect(load).toHaveBeenCalledTimes(2);
    now = 40_000;
    await cache.get(session);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('falls back to the settled cadence when an open PR never gets any checks', async () => {
    // A repository without CI never leaves the "checks not started yet" state.
    let now = 0;
    const noChecks = { completed: 0, total: 0, successful: 0, failed: 0, pending: 0 };
    let status: PullRequestStatus = {
      ...pr,
      pipeline: 'unknown',
      mergeable: true,
      mergeState: 'clean',
      headSha: 'a'.repeat(40),
      checks: noChecks,
    };
    const load = vi.fn(async () => status);
    const cache = createSessionPrCache({ load, now: () => now });
    const readAt = async (at: number, background = false) => {
      now = at;
      await cache.get(session, { background });
      return load.mock.calls.length;
    };
    expect(await readAt(0)).toBe(1);
    // Shortly after a push the PR is still expected to start CI soon.
    expect(await readAt(15_000)).toBe(2);
    expect(await readAt(300_000)).toBe(3);
    // After the grace window the settled open-PR cadence applies.
    expect(await readAt(315_000)).toBe(3);
    expect(await readAt(330_000)).toBe(4);
    expect(await readAt(400_000, true)).toBe(4);
    expect(await readAt(450_000, true)).toBe(5);
    // A new head commit may start CI, so the fast cadence returns for it.
    status = { ...status, headSha: 'b'.repeat(40) };
    expect(await readAt(480_000)).toBe(6);
    expect(await readAt(495_000)).toBe(7);
  });

  it('backs off absent PRs in the background but discovers them quickly when viewed', async () => {
    let now = 0;
    const load = vi
      .fn<(session: SessionRecord) => Promise<PullRequestStatus | null>>()
      .mockResolvedValue(null);
    const cache = createSessionPrCache({ load, now: () => now });
    await cache.get(session, { background: true });
    now = 30_000;
    await cache.get(session, { background: true });
    now = 60_000;
    await cache.get(session, { background: true });
    expect(load).toHaveBeenCalledTimes(2);
    load.mockResolvedValue(pr);
    expect(await cache.get(session)).toBe(pr);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('backs off failures and removes stale repair/merge signals', async () => {
    let now = 0;
    const conflict = {
      ...pr,
      pipeline: 'failure' as const,
      mergeState: 'dirty' as const,
      mergeable: false,
    };
    const load = vi
      .fn<(session: SessionRecord) => Promise<PullRequestStatus | null>>()
      .mockResolvedValueOnce(conflict)
      .mockRejectedValue(new Error('offline'));
    const cache = createSessionPrCache({ load, now: () => now });
    await cache.get(session);
    now = 30_000;
    expect(await cache.get(session)).toMatchObject({ pipeline: 'unknown', mergeable: null });
    expect(await cache.get(session)).not.toHaveProperty('mergeState');
    now = 60_000;
    await cache.get(session, { background: true });
    now = 90_000;
    await cache.get(session, { background: true });
    expect(load).toHaveBeenCalledTimes(3);
    now = 120_000;
    load.mockResolvedValue(pr);
    expect(await cache.get(session, { background: true })).toBe(pr);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('retries a failed read soon for an open session, however often it failed', async () => {
    let now = 0;
    const load = vi
      .fn<(session: SessionRecord) => Promise<PullRequestStatus | null>>()
      .mockRejectedValue(new Error('offline'));
    const cache = createSessionPrCache({ load, now: () => now });
    const sweep = { background: true, viewed: true };
    for (let reads = 0; reads < 5; reads += 1, now += 15_000) await cache.get(session, sweep);
    expect(load).toHaveBeenCalledTimes(5);
    // Nobody looks: the sweep keeps its growing pause.
    await cache.get(session, { background: true });
    expect(load).toHaveBeenCalledTimes(5);
    // A pull request that is back must not wait minutes for its Merge button.
    load.mockResolvedValue(pr);
    expect(await cache.get(session, sweep)).toBe(pr);
  });

  it('does not let tool activity shorten the growing pause of a failing forge', async () => {
    let now = 0;
    const load = vi.fn(async () => Promise.reject(new Error('offline')));
    const cache = createSessionPrCache({ load, now: () => now });
    await cache.get(session, { background: true });
    now = 30_000;
    await cache.get(session, { background: true });
    now = 89_999;
    expect(cache.invalidate(session.worktree, true)).toBe(false);
    now = 90_000;
    expect(cache.invalidate(session.worktree, true)).toBe(true);
  });

  it('keeps the growing pause for a finished pull request, open session or not', async () => {
    let now = 0;
    const load = vi.fn(async () => ({
      ...pr,
      phase: 'merged' as const,
      observationFailed: true,
    }));
    const cache = createSessionPrCache({ load, now: () => now });
    for (; now <= 60_000; now += 15_000)
      await cache.get(session, { background: true, viewed: true });
    // At 0 and 30 seconds; the next one is due a minute later.
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not restore a result from before a switch or merge', async () => {
    const read = deferred<PullRequestStatus>();
    const load = vi
      .fn<(session: SessionRecord) => Promise<PullRequestStatus | null>>()
      .mockReturnValueOnce(read.promise)
      .mockResolvedValue(null);
    const cache = createSessionPrCache({ load });
    const first = cache.get(session);
    await Promise.resolve();
    cache.invalidate(session.worktree);
    const next = cache.get(session);
    read.resolve(pr);
    expect(await first).toBeNull();
    expect(await next).toBeNull();
    expect(await cache.get(session)).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('evicts deleted worktrees and skips their queued reads', async () => {
    const read = deferred<PullRequestStatus>();
    const load = vi
      .fn<(session: SessionRecord) => Promise<PullRequestStatus | null>>()
      .mockReturnValueOnce(read.promise)
      .mockResolvedValue(pr);
    const cache = createSessionPrCache({ load });
    const first = cache.get(session);
    const deleted = cache.get({ ...session, worktree: '/wt/deleted' });
    await Promise.resolve();
    cache.prune(new Set([session.worktree]));
    read.resolve(pr);
    await first;
    expect(await deleted).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
    cache.prune(new Set());
    await cache.get(session);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

it.each(['closed', 'merged'] as const)(
  'holds %s PRs with stale running checks for five minutes',
  async (phase) => {
    let now = 0;
    const load = vi.fn(async () => ({ ...pr, phase }));
    const cache = createSessionPrCache({ load, now: () => now });
    await cache.get(session);
    now = 30_000;
    await cache.get(session);
    await cache.get(session, { background: true });
    now = 299_999;
    await cache.get(session);
    expect(load).toHaveBeenCalledTimes(1);
    now = 300_000;
    await cache.get(session, { background: true });
    expect(load).toHaveBeenCalledTimes(2);
  },
);

it('does not mistake successfully read unknown CI for an outage', async () => {
  let now = 0;
  const load = vi.fn(async () => ({
    ...pr,
    pipeline: 'unknown' as const,
    checks: { completed: 0, total: 0, successful: 0, failed: 0, pending: 0 },
  }));
  const cache = createSessionPrCache({ load, now: () => now });
  for (now = 0; now <= 60_000; now += 15_000) await cache.get(session);
  expect(load).toHaveBeenCalledTimes(5);
});

it('keeps explicit observation failures non-actionable and backed off', async () => {
  let now = 0;
  const load = vi.fn(async () => ({
    ...pr,
    pipeline: 'failure' as const,
    mergeState: 'dirty' as const,
    observationFailed: true,
  }));
  const cache = createSessionPrCache({ load, now: () => now });
  expect(await cache.get(session)).toMatchObject({ pipeline: 'unknown', observationFailed: true });
  expect(await cache.get(session)).not.toHaveProperty('mergeState');
  now = 14_999;
  await cache.get(session);
  expect(load).toHaveBeenCalledTimes(1);
});

describe('fresh reads for an opened session', () => {
  // Opening a session must show the forge's status now, not one up to thirty
  // seconds old; several devices opening it at once must still cost one read.
  it('reads fresh for an opened session, once per two seconds, sharing reads on their way', async () => {
    let now = 0;
    const load = vi.fn<() => Promise<PullRequestStatus | null>>().mockResolvedValue(pr);
    const changes = vi.fn();
    const cache = createSessionPrCache({ load, now: () => now, onChange: changes });
    await cache.get(session);
    expect(load).toHaveBeenCalledTimes(1);

    // Within the normal interval a plain read keeps the cached status.
    now = 5_000;
    await cache.get(session);
    expect(load).toHaveBeenCalledTimes(1);

    // Opened: read now, and devices opening it at the same moment share it.
    load.mockResolvedValue({ ...pr, pipeline: 'success' });
    const opened = [cache.get(session, { fresh: true }), cache.get(session, { fresh: true })];
    await expect(Promise.all(opened)).resolves.toMatchObject([
      { pipeline: 'success' },
      { pipeline: 'success' },
    ]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(changes).toHaveBeenLastCalledWith(
      session,
      expect.objectContaining({ pipeline: 'success' }),
    );

    // Reopened within two seconds: the read that just finished answers.
    now = 6_000;
    await cache.get(session, { fresh: true });
    expect(load).toHaveBeenCalledTimes(2);
    now = 7_000;
    await cache.get(session, { fresh: true });
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('keeps a failing forge on its backoff when asked fresh', async () => {
    let now = 0;
    const load = vi
      .fn<() => Promise<PullRequestStatus | null>>()
      .mockRejectedValue(new Error('rate limited'));
    const cache = createSessionPrCache({ load, now: () => now });
    await cache.get(session);
    now = 3_000;
    await cache.get(session, { fresh: true });
    expect(load).toHaveBeenCalledTimes(1);
  });

  // Without this gate every opening of a long-merged session costs a forge read.
  it('keeps a merged pull request on its slow cadence when asked fresh', async () => {
    let now = 0;
    const load = vi
      .fn<() => Promise<PullRequestStatus | null>>()
      .mockResolvedValue({ ...pr, phase: 'merged', pipeline: 'success' });
    const cache = createSessionPrCache({ load, now: () => now });
    await cache.get(session);
    now = 3_000;
    await cache.get(session, { fresh: true });
    expect(load).toHaveBeenCalledTimes(1);
  });
});

// The branch list shows an observation as it is only while it is younger than
// a bound. Activity moves the read time back to ask again soon; were the age
// taken from it, every pending refresh after agent activity would look stale
// and the session would show a lone Refresh again.
it('ages an observation from its read, not from an invalidation or a pending read', async () => {
  let now = 0;
  const later = deferred<PullRequestStatus | null>();
  const load = vi
    .fn<() => Promise<PullRequestStatus | null>>()
    .mockResolvedValueOnce(pr)
    .mockReturnValue(later.promise);
  const cache = createSessionPrCache({ load, now: () => now });
  expect(cache.age(session.worktree)).toBeUndefined();
  await cache.get(session);
  now = 10_000;
  cache.invalidate(session.worktree, true);
  void cache.get(session);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(cache.age(session.worktree)).toBe(10_000);
  // The route masks by how long the refresh is out, not by the age alone.
  now = 25_000;
  expect(cache.pendingFor(session.worktree)).toBe(15_000);
  later.resolve(pr);
  await vi.waitFor(() => expect(cache.pendingFor(session.worktree)).toBeUndefined());
});

// Agent activity replaces a read that is still out. Restarting the clock with
// each replacement would let a forge that never answers keep Merge on screen.
it('counts a refresh as out since the first read the forge has not answered', async () => {
  let now = 0;
  const hung = new Promise<PullRequestStatus | null>(() => undefined);
  const load = vi
    .fn<() => Promise<PullRequestStatus | null>>()
    .mockResolvedValueOnce(pr)
    .mockReturnValue(hung);
  const cache = createSessionPrCache({ load, now: () => now });
  await cache.get(session);
  now = 10_000;
  cache.invalidate(session.worktree, true);
  void cache.get(session);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  now = 20_000;
  cache.invalidate(session.worktree, true);
  void cache.get(session);
  now = 45_000;
  expect(cache.pendingFor(session.worktree)).toBe(35_000);
});

// A busy agent turn replaces reads faster than the forge answers them. The
// forge is healthy as long as it answers one of them, replaced or not.
it('counts a refresh as out only since the forge last answered', async () => {
  let now = 0;
  const first = deferred<PullRequestStatus | null>();
  const load = vi
    .fn<() => Promise<PullRequestStatus | null>>()
    .mockResolvedValueOnce(pr)
    .mockReturnValueOnce(first.promise)
    .mockReturnValue(new Promise<PullRequestStatus | null>(() => undefined));
  const cache = createSessionPrCache({ load, now: () => now });
  await cache.get(session);
  now = 10_000;
  cache.invalidate(session.worktree, true);
  void cache.get(session);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  now = 20_000;
  cache.invalidate(session.worktree, true);
  void cache.get(session);
  now = 28_000;
  first.resolve(pr);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(3));
  now = 45_000;
  expect(cache.pendingFor(session.worktree)).toBe(17_000);
});

// An error is no answer: a replaced read that failed must not make a hung
// refresh look fresh and keep Merge on screen.
it('does not count a failed replaced read as an answer', async () => {
  let now = 0;
  const first = deferred<PullRequestStatus | null>();
  const load = vi
    .fn<() => Promise<PullRequestStatus | null>>()
    .mockResolvedValueOnce(pr)
    .mockReturnValueOnce(first.promise.then(() => Promise.reject(new Error('forge down'))))
    .mockReturnValue(new Promise<PullRequestStatus | null>(() => undefined));
  const cache = createSessionPrCache({ load, now: () => now });
  await cache.get(session);
  now = 10_000;
  cache.invalidate(session.worktree, true);
  void cache.get(session);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  now = 20_000;
  cache.invalidate(session.worktree, true);
  void cache.get(session);
  now = 28_000;
  first.resolve(null);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(3));
  now = 45_000;
  expect(cache.pendingFor(session.worktree)).toBe(35_000);
});

// Reads run one at a time. A read queued behind others' waits on the queue;
// while the forge answers them, masking its status would bring back the lone
// Refresh even though nothing is wrong.
it('counts a queued refresh as out only since the forge last answered any read', async () => {
  let now = 0;
  const cache = createSessionPrCache({ load: async () => pr, now: () => now });
  await cache.get(session);
  const other = (id: string) => ({ ...session, sessionId: id, worktree: `/wt/${id}` });
  const first = deferred<PullRequestStatus | null>();
  const second = deferred<PullRequestStatus | null>();
  void cache.get(other('o1'), { load: () => first.promise });
  void cache.get(other('o2'), { load: () => second.promise });
  now = 1_000;
  cache.invalidate(session.worktree, true);
  void cache.get(session, { load: () => new Promise(() => undefined) });
  now = 25_000;
  first.resolve(pr);
  await vi.waitFor(() => expect(cache.pendingFor('/wt/o1')).toBeUndefined());
  now = 40_000;
  // Still queued behind o2: counted from o1's answer, not from its own ask.
  expect(cache.pendingFor(session.worktree)).toBe(15_000);
  // Leaving the queue starts its own wait on the forge, not the queue's.
  second.resolve(pr);
  await vi.waitFor(() => expect(cache.pendingFor('/wt/o2')).toBeUndefined());
  now = 45_000;
  expect(cache.pendingFor(session.worktree)).toBe(5_000);
});

// Most sessions the sweep reads have been quiet for days; reading their pull
// requests every two minutes spent quota on state that does not move.
it('reads a dormant session in the background every half hour unless CI runs', async () => {
  const reads = async (status: PullRequestStatus, dormant: boolean) => {
    let now = 0;
    const load = vi.fn(async () => status);
    const cache = createSessionPrCache({ load, now: () => now });
    for (; now < 2 * 60 * 60_000; now += 30_000)
      await cache.get(session, { background: true, dormant });
    return load.mock.calls.length;
  };
  const quiet: PullRequestStatus = {
    ...pr,
    pipeline: 'success',
    mergeable: true,
    checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
  };
  expect(await reads(quiet, false)).toBe(60);
  expect(await reads(quiet, true)).toBe(4);
  expect(await reads({ ...quiet, phase: 'merged' }, true)).toBe(4);
  // A repair or a ready notification waits for running CI.
  expect(await reads(pr, true)).toBe(240);
});

// A viewer's read is never stretched.
it('keeps a viewer read of a dormant session at the foreground cadence', async () => {
  let now = 0;
  const load = vi.fn(async () => pr);
  const cache = createSessionPrCache({ load, now: () => now });
  await cache.get(session, { background: true, dormant: true });
  now = 20_000;
  await cache.get(session, { dormant: true });
  expect(load).toHaveBeenCalledTimes(2);
});

// A failed read of a dormant session's pull request is a retry like any other,
// not its half-hourly read: the failure backoff decides when to ask again.
it('retries a failed read of a dormant session on the failure backoff', async () => {
  let now = 0;
  const load = vi
    .fn<() => Promise<PullRequestStatus | null>>()
    .mockResolvedValueOnce({ ...pr, pipeline: 'success' })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ ...pr, pipeline: 'success' });
  const cache = createSessionPrCache({ load, now: () => now });
  await cache.get(session, { background: true, dormant: true });
  now = 31 * 60_000;
  await cache.get(session, { background: true, dormant: true });
  expect(load).toHaveBeenCalledTimes(2);
  now += 30_000;
  await cache.get(session, { background: true, dormant: true });
  expect(load).toHaveBeenCalledTimes(3);
});

// Merged sessions were most of the overview's GitHub quota: each was re-read
// every five minutes for a head lookup and its merge commit's workflow runs,
// though a green merged pull request no longer changes on its own.
describe('a merged pull request whose CI has finished', () => {
  const green: PullRequestStatus = {
    ...pr,
    pipeline: 'success',
    checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
  };
  const WINDOW_MS = 2 * 60 * 60_000;
  const reads = async (status: PullRequestStatus, background: boolean) => {
    let now = 0;
    const load = vi.fn(async () => status);
    const cache = createSessionPrCache({ load, now: () => now });
    for (; now < WINDOW_MS; now += 30_000) await cache.get(session, { background });
    return load.mock.calls.length;
  };

  it('is read by the sweep every half hour', async () => {
    expect(await reads({ ...green, phase: 'merged' }, true)).toBe(
      WINDOW_MS / SETTLED_MERGED_READ_MS,
    );
  });

  // A closed pull request can be reopened on the forge with no session activity.
  it('leaves a closed one at five minutes', async () => {
    expect(await reads({ ...green, phase: 'closed' }, true)).toBe(24);
  });

  // Release and deployment workflows on a default branch fail regularly; a
  // merged session cannot act on them. Kept at five minutes, about half of
  // all merged sessions stayed the overview's largest GitHub consumer.
  it('is read by the sweep every half hour when a run on the merge commit failed', async () => {
    const failed: PullRequestStatus = {
      ...pr,
      phase: 'merged',
      pipeline: 'failure',
      checks: { completed: 3, total: 3, successful: 2, failed: 1, pending: 0 },
    };
    expect(await reads(failed, true)).toBe(WINDOW_MS / SETTLED_MERGED_READ_MS);
    expect(await reads(failed, false)).toBe(24);
    // A provider that does not count a queued run as pending.
    expect(
      await reads(
        {
          ...failed,
          checks: { completed: 2, total: 3, successful: 1, failed: 1, pending: 0 },
        },
        true,
      ),
    ).toBe(24);
    // Without any registered run a failure is not the merge commit's result.
    expect(
      await reads(
        {
          ...failed,
          checks: { completed: 0, total: 0, successful: 0, failed: 0, pending: 0 },
        },
        true,
      ),
    ).toBe(24);
  });

  it('keeps the five-minute cadence while CI is unfinished', async () => {
    // A failure is reported fail-fast, while the other runs may still change it.
    expect(
      await reads(
        {
          ...pr,
          phase: 'merged',
          pipeline: 'failure',
          checks: { completed: 1, total: 3, successful: 0, failed: 1, pending: 2 },
        },
        true,
      ),
    ).toBe(24);
    expect(await reads({ ...pr, phase: 'merged', pipeline: 'running' }, true)).toBe(24);
    expect(await reads({ ...pr, phase: 'merged', pipeline: 'pending' }, true)).toBe(24);
    // Just merged: both providers read the merge commit, which has no runs yet.
    expect(
      await reads(
        {
          ...green,
          phase: 'merged',
          pipeline: 'unknown',
          checks: { completed: 0, total: 0, successful: 0, failed: 0, pending: 0 },
        },
        true,
      ),
    ).toBe(24);
  });

  it('keeps the five-minute cadence for a viewer', async () => {
    expect(await reads({ ...green, phase: 'merged' }, false)).toBe(24);
  });

  // Further work on the branch reaches the overview through the session's
  // activity, which forgets the observation; the long cadence must not hide it.
  it('reads again at once after the session invalidates it', async () => {
    let now = 0;
    const load = vi.fn(async () => ({ ...green, phase: 'merged' as const }));
    const cache = createSessionPrCache({ load, now: () => now });
    await cache.get(session, { background: true });
    now = 60_000;
    await cache.get(session, { background: true });
    expect(load).toHaveBeenCalledTimes(1);
    cache.invalidate(session.worktree, true);
    await cache.get(session, { background: true });
    expect(load).toHaveBeenCalledTimes(2);
  });
});
