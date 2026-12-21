import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { deviceApprovalSigningText, type DeviceApprovalStatement } from '@verity/secret-contracts';
import {
  CODE_REVIEW_AWAITING_DECISION,
  CODE_REVIEW_PASSABLE,
  type CodeReview,
  type EventStore,
} from '@verity/store';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerCodeReviewSessionRoutes } from './review-decision-route.js';

const reviewId = '11111111-1111-4111-8111-111111111111';
const head = 'a'.repeat(40);
const NOW = Date.parse('2026-12-21T10:00:00Z');

function device(personId: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, 'base64url'),
    Buffer.from(jwk.y!, 'base64url'),
  ]);
  const keyId = createHash('sha256').update(raw).digest('hex');
  return {
    registered: { keyId, publicKey: raw.toString('base64url'), label: 'Phone', personId },
    approve: (fields: Partial<Record<string, string>> = {}) => {
      const statement = {
        v: 1,
        safe: 'b'.repeat(64),
        approvalId: randomBytes(16).toString('base64url'),
        deviceKeyId: keyId,
        issuedAt: new Date(NOW).toISOString().replace(/\.\d{3}Z$/u, 'Z'),
        expiresAt: new Date(NOW + 120_000).toISOString().replace(/\.\d{3}Z$/u, 'Z'),
        kind: 'code-review',
        projectId: 'p',
        reviewId,
        headSha: head,
        decision: 'pass',
        ...fields,
      } as DeviceApprovalStatement;
      const signature = sign('sha256', Buffer.from(deviceApprovalSigningText(statement)), {
        key: privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64url');
      return { statement, signature };
    },
  };
}

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

function setup(
  state: CodeReview['state'],
  user: string | null = 'u',
  extra: Partial<CodeReview> = {},
) {
  let review = {
    id: reviewId,
    projectId: 'p',
    sessionId: 's',
    branch: 'feat/x',
    headSha: head,
    state,
    round: 2,
    findings: [],
    triage: [],
    secretFindings: [],
    error: null,
    overriddenBy: null,
    startedAt: new Date(NOW),
    finishedAt: null,
    ...extra,
  } as unknown as CodeReview;
  const decide = (next: CodeReview['state']) => async (_id: string, by: { userId: string }) => {
    const from = next === 'overridden' ? CODE_REVIEW_PASSABLE : CODE_REVIEW_AWAITING_DECISION;
    if (!from.includes(review.state)) return undefined;
    review = { ...review, state: next, overriddenBy: by.userId };
    return review;
  };
  const codeReviews = {
    latestForSession: async () => review,
    get: async () => review,
    override: vi.fn(decide('overridden')),
    reopen: vi.fn(decide('changes_requested')),
  };
  const changed = vi.fn();
  const notice = vi.fn(async () => undefined);
  const mine = device('u');
  const theirs = device('v');
  app = Fastify();
  app.addHook('onRequest', async (request) => {
    (request as unknown as { localUserId: string | null }).localUserId = user;
  });
  registerCodeReviewSessionRoutes(app, {
    store: {
      getSession: async (id: string) => (id === 's' ? { id, projectId: 'p' } : undefined),
      codeReviews,
    } as unknown as Pick<EventStore, 'getSession' | 'codeReviews'>,
    devices: { list: async () => ({ devices: [mine.registered, theirs.registered] }) } as never,
    changed,
    notice,
    now: () => NOW,
  });
  const decideCall = (payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: `/sessions/s/code-review/${reviewId}/decision`,
      payload,
    });
  return { codeReviews, changed, notice, mine, theirs, decideCall };
}

