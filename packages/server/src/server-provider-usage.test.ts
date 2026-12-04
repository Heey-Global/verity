import { expect, it, vi } from 'vitest';

import { bus, conductor, ctx } from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

// The instance accounts were the administrator's: a member's meter must show
// their own accounts' quota, never the administrator's.
it("shows a member their own accounts' quota, not the instance's", async () => {
  const instanceLimits = vi.fn(async () => [
    {
      status: 'allowed' as const,
      resetsAt: 1_700_000_100,
      window: 'five_hour' as const,
      usedPercent: 90,
      providerLabel: 'Claude',
    },
  ]);
  const personalClaudeAccessToken = vi.fn(async () => undefined);
  await ctx.db
    .insertInto('users')
    .values({ id: 'lena', role: 'member', status: 'active' })
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
  const account = await ctx.store.userProviderConnections.add('lena', 'claude', {
    credential: 'lena-login',
  });
  const asLena = buildServer({
    eventStore: ctx.store,
    bus,
    conductor,
    claudeUsage: { getLimits: instanceLimits },
    personalClaudeAccessToken,
  });
  asLena.addHook('onRequest', async (request) => {
    request.localUserId = 'lena';
  });
  try {
    const res = await asLena.inject({ method: 'GET', url: '/provider-limits' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
    expect(instanceLimits).not.toHaveBeenCalled();
    // Her own account's probe, by account.
    expect(personalClaudeAccessToken).toHaveBeenCalledWith('lena', account);
  } finally {
    await asLena.close();
  }
});
