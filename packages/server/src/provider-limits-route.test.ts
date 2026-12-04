import type { RateLimitState } from '@verity/events';
import Fastify from 'fastify';
import { expect, it } from 'vitest';

import { registerProviderLimitsRoute } from './provider-limits-route.js';

const limit = (providerLabel: string, usedPercent: number): RateLimitState => ({
  status: 'allowed',
  resetsAt: 1,
  window: 'five_hour',
  usedPercent,
  providerLabel,
});
const probe = (limits: RateLimitState[]) => ({ getLimits: async () => limits });

// Two accounts of one provider report the same window; without their account
// the app could not tell which ring is which, nor offer the one with room.
it("labels each account's windows and keeps the instance probes for the rest", async () => {
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  registerProviderLimitsRoute(app, {
    claudeUsage: probe([limit('Claude', 10)]),
    codexUsage: probe([limit('Codex', 20)]),
    probesFor: async (viewer) =>
      viewer === 'lena'
        ? [
            {
              probe: probe([limit('Claude', 95)]),
              account: { id: 'a', label: 'Pro', managed: false, isDefault: true },
            },
            {
              probe: probe([limit('Claude', 5)]),
              account: { id: 'b', label: 'Max 20x', managed: true, isDefault: false },
            },
          ]
        : undefined,
  });
  const lena = await app.inject({ url: '/provider-limits', headers: { 'x-test-user': 'lena' } });
  expect(lena.json()).toEqual([
    { ...limit('Claude', 95), account: { id: 'a', label: 'Pro', managed: false, isDefault: true } },
    {
      ...limit('Claude', 5),
      account: { id: 'b', label: 'Max 20x', managed: true, isDefault: false },
    },
  ]);
  const admin = await app.inject({ url: '/provider-limits', headers: { 'x-test-user': 'admin' } });
  expect(admin.json()).toEqual([limit('Claude', 10), limit('Codex', 20)]);
});
