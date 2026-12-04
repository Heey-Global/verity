import { sql } from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import { branchSvc, bus, conductor, ctx } from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

// The overview's PR status cache is what first sees a session's pull request
// merged; that observation, and only one with the forge's end time, writes the
// session's process report.
describe('process report from the PR status cache', () => {
  const merged = (overrides: Record<string, unknown> = {}) => ({
    number: 119,
    title: 'Ready PR',
    url: 'https://github.test/pull/119',
    phase: 'merged' as const,
    headSha: 'abc',
    pipeline: 'success' as const,
    checks: { completed: 2, total: 2, successful: 2, failed: 0, pending: 0 },
    mergeable: false,
    completedAt: new Date(Date.now() - 60_000).toISOString(),
    ...overrides,
  });

  async function observe(status: ReturnType<typeof merged>) {
    await ctx.store.upsertProject({
      id: 'p1',
      owner: 'team',
      repo: 'app',
      containerName: 'app',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'm',
      projectId: 'p1',
    });
    await sql`update sessions set created_at = now() - interval '1 day'`.execute(ctx.db);
    branchSvc.current.mockResolvedValue('feat/119-ready');
    const branchPrStatus = vi.fn().mockResolvedValue(status);
    const app = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      branchPrStatus,
    });
    await app.inject({ method: 'GET', url: '/sessions' });
    await vi.waitFor(() => expect(branchPrStatus).toHaveBeenCalled());
    return app;
  }

  it('writes the report when the pull request is first seen merged', async () => {
    const status = merged();
    const app = await observe(status);
    try {
      await vi.waitFor(async () =>
        expect(await ctx.store.processReports.list('p1', new Date(0))).toEqual([
          expect.objectContaining({
            sessionId: 's1',
            outcome: 'merged',
            prNumber: 119,
            endedAt: status.completedAt,
          }),
        ]),
      );
    } finally {
      await app.close();
    }
  });

  it('writes nothing without the forge’s end time', async () => {
    const app = await observe(merged({ completedAt: undefined }));
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await ctx.store.processReports.list('p1', new Date(0))).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
