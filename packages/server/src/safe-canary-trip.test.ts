import type { SecretApprovalCard } from '@verity/secret-contracts';
import { describe, expect, it, vi } from 'vitest';

import { HTTP_ARGUMENTS, call, harness, resultOf } from './mcp-gateway.test-helper.js';
import { CANARY_TRIPPED_MESSAGE, canariesOf, tripCardCanaries } from './safe-canary-trip.js';

const entry = (secretId: string, protection: 'none' | 'device' | 'canary') => ({
  alias: secretId.toUpperCase(),
  secretId,
  version: 1,
  ownerProjectId: 'home',
  valueSha256: 'a'.repeat(64),
  protection,
});
const card = (...secrets: ReturnType<typeof entry>[]): SecretApprovalCard => ({
  projectId: 'shop',
  secrets,
});

describe('tripping trap secrets (ADR 0038)', () => {
  it('trips only the canaries of a card, each in the project that owns it', async () => {
    const trip = vi.fn(async () => undefined);
    expect(await tripCardCanaries(trip, 'shop', card(entry('db', 'device')))).toBe(false);
    expect(await tripCardCanaries(trip, 'shop', undefined)).toBe(false);
    expect(trip).not.toHaveBeenCalled();
    expect(
      await tripCardCanaries(trip, 'shop', card(entry('db', 'none'), entry('trap', 'canary'))),
    ).toBe(true);
    expect(trip).toHaveBeenCalledWith('shop', [{ id: 'trap', projectId: 'home' }]);
  });

  it('refuses a request for a trap even when the Safe cannot record the stop', async () => {
    // Showing a card instead would put the trap in front of a person, who might approve it.
    const trip = vi.fn(async () => Promise.reject(new Error('Safe unavailable')));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await tripCardCanaries(trip, 'shop', card(entry('trap', 'canary')))).toBe(true);
    expect(canariesOf(card(entry('trap', 'canary')))).toEqual([{ id: 'trap', projectId: 'home' }]);
  });

  it('answers an agent that reaches for a trap without a card and without running it', async () => {
    const tripCanary = vi.fn(async () => true);
    const { gateway, requestApproval, invokeTool } = harness({ tripCanary });
    const response = await gateway.handle({
      projectId: 'p1',
      token: 'session-token',
      body: call(HTTP_ARGUMENTS),
    });
    expect(tripCanary).toHaveBeenCalledWith('p1', 'verity_http_request', expect.any(Object));
    expect(requestApproval).not.toHaveBeenCalled();
    expect(invokeTool).not.toHaveBeenCalled();
    const result = resultOf(response.body);
    expect(result.isError).toBe(true);
    // The answer says the project is stopped, never which name was the trap.
    expect(JSON.stringify(result)).toContain(CANARY_TRIPPED_MESSAGE);
  });

  it('asks as before when the request names no trap', async () => {
    const { gateway, requestApproval, invokeTool } = harness({
      tripCanary: vi.fn(async () => false),
    });
    await gateway.handle({ projectId: 'p1', token: 'session-token', body: call(HTTP_ARGUMENTS) });
    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(invokeTool).toHaveBeenCalledTimes(1);
  });
});
