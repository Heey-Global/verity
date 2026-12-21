import { CODE_REVIEW_AWAITING_DECISION, type CodeReview, type EventStore } from '@verity/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { bearerToken } from '../auth.js';
import type { GhTokenCapabilityRegistry } from '../github-token-broker.js';
import { internalConnectionIdentity } from '../internal-listener.js';
import { AWAITING_DECISION_ERROR, type CodeReviewService } from './review-service.js';
import { ROUND_LIMIT } from './review-rules.js';

const body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), sessionId: z.string().min(1) }),
  z.object({
    action: z.literal('status'),
    sessionId: z.string().min(1),
    reviewId: z.string().min(1),
  }),
  z.object({
    action: z.literal('mark'),
    sessionId: z.string().min(1),
    reviewId: z.string().min(1),
    triage: z
      .array(
        z
          .object({
            findingId: z.string().min(1).max(128),
            verdict: z.enum(['accepted', 'declined']),
            reason: z.string().max(2000).optional(),
          })
          // A decline counts toward a dispute, so it always says why.
          .refine((entry) => entry.verdict !== 'declined' || (entry.reason ?? '').trim() !== '', {
            message: 'a declined finding needs a reason',
          }),
      )
      .max(200),
  }),
]);

/** What the sandbox learns about a review: the receipt without the server's bookkeeping. */
function view(review: CodeReview) {
  return {
    id: review.id,
    state: review.state,
    round: review.round,
    roundLimit: ROUND_LIMIT,
    branch: review.branch,
    baseSha: review.baseSha,
    headSha: review.headSha,
    findings: review.findings,
    secretFindings: review.secretFindings,
    triage: review.triage,
    error: review.error,
  };
}

/**
 * `POST /internal/project/review`, called by the sandbox's `verity-code-review`.
 * The server pins the branch, runs the review in its own containers and keeps the
 * receipt; the sandbox only starts it, polls it and reports its triage. Starting
 * returns at once because a review takes minutes and the relay gives up after 15 s.
 */
export function registerCodeReviewRoute(
  app: FastifyInstance,
  deps: {
    service?: CodeReviewService | undefined;
    capabilities?: GhTokenCapabilityRegistry | undefined;
    eventStore: EventStore;
  },
): void {
  if (deps.capabilities === undefined) return;
  const capabilities = deps.capabilities;
  app.post('/internal/project/review', async (request, reply) => {
    const presented = bearerToken(request.headers.authorization) ?? '';
    const binding = presented === '' ? undefined : await capabilities.resolve(presented);
    const socket = internalConnectionIdentity(request);
    if (
      binding === undefined ||
      socket === undefined ||
      socket.projectId !== binding.projectId ||
      socket.userId !== binding.userId ||
      socket.containerGeneration !== binding.containerGeneration
    )
      return reply.code(401).send({ error: 'unauthorized' });
    const parsed = body.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid request' });
    const input = parsed.data;
    const session = await deps.eventStore.getSession(input.sessionId);
    // Not 404: to the sandbox a 404 means a server without this route.
    if (!session || session.projectId !== socket.projectId)
      return reply.code(403).send({ error: 'the session is not in this project' });
    if (!deps.service) {
      // Even here the sandbox's own review never stands in for a person's decision.
      const last = await deps.eventStore.codeReviews.latestForSession(input.sessionId);
      if (last && CODE_REVIEW_AWAITING_DECISION.includes(last.state))
        return reply.code(409).send({ error: AWAITING_DECISION_ERROR });
      return reply
        .code(503)
        .send({ error: 'server code review is unavailable on this server', fallback: true });
    }
    switch (input.action) {
      case 'start': {
        const started = await deps.service.start(input.sessionId, {
          projectId: socket.projectId,
          userId: socket.userId,
          projectDefault: socket.projectDefault,
          containerGeneration: socket.containerGeneration,
        });
        if (!started.ok)
          return reply.code(started.status).send({
            error: started.error,
            ...(started.fallback ? { fallback: true } : {}),
            ...(started.review ? { review: view(started.review) } : {}),
          });
        return reply.code(202).send({ review: view(started.review) });
      }
      case 'status': {
        const review = await deps.service.status(input.sessionId, input.reviewId);
        if (!review) return reply.code(404).send({ error: 'review not found' });
        return { review: view(review) };
      }
      case 'mark': {
        const review = await deps.service.mark(input.sessionId, input.reviewId, input.triage);
        if (!review) return reply.code(404).send({ error: 'review not found' });
        return { review: view(review) };
      }
    }
  });
}
