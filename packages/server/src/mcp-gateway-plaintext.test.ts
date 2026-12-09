import { describe, expect, it, vi } from 'vitest';

import { brokeredDopplerSnapshot } from './brokered-doppler-binding.js';
import { BUILTIN_SOURCE_PREFIX } from './doppler-secret-reference.js';
import { call, harness, resultOf } from './mcp-gateway.test-helper.js';

const database = {
  bindingId: `${BUILTIN_SOURCE_PREFIX}s1`,
  storage: 'builtin' as const,
  secretId: 's1',
  name: 'DB_PASSWORD',
  version: 1,
};
const run = {
  command: ['/usr/bin/psql', '-c', 'SELECT 1'],
  secrets: [{ secretAlias: 'DB_PASSWORD', env: 'PGPASSWORD' }],
};

// A reusable grant was given without a plaintext warning, so a command that receives a
// value in plaintext always raises its own card (ADR 0036).
describe('reusable grants and plaintext', () => {
  it.each([
    ['asks for a card when the command receives plaintext', ['DB_PASSWORD'], 1],
    ['keeps using the grant for a command with placeholders only', [], 0],
  ])('%s', async (_, plaintext, cards) => {
    const { gateway, requestApproval, invokeTool } = harness({
      servedTools: ['verity_secret_run'],
      hasStandingAuthorization: vi.fn().mockResolvedValue(true),
      authorizationSnapshot: async () =>
        JSON.stringify(brokeredDopplerSnapshot([database], plaintext)),
    });
    const response = await gateway.handle({
      projectId: 'p1',
      token: 'session-token',
      body: call(run, 'verity_secret_run'),
    });
    expect(resultOf(response.body).isError).toBeUndefined();
    expect(requestApproval).toHaveBeenCalledTimes(cards);
    expect(invokeTool).toHaveBeenCalledOnce();
  });
});
