import type { DeviceSignedApproval } from '@verity/secret-contracts';
import { describe, expect, it, vi } from 'vitest';

import { brokeredDopplerSnapshot } from './brokered-doppler-binding.js';
import { BUILTIN_SOURCE_PREFIX } from './doppler-secret-reference.js';
import { HTTP_ARGUMENTS, call, harness, resultOf } from './mcp-gateway.test-helper.js';

const database = {
  bindingId: `${BUILTIN_SOURCE_PREFIX}s1`,
  storage: 'builtin' as const,
  secretId: 's1',
  name: 'DB_PASSWORD',
  version: 1,
};
const approval = { signature: 'signed' } as unknown as DeviceSignedApproval;

// The decision route holds a card's signed statement under the card's ID (ADR 0038); the
// run must collect exactly that one, or the Safe refuses a protected secret it should use.
describe('device-signed approvals', () => {
  it('hands the run the statement held for the card it was allowed on', async () => {
    const takeDeviceApproval = vi.fn(() => approval);
    const { gateway, requestApproval, invokeTool } = harness({
      authorizationSnapshot: async () => JSON.stringify(brokeredDopplerSnapshot([database])),
      takeDeviceApproval,
    });
    const response = await gateway.handle({
      projectId: 'p1',
      token: 'session-token',
      body: call(HTTP_ARGUMENTS),
    });
    expect(resultOf(response.body).isError).toBeUndefined();
    const [card] = requestApproval.mock.calls[0] as unknown as [
      { sessionId: string; callId: string },
    ];
    expect(takeDeviceApproval).toHaveBeenCalledWith(card.sessionId, card.callId);
    expect(invokeTool).toHaveBeenCalledWith(expect.objectContaining({ deviceApproval: approval }));
  });

  it('collects none for a run a standing grant allowed, which no card preceded', async () => {
    const takeDeviceApproval = vi.fn(() => approval);
    const { gateway, invokeTool } = harness({
      hasStandingAuthorization: vi.fn().mockResolvedValue(true),
      authorizationSnapshot: async () => JSON.stringify(brokeredDopplerSnapshot([database])),
      takeDeviceApproval,
    });
    await gateway.handle({ projectId: 'p1', token: 'session-token', body: call(HTTP_ARGUMENTS) });
    expect(takeDeviceApproval).not.toHaveBeenCalled();
    expect(invokeTool).toHaveBeenCalledWith(
      expect.not.objectContaining({ deviceApproval: expect.anything() }),
    );
  });
});
