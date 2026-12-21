import { VerityApiError, type CodeReviewReceipt, type VerityClient } from '@verity/mobile';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CodeReviewDecisionCard } from '../components/session/CodeReviewDecisionCard';
import { useFocusedSessionRead } from './useFocusedSessionRead';

/**
 * The Server's newest code review of the session's branch (docs/code-review-receipts.md),
 * read while the session is focused and again whenever the Server says it changed —
 * null before the session's first review, or on a server that does not review — and
 * the card for a person with Code to decide one that waits for them.
 */
export function useCodeReview(
  client: VerityClient,
  sessionId: string,
  projectId: string | null | undefined,
  enabled: boolean,
  canDecide: boolean,
) {
  const [review, setReview] = useState<CodeReviewReceipt | null>(null);
  // Bumped by every decision: a read that started before it is older than its answer.
  const decisions = useRef(0);
  useEffect(() => setReview(null), [client, sessionId]);
  const read = useCallback(
    async (signal: AbortSignal) => {
      const started = decisions.current;
      const current = () => !signal.aborted && decisions.current === started;
      try {
        const next = await client.codeReviews.read(sessionId, signal);
        if (current()) setReview(next);
      } catch (error) {
        // An older server has no review route: no review to show. Any other failure keeps
        // what was shown, so a dropped read never hides a review waiting for the person.
        if (current() && error instanceof VerityApiError && error.status === 404) setReview(null);
      }
    },
    [client, sessionId],
  );
  const decided = useCallback((next: CodeReviewReceipt | null) => {
    decisions.current += 1;
    // A decision this build cannot read leaves the receipt for the next read to replace.
    if (next) setReview(next);
  }, []);
  useFocusedSessionRead(client, sessionId, 'code-review', enabled, read);
  const card = canDecide ? (
    <CodeReviewDecisionCard
      // A new receipt starts without the last one's error.
      key={review?.id}
      client={client}
      sessionId={sessionId}
      projectId={projectId ?? undefined}
      review={review}
      onDecided={decided}
    />
  ) : null;
  return { review, card };
}
