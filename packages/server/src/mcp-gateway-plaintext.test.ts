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

// The gateway leaves plaintext to the grant store, which covers it only from a session
// grant for exactly the same plaintext set (ADR 0036 Amendment 1). A blanket refusal here
// would make "Allow for this session" on a plaintext card save a grant nothing uses.
describe('reusable grants and plaintext', () => {
  it.each([
    ['uses a covering grant when the command receives plaintext', ['DB_PASSWORD'], 0],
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
