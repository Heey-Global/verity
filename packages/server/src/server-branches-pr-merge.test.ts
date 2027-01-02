import { createSealableSecretCipher } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import { createAuthTokenRegistry } from './auth.js';
import { ForgeMergePermissionError } from './forge-provider.js';
import type { PullRequestStatus } from './github.js';
import {
  branchSvc,
  bus,
  conductor,
  createExistingSession,
  ctx,
  dispatchTurn,
  dispatchTurnWhenIdle,
  emitMerged,
  isBusy,
  runExclusive,
} from './server-fixture.test-helper.js';
import { buildServer, type ServerDeps } from './server.js';

describe('POST /sessions/:id/pull-request/merge', () => {
  const prStatus = (overrides: Record<string, unknown> = {}) => ({
    number: 119,
    title: 'Ready PR',
    url: 'https://github.test/pull/119',
    phase: 'open' as const,
    headSha: 'abc',
    pipeline: 'success' as const,
    checks: { completed: 2, total: 2, successful: 2, failed: 0, pending: 0 },
    mergeable: true,
    ...overrides,
  });

  it('merges the requested PR through the configured GitHub provider', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    const mergePr = vi
      .fn<(number: number, wt: string) => Promise<boolean>>()
      .mockResolvedValue(true);
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      mergePr,
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ merged: true });
    expect(mergePr).toHaveBeenCalledWith(119, '/wt/s1');
    expect(emitMerged).toHaveBeenCalledWith('s1', 119);
    expect(dispatchTurn).not.toHaveBeenCalled();
    expect(await ctx.store.consumePendingNotes('s1')).toEqual(['Pull request #119 was merged.']);
    await withMerge.close();
  });

  it('refuses a confirmed commit the branch has moved past, and merges only that commit', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.current.mockResolvedValue('feat/119-ready');
    const mergePr = vi
      .fn<(number: number, wt: string, sha?: string) => Promise<boolean>>()
      .mockResolvedValue(true);
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi.fn().mockResolvedValue(prStatus({ headSha: 'abc1234' })),
      mergePr,
    });

    // A fix session pushed after the list was shown: nothing unseen merges.
    const moved = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119, expectedHeadSha: 'def5678' },
    });
    expect(moved.statusCode).toBe(409);
    expect(moved.json()).toMatchObject({ code: 'merge_head_changed' });
    expect(mergePr).not.toHaveBeenCalled();

    const same = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119, expectedHeadSha: 'abc1234' },
    });
    expect(same.statusCode).toBe(200);
    // The code host enforces it too, against a push between the check and the merge.
    expect(mergePr).toHaveBeenCalledWith(119, '/wt/s1', 'abc1234');
    await withMerge.close();
  });

  it('under the review lock, merges only a head the Server review cleared, pinned to it', async () => {
    await ctx.store.createProject({
      id: 'p',
      owner: 'team',
      repo: 'site',
      containerName: 'p',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'm',
      projectId: 'p',
    });
    const head = 'a'.repeat(40);
    const mergePr = vi
      .fn<(number: number, wt: string, sha?: string) => Promise<boolean>>()
      .mockResolvedValue(true);
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi.fn().mockResolvedValue(prStatus({ headSha: head })),
      mergePr,
      codeReview: {
        reviewLock: { applies: () => true, exempt: () => undefined, exempted: () => false },
      } as unknown as ServerDeps['codeReview'],
    });
    const merge = () =>
      withMerge.inject({
        method: 'POST',
        url: '/sessions/s1/pull-request/merge',
        payload: { number: 119 },
      });

    // A head that reached the pull request past Verity has no receipt.
    const held = await merge();
    expect(held.statusCode).toBe(409);
    expect(held.json()).toMatchObject({ code: 'merge_review_missing' });
    expect(mergePr).not.toHaveBeenCalled();

    const review = await ctx.store.codeReviews.start({
      projectId: 'p',
      repositoryId: 'default:p',
      sessionId: 's1',
      branch: 'feat/119-ready',
      baseSha: 'b'.repeat(40),
      headSha: head,
      backend: 'claude',
      diffBytes: 1,
    });
    await ctx.store.codeReviews.finish(review.id, { state: 'passed' });
    expect((await merge()).statusCode).toBe(200);
    // Pinned: a push between the check and the merge cannot slip in unreviewed.
    expect(mergePr).toHaveBeenCalledWith(119, '/wt/s1', head);
    await withMerge.close();
  });

  it('under the review lock, shows a pull request only dependency automation moved as cleared', async () => {
    await ctx.store.createProject({
      id: 'p',
      owner: 'team',
      repo: 'site',
      containerName: 'p',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'm',
      projectId: 'p',
    });
    branchSvc.current.mockResolvedValue('renovate/charts');
    const head = 'a'.repeat(40);
    let answer!: (cleared: boolean) => void;
    const automationOnlyHead = vi.fn(
      () => new Promise<boolean>((resolve) => void (answer = resolve)),
    );
    const server = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi
        .fn()
        .mockResolvedValue(prStatus({ headSha: head, headRef: 'renovate/charts' })),
      projectPullRequests: {
        automationOnlyHead,
        status: vi.fn().mockResolvedValue(null),
      } as unknown as NonNullable<ServerDeps['projectPullRequests']>,
      codeReview: {
        reviewLock: { applies: () => true, exempt: () => undefined, exempted: () => false },
      } as unknown as ServerDeps['codeReview'],
    });
    const shows = (reviewHead: string) =>
      vi.waitFor(async () => {
        const overview = await server.inject({ method: 'GET', url: '/sessions' });
        expect(overview.json()[0].pr).toMatchObject({ phase: 'open', reviewHead });
      });
    // A slow code host does not hold the overview up; its answer replaces the status.
    await shows('missing');
    answer(true);
    await shows('cleared');
    expect(automationOnlyHead).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p' }),
      'renovate/charts',
      head,
    );
    await server.close();
  });

  it('under the review lock, asks for a refresh when the pull request head is unknown', async () => {
    await ctx.store.createProject({
      id: 'p',
      owner: 'team',
      repo: 'site',
      containerName: 'p',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'm',
      projectId: 'p',
    });
    const mergePr = vi.fn().mockResolvedValue(true);
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi.fn().mockResolvedValue(prStatus({ headSha: undefined })),
      mergePr,
      codeReview: {
        reviewLock: { applies: () => true, exempt: () => undefined, exempted: () => false },
      } as unknown as ServerDeps['codeReview'],
    });
    const unknown = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });
    // No review could clear a head nobody knows: not `merge_review_missing`.
    expect(unknown.statusCode).toBe(409);
    expect(unknown.json()).toEqual({ error: 'pull request revision is unavailable' });
    expect(mergePr).not.toHaveBeenCalled();
    await withMerge.close();
  });

  it('updates the overview PR projection as part of a successful merge', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.current.mockResolvedValue('feat/119-ready');
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi.fn().mockResolvedValue(prStatus()),
      mergePr: vi.fn<(number: number, wt: string) => Promise<boolean>>().mockResolvedValue(true),
    });

    const merge = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });
    const overview = await withMerge.inject({ method: 'GET', url: '/sessions' });

    expect(merge.statusCode).toBe(200);
    expect(overview.json()[0].pr).toEqual({
      phase: 'merged',
      pipeline: 'success',
      mergeable: false,
    });
    await withMerge.close();
  });

  it('does not dispatch repair work from a PR refresh superseded by a merge', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.current.mockResolvedValue('feat/119-ready');
    let resolveStale!: (status: PullRequestStatus) => void;
    const staleStatus = new Promise<PullRequestStatus>((resolve) => {
      resolveStale = resolve;
    });
    const branchPrStatus = vi
      .fn()
      .mockImplementationOnce(() => staleStatus)
      .mockResolvedValue(prStatus());
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus,
      mergePr: vi.fn<(number: number, wt: string) => Promise<boolean>>().mockResolvedValue(true),
    });

    await withMerge.inject({ method: 'GET', url: '/sessions' });
    await vi.waitFor(() => expect(branchPrStatus).toHaveBeenCalledTimes(1));
    const merge = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });
    expect(merge.statusCode).toBe(200);

    resolveStale(
      prStatus({
        pipeline: 'failure',
        checks: { completed: 2, total: 2, successful: 1, failed: 1, pending: 0 },
        mergeable: false,
      }),
    );
    await staleStatus;
    await Promise.resolve();

    expect(dispatchTurnWhenIdle).not.toHaveBeenCalled();
    const overview = await withMerge.inject({ method: 'GET', url: '/sessions' });
    expect(overview.json()[0].pr).toEqual({
      phase: 'merged',
      pipeline: 'success',
      mergeable: false,
    });
    await withMerge.close();
  });

  it('returns 409 without an agent turn when merge rejection has no confirmed repairable cause', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      mergePr: vi.fn<(number: number, wt: string) => Promise<boolean>>().mockResolvedValue(false),
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: expect.stringContaining('#119') });
    // A rejected merge posts no marker (nothing landed).
    expect(emitMerged).not.toHaveBeenCalled();
    expect(dispatchTurn).not.toHaveBeenCalled();
    await withMerge.close();
  });

  it.each([true, false])(
    'never dispatches an agent for permission or unknown thrown errors: %s',
    async (permission) => {
      await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
      const withMerge = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        mergePr: vi
          .fn()
          .mockRejectedValue(
            permission ? new ForgeMergePermissionError() : new Error('network failed'),
          ),
      });
      try {
        const response = await withMerge.inject({
          method: 'POST',
          url: '/sessions/s1/pull-request/merge',
          payload: { number: 119 },
        });
        expect(response.statusCode).toBe(permission ? 403 : 409);
        if (permission) expect(response.json().error).toContain('maintainer');
        expect(dispatchTurn).not.toHaveBeenCalled();
      } finally {
        await withMerge.close();
      }
    },
  );

  it.each([
    { mergeState: 'dirty', pipeline: 'unknown', viewerCanMerge: undefined, repair: true },
    { mergeState: 'clean', pipeline: 'failure', viewerCanMerge: undefined, repair: true },
    { mergeState: 'unstable', pipeline: 'failure', viewerCanMerge: undefined, repair: false },
    { mergeState: 'clean', pipeline: 'unknown', viewerCanMerge: undefined, repair: false },
    { mergeState: 'dirty', pipeline: 'failure', viewerCanMerge: false, repair: false },
  ] as const)(
    'only dispatches a repair for confirmed fixable rejection: %j',
    async ({ repair, viewerCanMerge, ...status }) => {
      await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
      branchSvc.current.mockResolvedValue('feature');
      let calls = 0;
      const withMerge = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        branches: branchSvc as unknown as NonNullable<
          Parameters<typeof buildServer>[0]['branches']
        >,
        branchPrStatus: vi
          .fn()
          .mockImplementation(() =>
            Promise.resolve(
              prStatus(
                ++calls === 1
                  ? { pipeline: 'success', mergeable: true }
                  : { ...status, ...(viewerCanMerge === undefined ? {} : { viewerCanMerge }) },
              ),
            ),
          ),
        mergePr: vi.fn().mockResolvedValue(false),
      });
      try {
        const response = await withMerge.inject({
          method: 'POST',
          url: '/sessions/s1/pull-request/merge',
          payload: { number: 119 },
        });
        expect(response.statusCode).toBe(409);
        expect(dispatchTurn).toHaveBeenCalledTimes(repair ? 1 : 0);
        if (repair)
          expect(dispatchTurn.mock.calls[0]?.[1]).toContain('Do not change repository permissions');
      } finally {
        await withMerge.close();
      }
    },
  );

  it('runs the merge repair turn for the authenticated caller', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.current.mockResolvedValue('feature');
    const registry = await createAuthTokenRegistry(ctx.store, { enabled: true });
    const { token } = await registry.mint('phone');
    const caller = registry.resolveUserId(token);
    let calls = 0;
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      secretCipher: createSealableSecretCipher(),
      authRegistry: registry,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi
        .fn()
        .mockImplementation(() =>
          Promise.resolve(
            prStatus(
              ++calls === 1
                ? { pipeline: 'success', mergeable: true }
                : { mergeState: 'dirty', pipeline: 'unknown' },
            ),
          ),
        ),
      mergePr: vi.fn().mockResolvedValue(false),
    });
    try {
      const response = await withMerge.inject({
        method: 'POST',
        url: '/sessions/s1/pull-request/merge',
        headers: { authorization: `Bearer ${token}` },
        payload: { number: 119 },
      });
      expect(response.statusCode).toBe(409);
      // Without an initiator, the gateway would refuse every tool the repair turn needs.
      expect(dispatchTurn).toHaveBeenCalledWith(
        's1',
        expect.any(String),
        undefined,
        expect.objectContaining({ initiatedBy: { userId: caller } }),
      );
    } finally {
      await withMerge.close();
    }
  });

  it('does not call the merge provider when its credential explicitly lacks permission', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.current.mockResolvedValue('feature');
    const mergePr = vi.fn().mockResolvedValue(true);
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi
        .fn()
        .mockResolvedValue(
          prStatus({ pipeline: 'unknown', mergeable: true, viewerCanMerge: false }),
        ),
      mergePr,
    });
    try {
      const response = await withMerge.inject({
        method: 'POST',
        url: '/sessions/s1/pull-request/merge',
        payload: { number: 119 },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe('merge_permission_denied');
      expect(mergePr).not.toHaveBeenCalled();
      expect(dispatchTurn).not.toHaveBeenCalled();
    } finally {
      await withMerge.close();
    }
  });

  it.each([
    { pipeline: 'unknown', mergeable: true, expected: 200 },
    { pipeline: 'success', mergeable: true, expected: 200 },
    { pipeline: 'failure', mergeable: true, mergeState: 'unstable', expected: 200 },
    { pipeline: 'failure', mergeable: true, expected: 409 },
    { pipeline: 'pending', mergeable: true, expected: 409 },
    { pipeline: 'running', mergeable: true, expected: 409 },
    { pipeline: 'pending', mergeable: true, mergeState: 'unstable', expected: 409 },
    { pipeline: 'unknown', mergeable: false, expected: 409 },
    { pipeline: 'unknown', mergeable: null, expected: 409 },
    { pipeline: 'failure', mergeable: false, mergeState: 'unstable', expected: 409 },
    { pipeline: 'unknown', mergeable: true, mergeState: 'dirty', expected: 409 },
    { pipeline: 'unknown', mergeable: true, phase: 'closed', expected: 409 },
  ] as const)('rechecks merge eligibility at action time: %j', async ({ expected, ...status }) => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.current.mockResolvedValue('feat/119-ready');
    const mergePr = vi
      .fn<(number: number, wt: string) => Promise<boolean>>()
      .mockResolvedValue(true);
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi.fn().mockResolvedValue(
        prStatus({
          ...status,
          checks: { completed: 0, total: 0, successful: 0, failed: 0, pending: 0 },
        }),
      ),
      mergePr,
    });
    try {
      const response = await withMerge.inject({
        method: 'POST',
        url: '/sessions/s1/pull-request/merge',
        payload: { number: 119 },
      });
      expect(response.statusCode).toBe(expected);
      if (expected === 200) {
        expect(response.json()).toMatchObject({ merged: true });
        expect(mergePr).toHaveBeenCalledWith(119, '/wt/s1');
      } else {
        expect(mergePr).not.toHaveBeenCalled();
      }
    } finally {
      await withMerge.close();
    }
  });

  it.each([
    { status: null, expected: 503, code: 'merge_status_unavailable' },
    {
      status: prStatus({ pipeline: 'success', mergeable: null }),
      expected: 409,
      code: 'merge_status_pending',
    },
    {
      status: prStatus({ pipeline: 'running', mergeable: true }),
      expected: 409,
      code: 'merge_status_pending',
    },
  ])(
    'distinguishes transient preflight from rejection: $code',
    async ({ status, expected, code }) => {
      await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
      branchSvc.current.mockResolvedValue('feature');
      const mergePr = vi.fn().mockResolvedValue(true);
      const lookup = vi.fn().mockResolvedValue(prStatus({ pipeline: 'success', mergeable: true }));
      const server = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        branches: branchSvc as unknown as NonNullable<ServerDeps['branches']>,
        branchPrStatus: lookup,
        mergePr,
      });
      try {
        await server.inject({ method: 'GET', url: '/sessions/s1/branches' });
        lookup.mockResolvedValue(status);
        const response = await server.inject({
          method: 'POST',
          url: '/sessions/s1/pull-request/merge',
          payload: { number: 119 },
        });
        expect(response.statusCode).toBe(expected);
        expect(response.json()).toMatchObject({ code });
        expect(mergePr).not.toHaveBeenCalled();
      } finally {
        await server.close();
      }
    },
  );

  it('rejects a stale or forged notification before calling GitHub merge', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.current.mockResolvedValue('feat/119-ready');
    const mergePr = vi.fn<(number: number, wt: string) => Promise<boolean>>();
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi.fn().mockResolvedValue(prStatus({ mergeable: false })),
      mergePr,
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 120 },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'pull request #120 is no longer ready to merge' });
    expect(mergePr).not.toHaveBeenCalled();
    expect(dispatchTurn).not.toHaveBeenCalled();
    await withMerge.close();
  });

  it('treats a repeated action for an already merged PR as idempotent', async () => {
    await ctx.store.upsertProject({
      id: 'p1',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'm',
      projectId: 'p1',
    });
    branchSvc.current.mockResolvedValue('feat/119-ready');
    const mergePr = vi.fn<(number: number, wt: string) => Promise<boolean>>();
    const syncProjectCheckout = vi.fn(async () => undefined);
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi.fn().mockResolvedValue(prStatus({ phase: 'merged' })),
      mergePr,
      provisioner: {
        provision: async () => (await ctx.store.getProject('p1'))!,
        syncProjectCheckout,
      },
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ merged: true });
    expect(mergePr).not.toHaveBeenCalled();
    expect(syncProjectCheckout).toHaveBeenCalledWith('p1');
    expect(dispatchTurn).not.toHaveBeenCalled();
    await withMerge.close();
  });

  it('warns when repairing the checkout for an already merged PR fails', async () => {
    await ctx.store.upsertProject({
      id: 'p1',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'm',
      projectId: 'p1',
    });
    branchSvc.current.mockResolvedValue('feat/119-ready');
    const mergePr = vi.fn<(number: number, wt: string) => Promise<boolean>>();
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi.fn().mockResolvedValue(prStatus({ phase: 'merged' })),
      mergePr,
      provisioner: {
        provision: async () => (await ctx.store.getProject('p1'))!,
        syncProjectCheckout: vi.fn(async () => {
          throw new Error('git fetch failed');
        }),
      },
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ merged: true });
    expect(mergePr).not.toHaveBeenCalled();
    expect(dispatchTurn).not.toHaveBeenCalled();
    expect(await ctx.store.consumePendingNotes('s1')).toEqual([
      expect.stringContaining('could not be refreshed'),
    ]);
    await withMerge.close();
  });

  it.each([
    [false, false, false],
    [true, false, false],
    [false, true, false],
    [false, false, true],
  ])(
    'seeds PR visibility after managed cleanup before admitting later work (deferred: %s, forge unavailable after merge: %s)',
    async (deferred, failRead, failFingerprint) => {
      const worktree = await createExistingSession('s1');
      isBusy.mockReturnValue(deferred);
      branchSvc.current.mockResolvedValue('feat/child');
      let status: PullRequestStatus = prStatus({ baseRef: 'main' });
      let forgeUnavailable = false;
      let fingerprint: string | undefined = 'before-cleanup';
      await ctx.store.observeSessionPrVisibility('s1', worktree, status.url, fingerprint);
      const server = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        branches: {
          ...branchSvc,
          worktreeFingerprint: async () => fingerprint,
          resetToMergedBase: async () => {
            fingerprint = failFingerprint ? undefined : 'settled-cleanup';
            return { base: 'main' };
          },
        } as unknown as NonNullable<ServerDeps['branches']>,
        branchPrStatus: async () => {
          if (forgeUnavailable) throw new Error('forge temporarily unavailable');
          return status;
        },
        mergePr: async () => {
          status = { ...status, phase: 'merged' };
          forgeUnavailable = failRead;
          return true;
        },
      });
      try {
        const response = await server.inject({
          method: 'POST',
          url: '/sessions/s1/pull-request/merge',
          payload: { number: 119 },
        });
        expect(response.statusCode).toBe(200);
        if (deferred) {
          fingerprint = 'intermediate-work';
          // A viewed terminal PR must not adopt or compare an intermediate baseline.
          expect((await server.inject('/sessions/s1/branches')).json().pullRequest?.phase).toBe(
            'merged',
          );
          expect(await ctx.store.getSessionPrVisibility('s1', worktree, status.url)).toEqual({
            fingerprint: 'before-cleanup',
            hidden: false,
          });
          const cleanup = runExclusive.mock.calls.at(-1)?.[1];
          expect(cleanup).toBeTypeOf('function');
          await cleanup!();
        }
        if (failFingerprint) {
          expect(
            await ctx.store.getSessionPrVisibility('s1', worktree, status.url),
          ).toBeUndefined();
          fingerprint = 'settled-cleanup';
          expect((await server.inject('/sessions/s1/branches')).json().pullRequest?.phase).toBe(
            'merged',
          );
        }
        expect(await ctx.store.getSessionPrVisibility('s1', worktree, status.url)).toEqual({
          fingerprint: failRead ? 'before-cleanup' : 'settled-cleanup',
          hidden: false,
        });
        forgeUnavailable = false;
        expect((await server.inject('/sessions/s1/branches')).json().pullRequest?.phase).toBe(
          'merged',
        );
      } finally {
        await server.close();
      }
    },
  );

  it('preserves the worktree without a confirmed merge destination', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.resetToMergedBase.mockResolvedValue({ base: 'main', deletedBranch: 'agent/s1' });
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      mergePr: vi.fn<(number: number, wt: string) => Promise<boolean>>().mockResolvedValue(true),
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });

    expect(res.statusCode).toBe(200);
    expect(branchSvc.resetToMergedBase).not.toHaveBeenCalled();
    expect(emitMerged).toHaveBeenCalledWith('s1', 119);
    expect(dispatchTurn).not.toHaveBeenCalled();
    await withMerge.close();
  });

  /** A stacked PR merges into another session's branch, so the project's base branch
   *  is NOT where the merged work lives — resetting there would strand the worktree
   *  on a commit without it. */
  it('resets the worktree to the branch the merged PR targeted', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.current.mockResolvedValue('feat/child');
    branchSvc.resetToMergedBase.mockResolvedValue({
      base: 'feat/parent',
      deletedBranch: 'feat/child',
    });
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      mergePr: vi.fn<(number: number, wt: string) => Promise<boolean>>().mockResolvedValue(true),
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      // Re-resolved at action time; the base comes from that same row, never from
      // the request payload.
      branchPrStatus: vi
        .fn()
        .mockResolvedValueOnce(prStatus({ baseRef: 'feat/parent' }))
        .mockResolvedValue(prStatus({ phase: 'merged', baseRef: 'feat/parent' })),
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });

    expect(res.statusCode).toBe(200);
    expect(branchSvc.resetToMergedBase).toHaveBeenCalledWith(
      '/wt/s1',
      expect.objectContaining({ base: 'feat/parent' }),
    );
    expect(await ctx.store.consumePendingNotes('s1')).toEqual([
      expect.stringContaining('reset to feat/parent'),
    ]);
    expect(dispatchTurn).not.toHaveBeenCalled();
    await withMerge.close();
  });

  /** The pre-merge check and the merge are two calls; a PR retargeted in between
   *  merges somewhere else than the row that authorized it described. */
  it('resets to the base the PR carried once it was merged, not the one checked before', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.current.mockResolvedValue('feat/child');
    branchSvc.resetToMergedBase.mockResolvedValue({ base: 'feat/retargeted' });
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      mergePr: vi.fn<(number: number, wt: string) => Promise<boolean>>().mockResolvedValue(true),
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi
        .fn()
        .mockResolvedValueOnce(prStatus({ baseRef: 'feat/parent' }))
        .mockResolvedValue(prStatus({ phase: 'merged', baseRef: 'feat/retargeted' })),
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });

    expect(res.statusCode).toBe(200);
    expect(branchSvc.resetToMergedBase).toHaveBeenCalledWith(
      '/wt/s1',
      expect.objectContaining({ base: 'feat/retargeted' }),
    );
    await withMerge.close();
  });

  it('keeps an unrelated branch at the same SHA as a historical PR', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.current.mockResolvedValue('feat/new');
    branchSvc.sessionBranches.mockResolvedValue(['feat/new', 'feat/old']);
    let merged = false;
    const server = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<ServerDeps['branches']>,
      branchPrStatusForBranches: async (branches) =>
        branches.includes('feat/old')
          ? prStatus({ phase: merged ? 'merged' : 'open', baseRef: 'main' })
          : null,
      mergePr: async () => {
        merged = true;
        return true;
      },
    });
    try {
      const response = await server.inject({
        method: 'POST',
        url: '/sessions/s1/pull-request/merge',
        payload: { number: 119 },
      });
      expect(response.json()).toEqual({ merged: true });
      expect(branchSvc.resetToMergedBase).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  /** GitHub deletes the head branch this looks a PR up by, so the merged row is not
   *  always resolvable afterwards. A pre-merge base could have changed. */
  it('does not assume the pre-merge base when the PR no longer resolves', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.resetToMergedBase.mockResolvedValue({ base: 'feat/parent' });
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      mergePr: vi.fn<(number: number, wt: string) => Promise<boolean>>().mockResolvedValue(true),
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus: vi
        .fn()
        .mockResolvedValueOnce(prStatus({ baseRef: 'feat/parent' }))
        .mockResolvedValue(null),
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });

    expect(res.statusCode).toBe(200);
    expect(branchSvc.resetToMergedBase).not.toHaveBeenCalled();
    expect(dispatchTurn).not.toHaveBeenCalled();
    await withMerge.close();
  });

  it('synchronizes the managed project checkout after GitHub confirms the merge', async () => {
    await ctx.store.upsertProject({
      id: 'p1',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'm',
      projectId: 'p1',
    });
    const syncProjectCheckout = vi.fn(async () => undefined);
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      mergePr: vi.fn<(number: number, wt: string) => Promise<boolean>>().mockResolvedValue(true),
      provisioner: {
        provision: async () => (await ctx.store.getProject('p1'))!,
        syncProjectCheckout,
      },
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });

    expect(res.statusCode).toBe(200);
    expect(syncProjectCheckout).toHaveBeenCalledOnce();
    expect(syncProjectCheckout).toHaveBeenCalledWith('p1');
    expect(await ctx.store.consumePendingNotes('s1')).toEqual([
      expect.not.stringContaining('could not be refreshed'),
    ]);
    expect(dispatchTurn).not.toHaveBeenCalled();
    await withMerge.close();
  });

  it('keeps the confirmed merge successful when synchronizing the project checkout fails', async () => {
    await ctx.store.upsertProject({
      id: 'p1',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'm',
      projectId: 'p1',
    });
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      mergePr: vi.fn<(number: number, wt: string) => Promise<boolean>>().mockResolvedValue(true),
      provisioner: {
        provision: async () => (await ctx.store.getProject('p1'))!,
        syncProjectCheckout: vi.fn(async () => {
          throw new Error('git fetch failed');
        }),
      },
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ merged: true });
    expect(await ctx.store.consumePendingNotes('s1')).toEqual([
      expect.stringContaining('could not be refreshed'),
    ]);
    expect(dispatchTurn).not.toHaveBeenCalled();
    await withMerge.close();
  });

  it('defers the worktree reset while the session is mid-turn (runs it when idle)', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    isBusy.mockReturnValue(true);
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      mergePr: vi.fn<(number: number, wt: string) => Promise<boolean>>().mockResolvedValue(true),
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });

    expect(res.statusCode).toBe(200);
    // The housekeeping is handed to the conductor to run once idle — NOT under the
    // running turn. The agent notification is inside that deferred action so it can
    // only run after the reset attempt, never on the old merged branch.
    expect(runExclusive).toHaveBeenCalledWith('s1', expect.any(Function));
    expect(branchSvc.resetToMergedBase).not.toHaveBeenCalled();
    expect(await ctx.store.consumePendingNotes('s1')).toEqual([]);
    expect(emitMerged).not.toHaveBeenCalled();
    expect(dispatchTurn).not.toHaveBeenCalled();
    await withMerge.close();
  });

  it('still returns 200 when the post-merge reset fails (the GitHub merge stands)', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    branchSvc.current.mockResolvedValue('feat/child');
    branchSvc.resetToMergedBase.mockRejectedValue(new Error('git boom'));
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branchPrStatus: vi
        .fn()
        .mockResolvedValueOnce(prStatus())
        .mockResolvedValue(prStatus({ phase: 'merged', baseRef: 'main' })),
      mergePr: vi.fn<(number: number, wt: string) => Promise<boolean>>().mockResolvedValue(true),
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ merged: true });
    expect(await ctx.store.consumePendingNotes('s1')).toEqual([
      expect.stringContaining('did not fully complete'),
    ]);
    expect(emitMerged).toHaveBeenCalledWith('s1', 119);
    expect(dispatchTurn).not.toHaveBeenCalled();
    await withMerge.close();
  });

  it('records a concise merge marker when branch switching is unconfigured', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    const withMerge = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      mergePr: vi.fn<(number: number, wt: string) => Promise<boolean>>().mockResolvedValue(true),
      // no `branches` dep
    });

    const res = await withMerge.inject({
      method: 'POST',
      url: '/sessions/s1/pull-request/merge',
      payload: { number: 119 },
    });

    expect(res.statusCode).toBe(200);
    expect(await ctx.store.consumePendingNotes('s1')).toEqual(['Pull request #119 was merged.']);
    expect(emitMerged).toHaveBeenCalledWith('s1', 119);
    expect(dispatchTurn).not.toHaveBeenCalled();
    await withMerge.close();
  });
});

