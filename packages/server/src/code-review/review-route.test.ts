import { EventEmitter } from 'node:events';
import type { Server } from 'node:http';
import type { CodeReview, EventStore } from '@verity/store';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GhTokenCapabilityRegistry } from '../github-token-broker.js';
import { type InternalConnectionIdentity, markInternalConnections } from '../internal-listener.js';
import { registerCodeReviewRoute } from './review-route.js';
import type { CodeReviewService } from './review-service.js';

const identity: InternalConnectionIdentity = {
  projectId: 'p',
  userId: 'u',
  projectDefault: false,
  containerGeneration: 'g',
};
const review = {
  id: 'r1',
  projectId: 'p',
  sessionId: 's',
  state: 'running',
  round: 2,
  branch: 'feat/x',
  baseSha: 'b'.repeat(40),
  headSha: 'a'.repeat(40),
  findings: [],
  secretFindings: [],
  triage: [],
  error: null,
  overriddenBy: 'someone',
} as unknown as CodeReview;

let app: FastifyInstance;
let lastReview: CodeReview | undefined;
afterEach(async () => {
  await app?.close();
});

function setup(
  socket: InternalConnectionIdentity = identity,
  service?: Partial<CodeReviewService> | null,
) {
  app = Fastify();
  const connections = new EventEmitter();
  markInternalConnections(connections as unknown as Server, socket);
  app.addHook('onRequest', async (request) => {
    connections.emit('connection', request.raw.socket);
  });
  const fake = {
    start: vi.fn().mockResolvedValue({ ok: true, review }),
    status: vi.fn().mockResolvedValue(review),
    mark: vi.fn().mockResolvedValue(review),
    ...service,
  };
  registerCodeReviewRoute(app, {
    service: service === null ? undefined : (fake as unknown as CodeReviewService),
    capabilities: {
      resolve: async (token: string) =>
        token === 'cap' ? { projectId: 'p', userId: 'u', containerGeneration: 'g' } : undefined,
    } as unknown as GhTokenCapabilityRegistry,
    eventStore: {
      codeReviews: { latestForSession: async () => lastReview },
      getSession: async (id: string) =>
        id === 's' ? { id, projectId: 'p' } : { id, projectId: 'q' },
    } as unknown as EventStore,
  });
  const call = (payload: Record<string, unknown>, token = 'cap') =>
    app.inject({
      method: 'POST',
      url: '/internal/project/review',
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
  return { call, fake };
}

describe('POST /internal/project/review', () => {
  it('refuses another capability, another generation and another project session', async () => {
    expect((await setup().call({ action: 'start', sessionId: 's' }, 'x')).statusCode).toBe(401);
    expect(
      (
        await setup({ ...identity, containerGeneration: 'old' }).call({
          action: 'start',
          sessionId: 's',
        })
      ).statusCode,
    ).toBe(401);
    const { call, fake } = setup();
    expect((await call({ action: 'start', sessionId: 'elsewhere' })).statusCode).toBe(403);
    expect(fake.start).not.toHaveBeenCalled();
  });

  it('starts for the proven sandbox and answers before the review ends', async () => {
    const { call, fake } = setup();
    const response = await call({ action: 'start', sessionId: 's' });
    expect(response.statusCode).toBe(202);
    expect(fake.start).toHaveBeenCalledWith('s', identity);
    expect(response.json().review).toMatchObject({ id: 'r1', round: 2, roundLimit: 3 });
    // Who overrode a review is the Server's record, not the sandbox's business.
    expect(response.json().review.overriddenBy).toBeUndefined();
  });

  it('passes a refusal with the running review on', async () => {
    const { call } = setup(identity, {
      start: vi.fn().mockResolvedValue({ ok: false, status: 409, error: 'running', review }),
    });
    const response = await call({ action: 'start', sessionId: 's' });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'running', review: { id: 'r1' } });
  });

  it('reports and triages only the session’s own reviews', async () => {
    const { call, fake } = setup(identity, { status: vi.fn().mockResolvedValue(undefined) });
    const missing = await call({ action: 'status', sessionId: 's', reviewId: 'r9' });
    expect(missing.statusCode).toBe(404);
    // Never the relay's bare "not found", which the CLI reads as a route it lacks.
    expect(missing.json()).toEqual({ error: 'review not found' });
    const triage = [{ findingId: 'F1', verdict: 'declined', reason: 'bounded' }];
    expect(
      (await call({ action: 'mark', sessionId: 's', reviewId: 'r1', triage })).statusCode,
    ).toBe(200);
    expect(fake.mark).toHaveBeenCalledWith('s', 'r1', triage);
    expect(
      (
        await call({
          action: 'mark',
          sessionId: 's',
          reviewId: 'r1',
          triage: [{ findingId: 'F1', verdict: 'maybe' }],
        })
      ).statusCode,
    ).toBe(400);
  });

  it('hands over to the sandbox without a service, unless a person has to decide', async () => {
    lastReview = undefined;
    const open = await setup(identity, null).call({ action: 'start', sessionId: 's' });
    expect(open.statusCode).toBe(503);
    expect(open.json()).toMatchObject({ fallback: true });
    await app.close();
    lastReview = { ...review, state: 'disputed' };
    const waiting = await setup(identity, null).call({ action: 'start', sessionId: 's' });
    expect(waiting.statusCode).toBe(409);
    expect(waiting.json()).not.toHaveProperty('fallback');
    lastReview = undefined;
  });
});
