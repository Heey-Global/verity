import { deviceApprovalStatementSchema } from '@verity/secret-contracts';
import { describe, expect, it } from 'vitest';
import {
  awaitsDecision,
  codeReviewClient,
  codeReviewPassStatement,
  mayPass,
} from './code-review-api.js';

const context = {
  safe: 'b'.repeat(64),
  signerKeyId: 'c'.repeat(64),
  now: Date.parse('2026-12-21T10:00:00Z'),
  random: (bytes: number) => new Uint8Array(bytes).fill(7),
};

describe('code review client', () => {
  it('signs a pass for exactly the receipt and its reviewed commit', () => {
    const statement = codeReviewPassStatement(
      { id: '11111111-1111-4111-8111-111111111111', headSha: 'a'.repeat(40) },
      'p',
      context,
    );
    expect(deviceApprovalStatementSchema.parse(statement)).toMatchObject({
      kind: 'code-review',
      projectId: 'p',
      reviewId: '11111111-1111-4111-8111-111111111111',
      headSha: 'a'.repeat(40),
      decision: 'pass',
    });
  });

  it('reads no review from a state this build does not know', async () => {
    const client = codeReviewClient(
      async () => new Response(JSON.stringify({ review: { id: 'r', state: 'reconsidering' } })),
    );
    expect(await client.read('s')).toBeNull();
  });

  it('fails on any other mismatch instead of hiding the review', async () => {
    const client = codeReviewClient(
      async () =>
        new Response(JSON.stringify({ review: { id: 'r', state: 'disputed', round: 'two' } })),
    );
    await expect(client.read('s')).rejects.toThrow();
  });

  it('knows which reviews wait for a person', () => {
    expect(awaitsDecision(null)).toBe(false);
    for (const state of ['disputed', 'round_limit'] as const)
      expect(awaitsDecision({ state } as never)).toBe(true);
    expect(awaitsDecision({ state: 'changes_requested' } as never)).toBe(false);
    // A failed review waits for nobody, but a person may pass it.
    expect(awaitsDecision({ state: 'failed' } as never)).toBe(false);
    for (const state of ['disputed', 'round_limit', 'failed'] as const)
      expect(mayPass({ state } as never)).toBe(true);
    for (const state of ['changes_requested', 'secrets_found', 'running', 'passed'] as const)
      expect(mayPass({ state } as never)).toBe(false);
  });
});