it('waits for confirmed termination across restart before repairing the next session revision', async () => {
  await createExistingSession('s1');
  await ctx.store.upsertProject({
    id: 'origin-project',
    owner: 'team',
    repo: 'app',
    containerName: 'app',
    state: 'active',
  });
  await ctx.store.setSessionProject('s1', 'origin-project');
  await ctx.store.repairs.registerSessionOrigin('origin-project', 'pr:119', 's1');
  const old = await ctx.store.repairs.observe('origin-project', 'pr:119', 'old-sha', '{}');
  const claim = await ctx.store.repairs.claimSessionRepair(old.id, 's1', 'ci:old-sha');
  await ctx.store.admitBackgroundDispatch(claim!.dispatch_id!, 's1', {
    t: 'prompt',
    text: 'old repair',
  });
  await ctx.store.clearRunningTurn('s1');
  let now = 0;
  let headSha = 'new-sha';
  let pipeline: 'success' | 'failure' = 'failure';
  let mergeState: 'clean' | 'dirty' = 'clean';
  const status = vi.fn(async () => ({
    number: 119,
    title: 'Session PR',
    url: 'https://example.test/pr/119',
    phase: 'open' as const,
    headSha,
    pipeline,
    mergeable: mergeState === 'clean',
    mergeState,
    checks: {
      completed: 1,
      total: 1,
      failed: pipeline === 'failure' ? 1 : 0,
      successful: pipeline === 'success' ? 1 : 0,
      pending: 0,
    },
  }));
  dispatchTurnWhenIdle.mockImplementation(async (id, text, _opts, options) => {
    const opts = options as {
      durableDispatchId: string;
      validateSession: (
        s: NonNullable<Awaited<ReturnType<typeof ctx.store.getSession>>>,
      ) => Promise<boolean>;
    };
    const session = (await ctx.store.getSession(id))!;
    if (!(await opts.validateSession(session))) return { accepted: false };
    return {
      accepted: !!(await ctx.store.admitBackgroundDispatch(opts.durableDispatchId, id, {
        t: 'prompt',
        text,
      })),
    };
  });
  const makeApp = () =>
    buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<ServerDeps['branches']>,
      branchPrStatus: status,
      pullRequestRepairPollMs: 20,
      pullRequestCacheNow: () => now,
    });
  let server = makeApp();
  try {
    await server.ready();
    await vi.waitFor(() => expect(status).toHaveBeenCalled());
    expect(dispatchTurnWhenIdle).not.toHaveBeenCalled();
    await ctx.store.appendEvent('s1', { t: 'status', state: 'completed' });
    now += 120000;
    await vi.waitFor(() => expect(dispatchTurnWhenIdle).toHaveBeenCalledTimes(1));
    await server.close();
    server = makeApp();
    await server.ready();
    await server.inject({ method: 'GET', url: '/sessions/s1/branches' });
    expect(dispatchTurnWhenIdle).toHaveBeenCalledTimes(1);
    expect(
      (await ctx.store.repairs.incidents('origin-project')).find((i) => i.revision === 'new-sha')
        ?.owner_session_id,
    ).toBe('s1');
    await ctx.store.appendEvent('s1', { t: 'status', state: 'completed' });
    await ctx.store.clearRunningTurn('s1');
    pipeline = 'success';
    mergeState = 'dirty';
    now += 120000;
    await server.inject({ method: 'GET', url: '/sessions/s1/branches' });
    expect(await ctx.store.repairs.budgetUsed('origin-project', 'pr:119')).toBe(2);
    expect(
      (await ctx.store.repairs.incidents('origin-project')).find((i) => i.revision === headSha)
        ?.state,
    ).not.toBe('resolved');
    mergeState = 'clean';
    headSha = 'verified-sha';
    now += 120000;
    await vi.waitFor(async () =>
      expect(await ctx.store.repairs.budgetUsed('origin-project', 'pr:119')).toBe(0),
    );
    headSha = 'third-sha';
    pipeline = 'failure';
    now += 120000;
    await vi.waitFor(() => expect(dispatchTurnWhenIdle).toHaveBeenCalledTimes(2));
  } finally {
    await server.close();
  }
});

