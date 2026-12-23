import { DOCKER_READ_OPERATIONS, dockerToolRequestSchema } from './docker-tool-request.js';

/**
 * "Allow for this session" on a `verity_docker` card (ADR 0006 Amendment 2): a person's
 * allowance for one session. It covers only that person's turns, only in that session.
 * Answered on a read card, it covers every operation in `DOCKER_READ_OPERATIONS`; answered
 * on a change card, it covers only that exact change again — the same operation on the
 * same container with the same parameters. Any other change keeps its card.
 *
 * Held in memory on purpose. A restarted Server forgets every allowance and asks again,
 * which fails closed. An allowance outlives its session only in memory, where no turn of
 * that session can use it any more.
 */
export interface DockerSessionGrants {
  /**
   * Note a pending card that may be answered for the session. Returns the withdrawal, to
   * call once the card is answered or abandoned.
   */
  offer(sessionId: string, toolUseId: string, toolName: string, request: unknown): () => void;
  /** What this pending card's session answer allows; read before the decision settles it. */
  offered(sessionId: string, toolUseId: string): string | undefined;
  /** Record the allowance of the person who answered a noted card. */
  grant(sessionId: string, userId: string, allowance: string): void;
  /** Whether a call needs no card: covered by an allowance of the turn's person here. */
  covers(sessionId: string, userId: string | undefined, request: unknown): boolean;
}

/** True only for a well-formed request of an operation listed as reading. */
export function isDockerReadRequest(request: unknown): boolean {
  return dockerAllowance(request) === READS;
}

const READS = 'reads';

/** The allowance a request needs: all reads, or this one change; none if malformed. */
function dockerAllowance(request: unknown): string | undefined {
  const parsed = dockerToolRequestSchema.safeParse(request);
  if (!parsed.success) return undefined;
  if (DOCKER_READ_OPERATIONS.has(parsed.data.operation)) return READS;
  return `change:${canonical(parsed.data)}`;
}

/** Key order must not make the same change look like another one. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

export function createDockerSessionGrants(): DockerSessionGrants {
  // session → person → allowances
  const allowed = new Map<string, Map<string, Set<string>>>();
  // session → card → allowance
  const pending = new Map<string, Map<string, string>>();
  return {
    offer(sessionId, toolUseId, toolName, request) {
      const allowance = toolName === 'verity_docker' ? dockerAllowance(request) : undefined;
      if (allowance === undefined) return () => undefined;
      const cards = pending.get(sessionId) ?? new Map<string, string>();
      cards.set(toolUseId, allowance);
      pending.set(sessionId, cards);
      return () => {
        cards.delete(toolUseId);
        if (cards.size === 0 && pending.get(sessionId) === cards) pending.delete(sessionId);
      };
    },
    offered: (sessionId, toolUseId) => pending.get(sessionId)?.get(toolUseId),
    grant(sessionId, userId, allowance) {
      const people = allowed.get(sessionId) ?? new Map<string, Set<string>>();
      const set = people.get(userId) ?? new Set<string>();
      set.add(allowance);
      people.set(userId, set);
      allowed.set(sessionId, people);
    },
    covers(sessionId, userId, request) {
      if (userId === undefined) return false;
      const allowance = dockerAllowance(request);
      return (
        allowance !== undefined && allowed.get(sessionId)?.get(userId)?.has(allowance) === true
      );
    },
  };
}
