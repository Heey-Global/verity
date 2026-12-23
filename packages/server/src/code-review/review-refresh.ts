import type { SessionRecord } from '@verity/store';

/**
 * After a receipt of the session changed, the app reads the review lock's verdict
 * again (`reviewHead`), so Merge returns once a review passes. The branches route
 * decorates its rows when read, so it is always re-read; the cached status of the
 * session's pull request is replaced only when there is one.
 */
export function refreshReviewHeads(deps: {
  getSession: (sessionId: string) => Promise<SessionRecord | undefined>;
  invalidate: (path: string) => void;
  /** Marks the session's cached status stale; false when nothing was cached. */
  invalidateStatus: (session: SessionRecord) => boolean;
  /** Reads the session's status again, announcing a change live. */
  readStatus: (session: SessionRecord) => Promise<unknown>;
}): (sessionId: string) => Promise<void> {
  return async (sessionId) => {
    const session = await deps.getSession(sessionId);
    if (session === undefined) return;
    deps.invalidate(`/sessions/${encodeURIComponent(sessionId)}/branches`);
    if (!deps.invalidateStatus(session)) return;
    await deps.readStatus(session);
  };
}