it.each(['workflow:ci.yml', 'pr:119'])(
  'reconciles terminated QA ownership for %s with QA disabled',
  async (resource) => {
    await ctx.store.upsertProject({
      id: 'qa-project',
      owner: 'team',
      repo: 'app',
      containerName: 'app',
      state: 'active',
    });
    await createExistingSession('s1');
    await ctx.store.setSessionProject('s1', 'qa-project');
    await ctx.store.repairs.configure('qa-project', 'admin', 'automatic');
    const incident = await ctx.store.repairs.observe('qa-project', resource, 'sha', '{}');
    const claim = await ctx.store.repairs.claim(incident.id, 's1', 1);
    if (resource.startsWith('pr:'))
      await ctx.store.repairs.registerSessionOrigin('qa-project', resource, 's1');
    await ctx.store.admitBackgroundDispatch(claim!.dispatch_id!, 's1', {
      t: 'prompt',
      text: 'QA workflow repair',
    });
    await ctx.store.appendEvent('s1', { t: 'status', state: 'completed' });
    await ctx.store.clearRunningTurn('s1');
    const status = vi.fn(async () => null);
    const server = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<ServerDeps['branches']>,
      branchPrStatus: status,
      pullRequestRepairPollMs: 20,
    });
    try {
      await server.ready();
      await vi.waitFor(() => expect(status).toHaveBeenCalled());
      expect((await ctx.store.repairs.incidents('qa-project'))[0]).toMatchObject({
        state: resource.startsWith('pr:') ? 'verifying' : 'working',
        owner_session_id: resource.startsWith('pr:') ? null : 's1',
        dispatch_id: claim!.dispatch_id,
      });
    } finally {
      await server.close();
    }
  },
);
