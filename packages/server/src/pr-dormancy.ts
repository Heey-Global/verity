import type { SessionRecord } from '@verity/store';

/** How long a session must have been quiet before the sweep reads its pull
 * requests only every {@link DORMANT_READ_MS} (see `session-pr-cache.ts`). */
export const DORMANT_AFTER_MS = 2 * 24 * 60 * 60_000;

/**
 * Which sessions the background sweep may read seldom.
 *
 * The sweep and the pull-request-ready monitor read every session's pull
 * request every few minutes, most of them sessions nobody has touched for
 * days. A session is dormant once its log has had no event for
 * {@link DORMANT_AFTER_MS} and no device has it open. Activity is read once per
 * sweep for all sessions, from the store's constant-size per-session counters;
 * a session not read yet, or one without events, counts as active.
 */
export function createPrDormancy(options: {
  lastActivity(sessionIds: readonly string[]): Promise<Map<string, number | null>>;
  isOpen(sessionId: string): boolean;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  let lastActivity = new Map<string, number | null>();
  return {
    /** Re-read the activity of `sessions`, once per sweep. */
    async refresh(sessions: readonly SessionRecord[]): Promise<void> {
      lastActivity = await options.lastActivity(sessions.map((session) => session.sessionId));
    },
    isDormant(session: SessionRecord): boolean {
      if (options.isOpen(session.sessionId)) return false;
      const at = lastActivity.get(session.sessionId);
      return typeof at === 'number' && now() - at >= DORMANT_AFTER_MS;
    },
  };
}
