import {
  DEVICE_APPROVAL_CLOCK_SKEW_SECONDS,
  deviceSignedApprovalSchema,
} from '@verity/secret-contracts';
import {
  CODE_REVIEW_AWAITING_DECISION,
  CODE_REVIEW_PASSABLE,
  type CodeReview,
  type EventStore,
} from '@verity/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { signedBy } from '../device-approval-signature.js';
import type { SafeApprovalDeviceClient } from '../safe-approval-device-routes.js';
import { viewerId } from '../view-state-routes.js';
import { ROUND_LIMIT } from './review-rules.js';

const params = z.object({ id: z.string().min(1).max(200) }).strict();
const decisionParams = z
  .object({ id: z.string().min(1).max(200), reviewId: z.string().uuid() })
  .strict();
const decisionBody = z.discriminatedUnion('decision', [
  // Passing what the reviewer escalated is signed on the person's device.
  z.object({ decision: z.literal('pass'), approval: deviceSignedApprovalSchema }).strict(),
  // Sending it back for another round asks for more review, never less.
  z.object({ decision: z.literal('another-round') }).strict(),
]);

/** A receipt as the app shows it; secret matches only by place, as the receipt holds them. */
function codeReviewAppView(review: CodeReview) {
  return {
    id: review.id,
    state: review.state,
    round: review.round,
    roundLimit: ROUND_LIMIT,
    branch: review.branch,
    headSha: review.headSha,
    findings: review.findings,
    triage: review.triage,
    secretFindings: review.secretFindings,
    error: review.error,
    decidedBy: review.overriddenBy,
    startedAt: review.startedAt.toISOString(),
    finishedAt: review.finishedAt?.toISOString() ?? null,
  };
}

export interface CodeReviewSessionRouteDeps {
  store: Pick<EventStore, 'getSession' | 'codeReviews'>;
  /** The Safe's registry of approval devices; without it nothing can be passed. */
  devices?: Pick<SafeApprovalDeviceClient, 'list'> | undefined;
  /** The session's review changed: devices showing it read it again. */
  changed: (sessionId: string) => void;
  /** Tells the session's agent what the person decided. */
  notice: (sessionId: string, text: string) => Promise<void>;
  now?: () => number;
}

/**
 * The app's side of the Server's code review: the session's newest receipt, and a
 * person's decision on one that waits for them — a dispute or the round limit —
 * or on one that failed, which a person may pass.
 * Read and Code access are checked centrally (paired-route-policy.ts).
 */
export function registerCodeReviewSessionRoutes(
  app: FastifyInstance,
  deps: CodeReviewSessionRouteDeps,
): void {
  const now = deps.now ?? Date.now;

  app.get('/sessions/:id/code-review', async (request, reply) => {
    const parsed = params.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid session' });
    const review = await deps.store.codeReviews.latestForSession(parsed.data.id);
    reply.header('cache-control', 'no-store');
    return { review: review ? codeReviewAppView(review) : null };
  });

  app.post('/sessions/:id/code-review/:reviewId/decision', async (request, reply) => {
    const route = decisionParams.safeParse(request.params);
    const body = decisionBody.safeParse(request.body);
    if (!route.success || !body.success) return reply.code(400).send({ error: 'invalid decision' });
    const { id: sessionId, reviewId } = route.data;
    const session = await deps.store.getSession(sessionId);
    const review = await deps.store.codeReviews.get(reviewId);
    if (!session || !review || review.sessionId !== sessionId)
      return reply.code(404).send({ error: 'review not found' });
    // A failed review waits for nobody, but a person may pass it: one this Server
    // cannot complete would otherwise hold the head for good. Another round of it
    // is simply the agent's next run.
    const passable =
      body.data.decision === 'pass'
        ? CODE_REVIEW_PASSABLE.includes(review.state)
        : CODE_REVIEW_AWAITING_DECISION.includes(review.state);
    if (!passable)
      return reply.code(409).send({ error: 'This review does not wait for a decision.' });
    const failed = review.state === 'failed';
    const userId = viewerId(request);

    let decided: CodeReview | undefined;
    if (body.data.decision === 'another-round') {
      decided = await deps.store.codeReviews.reopen(reviewId, { userId });
    } else {
      if (review.secretFindings.length > 0)
        return reply.code(409).send({ error: 'A review with a secret match cannot be passed.' });
      if (request.localUserId == null || deps.devices === undefined)
        return reply.code(503).send({ error: 'Passing a review needs a signed approval.' });
      const { approval } = body.data;
      const { statement } = approval;
      const at = now();
      if (
        statement.kind !== 'code-review' ||
        statement.projectId !== review.projectId ||
        statement.reviewId !== review.id ||
        statement.headSha !== review.headSha
      )
        return reply.code(400).send({ error: 'The approval does not name this review.' });
      if (
        Date.parse(statement.expiresAt) <= at ||
        Date.parse(statement.issuedAt) > at + DEVICE_APPROVAL_CLOCK_SKEW_SECONDS * 1000
      )
        return reply.code(400).send({ error: 'The approval has expired.' });
      let devices;
      try {
        ({ devices } = await deps.devices.list());
      } catch {
        return reply.code(503).send({ error: 'The Secret Safe device registry is unavailable.' });
      }
      // The person's own registered device, and its real signature: the Server's own
      // check, since it is the Server that holds the receipt.
      const signer = devices.find((device) => device.keyId === statement.deviceKeyId);
      if (
        signer === undefined ||
        signer.personId !== userId ||
        !signedBy(signer.publicKey, approval)
      )
        return reply.code(403).send({ error: 'Approve with one of your registered devices.' });
      decided = await deps.store.codeReviews.override(reviewId, {
        userId,
        reason: failed
          ? 'Passed in the Verity app without a completed review'
          : 'Passed in the Verity app',
      });
    }
    // Decided meanwhile by someone else, or a failed run a later one replaced.
    if (!decided) {
      const now = failed ? await deps.store.codeReviews.get(reviewId) : undefined;
      return reply.code(409).send({
        error:
          now?.state === 'failed'
            ? 'A later review of this commit replaced this one.'
            : 'This review was decided meanwhile.',
      });
    }
    deps.changed(sessionId);
    await deps
      .notice(
        sessionId,
        decided.state === 'overridden'
          ? failed
            ? `A person passed ${decided.branch} at ${decided.headSha.slice(0, 12)} although its code review could not complete. Run \`verity review mark\`, then push; a later commit needs a review again.`
            : `A person passed the code review of ${decided.branch}. Run \`verity review mark\`, then push.`
          : `A person sent the code review of ${decided.branch} back: fix the findings, commit, and run \`verity review run\` again.`,
      )
      .catch(() => undefined);
    return { review: codeReviewAppView(decided) };
  });
}