describe('code review decisions', () => {
  it('shows the session’s newest receipt with the round limit', async () => {
    setup('disputed');
    const response = await app.inject({ method: 'GET', url: '/sessions/s/code-review' });
    expect(response.json().review).toMatchObject({
      id: reviewId,
      state: 'disputed',
      roundLimit: 3,
    });
  });

  it('passes a review only with the person’s own signature on exactly this receipt', async () => {
    const { decideCall, mine, theirs, codeReviews, changed, notice } = setup('disputed');
    // Another person's device, another commit, another receipt, a forged signature.
    expect((await decideCall({ decision: 'pass', approval: theirs.approve() })).statusCode).toBe(
      403,
    );
    expect(
      (await decideCall({ decision: 'pass', approval: mine.approve({ headSha: 'c'.repeat(40) }) }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await decideCall({
          decision: 'pass',
          approval: mine.approve({ reviewId: '22222222-2222-4222-8222-222222222222' }),
        })
      ).statusCode,
    ).toBe(400);
    const forged = { ...mine.approve(), signature: randomBytes(64).toString('base64url') };
    expect((await decideCall({ decision: 'pass', approval: forged })).statusCode).toBe(403);
    expect(codeReviews.override).not.toHaveBeenCalled();

    const passed = await decideCall({ decision: 'pass', approval: mine.approve() });
    expect(passed.statusCode).toBe(200);
    expect(passed.json().review).toMatchObject({ state: 'overridden', decidedBy: 'u' });
    expect(changed).toHaveBeenCalledWith('s');
    expect(notice).toHaveBeenCalledWith('s', expect.stringContaining('verity review mark'));
    // Decided once: the same approval decides nothing again.
    expect((await decideCall({ decision: 'pass', approval: mine.approve() })).statusCode).toBe(409);
  });

  it('refuses an expired approval', async () => {
    const { decideCall, mine } = setup('round_limit');
    const expired = mine.approve({
      issuedAt: '2026-12-21T09:50:00Z',
      expiresAt: '2026-12-21T09:52:00Z',
    });
    expect((await decideCall({ decision: 'pass', approval: expired })).statusCode).toBe(400);
  });

  it('sends a review back for another round without a signature', async () => {
    const { decideCall, notice } = setup('round_limit');
    const response = await decideCall({ decision: 'another-round' });
    expect(response.statusCode).toBe(200);
    expect(response.json().review).toMatchObject({ state: 'changes_requested' });
    expect(notice).toHaveBeenCalledWith('s', expect.stringContaining('verity review run'));
  });

  it('decides only a review that waits for a person', async () => {
    const { decideCall } = setup('changes_requested');
    expect((await decideCall({ decision: 'another-round' })).statusCode).toBe(409);
  });

  it('lets a person pass a review that could not complete, signed, but not send it back', async () => {
    const { decideCall, mine, codeReviews, notice } = setup('failed', 'u', {
      error: 'could not export the reviewed tree',
    });
    // Its next round is the agent's own next run, not a person's decision.
    expect((await decideCall({ decision: 'another-round' })).statusCode).toBe(409);
    expect(codeReviews.reopen).not.toHaveBeenCalled();
    const passed = await decideCall({ decision: 'pass', approval: mine.approve() });
    expect(passed.statusCode).toBe(200);
    expect(passed.json().review).toMatchObject({ state: 'overridden', decidedBy: 'u' });
    expect(codeReviews.override).toHaveBeenCalledWith(reviewId, {
      userId: 'u',
      reason: 'Passed in the Verity app without a completed review',
    });
    expect(notice).toHaveBeenCalledWith('s', expect.stringContaining('could not complete'));
  });

  it('tells nobody anything when a later review replaced the failed one', async () => {
    const { decideCall, mine, codeReviews, notice, changed } = setup('failed');
    // The store refuses: a later review of the same commit exists.
    codeReviews.override.mockResolvedValueOnce(undefined);
    const response = await decideCall({ decision: 'pass', approval: mine.approve() });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'A later review of this commit replaced this one.' });
    expect(notice).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  it('says a failed review was decided when another person passed it first', async () => {
    const { decideCall, mine, codeReviews, notice } = setup('failed');
    const pass = codeReviews.override.getMockImplementation()!;
    // The other person's pass lands between this one's read and its write.
    codeReviews.override.mockImplementationOnce(async (id, by) => {
      await pass(id, { userId: 'v' });
      return undefined;
    });
    const response = await decideCall({ decision: 'pass', approval: mine.approve() });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'This review was decided meanwhile.' });
    expect(notice).not.toHaveBeenCalled();
  });

  it('never passes a secret match, nor without a signed-in person, nor another session’s review', async () => {
    const secret = setup('disputed', 'u', {
      secretFindings: [{ rule: 'github-pat', file: '.env', line: 1, commit: head }],
    });
    expect(
      (await secret.decideCall({ decision: 'pass', approval: secret.mine.approve() })).statusCode,
    ).toBe(409);
    await app.close();
    const anonymous = setup('disputed', null);
    expect(
      (await anonymous.decideCall({ decision: 'pass', approval: anonymous.mine.approve() }))
        .statusCode,
    ).toBe(503);
    await app.close();
    const other = setup('disputed', 'u', { sessionId: 'elsewhere' });
    expect((await other.decideCall({ decision: 'another-round' })).statusCode).toBe(404);
    expect(other.codeReviews.reopen).not.toHaveBeenCalled();
  });
});
