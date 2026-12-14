import { DOCKER_READ_OPERATIONS, dockerToolRequestSchema } from './docker-tool-request.js';

/**
 * "Allow read-only Docker this session" (ADR 0006 Amendment 2): a person's allowance for the
 * read operations of `verity_docker`, for one session. It covers only that person's turns,
 * only in that session, and only operations in `DOCKER_READ_OPERATIONS`; every change keeps
 * its card.
 *
 * Held in memory on purpose. A restarted Server forgets every allowance and asks again,
 * which fails closed. An allowance outlives its session only in memory, where no turn of
 * that session can use it any more.
 */
export interface DockerSessionGrants {
  /**
   * Note a pending card that may be answered with the session allowance. Only read requests
   * are noted. Returns the withdrawal, to call once the card is answered or abandoned.
   */
  offer(sessionId: string, toolUseId: string, toolName: string, request: unknown): () => void;
  /** Whether this pending card was noted; read before the decision settles the card. */
  offered(sessionId: string, toolUseId: string): boolean;
  /** Record the allowance of the person who answered a noted card. */
  grant(sessionId: string, userId: string): void;
  /** Whether a call needs no card: a read, in a turn of a person who allowed reads here. */
  covers(sessionId: string, userId: string | undefined, request: unknown): boolean;
}

/** True only for a well-formed request of an operation listed as reading. */
export function isDockerReadRequest(request: unknown): boolean {
  const parsed = dockerToolRequestSchema.safeParse(request);
  return parsed.success && DOCKER_READ_OPERATIONS.has(parsed.data.operation);
}

export function createDockerSessionGrants(): DockerSessionGrants {
  const allowed = new Map<string, Set<string>>();
  const pending = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string, value: string) => {
    const set = map.get(key) ?? new Set<string>();
    set.add(value);
    map.set(key, set);
  };
  return {
    offer(sessionId, toolUseId, toolName, request) {
      if (toolName !== 'verity_docker' || !isDockerReadRequest(request)) return () => undefined;
      add(pending, sessionId, toolUseId);
      return () => {
        const set = pending.get(sessionId);
        set?.delete(toolUseId);
        if (set?.size === 0) pending.delete(sessionId);
      };
    },
    offered: (sessionId, toolUseId) => pending.get(sessionId)?.has(toolUseId) === true,
    grant(sessionId, userId) {
      add(allowed, sessionId, userId);
    },
    covers(sessionId, userId, request) {
      return (
        userId !== undefined &&
        allowed.get(sessionId)?.has(userId) === true &&
        isDockerReadRequest(request)
      );
    },
  };
}
