// Cap on remembered `clientReplyId`s per session (ADR 0008 idempotency). A single
// operator sends few quick replies per session; this only bounds a long-lived
// server's memory, evicting the oldest ids FIFO once exceeded.
const MAX_SEEN_REPLIES_PER_SESSION = 64;

export class ConductorReplyDispatches {
  // Idempotency memo for `clientReplyId`-keyed dispatches (ADR 0008): session id →
  // (clientReplyId → the in-flight-or-settled dispatch promise). A replay returns
  // the SAME promise, so it never launches a second turn and mirrors the original
  // `{ queued }`. A rejected dispatch is evicted (see {@link dispatch}) so
  // a genuine retry can run; successes stay so a late re-flush is a no-op. Bounded
  // per session by {@link MAX_SEEN_REPLIES_PER_SESSION} — process-local, so a
  // restart at worst re-runs a mid-flight reply (still ordered by the durable queue).
  private readonly seenReplies = new Map<
    string,
    Map<string, Promise<{ queued: boolean; accepted?: boolean }>>
  >();

  /** Memoize a `clientReplyId`-keyed dispatch so a replayed quick reply returns the
   * original result without launching a second turn (ADR 0008). See
   * {@link seenReplies}. */
  dispatch(
    sessionId: string,
    clientReplyId: string,
    run: () => Promise<{ queued: boolean; accepted?: boolean }>,
  ): Promise<{ queued: boolean; accepted?: boolean }> {
    let replies = this.seenReplies.get(sessionId);
    if (replies === undefined) {
      replies = new Map();
      this.seenReplies.set(sessionId, replies);
    }
    const existing = replies.get(clientReplyId);
    if (existing !== undefined) return existing;

    const pending = run();
    replies.set(clientReplyId, pending);
    // A rejected dispatch (queue full, transient error) never started a durable
    // turn, so forget it and let a real retry through; a resolved one stays memoized
    // so a background-suspended client's re-flush is a no-op returning the prior
    // `{ queued }`.
    void pending.catch(() => {
      if (replies.get(clientReplyId) === pending) replies.delete(clientReplyId);
    });
    // Map iteration is insertion-ordered, so the first key is the oldest.
    while (replies.size > MAX_SEEN_REPLIES_PER_SESSION) {
      const oldest = replies.keys().next().value;
      if (oldest === undefined) break;
      replies.delete(oldest);
    }
    return pending;
  }
}
