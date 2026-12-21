// The Server's code review of a session's branch (docs/code-review-receipts.md): the
// newest receipt, and a person's decision on one that waits for them.
import type { DeviceApprovalStatement, DeviceSignedApproval } from '@verity/secret-contracts';
import { z } from 'zod';

import type { TransportRequestInit } from './api.js';
import { statementBase, type StatementContext } from './secret-use-approval.js';

// Open-ended, so a severity a newer server adds never hides the whole receipt.
const severitySchema = z.string();

const STATES = [
  'running',
  'passed',
  'changes_requested',
  'disputed',
  'round_limit',
  'secrets_found',
  'failed',
  'overridden',
] as const;

const codeReviewSchema = z.object({
  id: z.string(),
  state: z.enum(STATES),
  round: z.number(),
  roundLimit: z.number().int(),
  branch: z.string(),
  headSha: z.string(),
  findings: z.array(
    z.object({
      id: z.string(),
      severity: severitySchema,
      text: z.string(),
      file: z.string().nullish(),
      line: z.number().nullish(),
    }),
  ),
  triage: z.array(
    z.object({
      findingId: z.string(),
      verdict: z.string(),
      reason: z.string().nullish(),
    }),
  ),
  secretFindings: z.array(z.object({ rule: z.string(), file: z.string(), line: z.number() })),
  error: z.string().nullable(),
  /** The person who passed it or sent it back. */
  decidedBy: z.string().nullable(),
});
export type CodeReviewReceipt = z.infer<typeof codeReviewSchema>;

/**
 * The receipt, or null for a state this build does not know (a newer server's).
 * Any other mismatch is an error, never a review that silently disappears.
 */
function receipt(body: unknown): CodeReviewReceipt | null {
  const { review } = z.object({ review: z.unknown() }).parse(body);
  if (review === null) return null;
  const state = z.object({ state: z.string() }).parse(review).state;
  if (!(STATES as readonly string[]).includes(state)) return null;
  return codeReviewSchema.parse(review);
}

/** Findings that keep a review from passing. */
export const isBlocking = (severity: string) => severity === 'BLOCKER' || severity === 'HIGH';

export function codeReviewClient(
  request: (path: string, init: TransportRequestInit) => Promise<Response>,
) {
  const path = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}/code-review`;
  const decide = async (sessionId: string, reviewId: string, body: unknown) => {
    const response = await request(`${path(sessionId)}/${encodeURIComponent(reviewId)}/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return receipt(await response.json());
  };
  return {
    /** The session's newest review, or null before its first. */
    async read(sessionId: string, signal?: AbortSignal): Promise<CodeReviewReceipt | null> {
      const response = await request(
        path(sessionId),
        signal ? { method: 'GET', signal } : { method: 'GET' },
      );
      return receipt(await response.json());
    },
    /** Send a review that waits for a person back to the agent for another round. */
    anotherRound: (sessionId: string, reviewId: string) =>
      decide(sessionId, reviewId, { decision: 'another-round' }),
    /** Pass it as it is, signed on this device. */
    pass: (sessionId: string, reviewId: string, approval: DeviceSignedApproval) =>
      decide(sessionId, reviewId, { decision: 'pass', approval }),
  };
}

/** The statement that passes exactly this receipt and the commit it reviewed. */
export function codeReviewPassStatement(
  review: Pick<CodeReviewReceipt, 'id' | 'headSha'>,
  projectId: string,
  context: StatementContext,
): DeviceApprovalStatement {
  return {
    ...statementBase('code-review', context),
    kind: 'code-review',
    projectId,
    reviewId: review.id,
    headSha: review.headSha,
    decision: 'pass',
  };
}

/** Waits for a person: a dispute, or the round limit. */
export const awaitsDecision = (review: CodeReviewReceipt | null | undefined) =>
  review?.state === 'disputed' || review?.state === 'round_limit';

/**
 * A person may pass it: one that waits for them, or one that failed. A failed
 * review waits for nobody — the agent runs it again — but one the Server cannot
 * complete would otherwise hold the commit for good.
 */
export const mayPass = (review: CodeReviewReceipt | null | undefined) =>
  awaitsDecision(review) || review?.state === 'failed';
