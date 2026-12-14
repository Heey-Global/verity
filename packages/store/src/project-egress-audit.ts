import type { Transaction } from 'kysely';
import type { EgressPolicy, EgressTarget } from './project-egress.js';
import type { Database } from './schema.js';

export type ProjectEgressAuditChange = { userId: string | null; recordedAt: number } & (
  | {
      kind: 'requested' | 'allowed' | 'denied' | 'revoked' | 'expired';
      target: EgressTarget;
      expiresAt?: number | null;
      duration?: 'for_now';
    }
  | { kind: 'host_blocked' | 'host_unblocked' | 'lookup_blocked'; target: { host: string } }
);

export type ProjectEgressAuditWriter = (
  tx: Transaction<Database>,
  projectId: string,
  changes: readonly ProjectEgressAuditChange[],
) => Promise<void>;

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const hostName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 253;

/** The host-owned queue must never assert a human decision or actor. Entries are rebuilt
 *  from checked fields: one malformed entry must not refuse every later policy write,
 *  session deletion and move included, because the audit schema rejects it. */
export function projectEgressHostAuditChanges(
  changes: readonly ProjectEgressAuditChange[],
): ProjectEgressAuditChange[] {
  return changes.flatMap((change): ProjectEgressAuditChange[] => {
    const { kind, recordedAt, target } = change as Partial<ProjectEgressAuditChange>;
    if (change.userId !== null || !finite(recordedAt) || typeof target !== 'object' || !target)
      return [];
    if (!hostName(target.host)) return [];
    if (kind === 'lookup_blocked')
      return [{ userId: null, recordedAt, kind, target: { host: target.host } }];
    if (kind !== 'requested' && kind !== 'expired') return [];
    const { protocol, port } = target as Partial<EgressTarget>;
    if ((protocol !== 'tcp' && protocol !== 'udp') || !Number.isInteger(port)) return [];
    const expiresAt = (change as { expiresAt?: unknown }).expiresAt;
    return [
      {
        userId: null,
        recordedAt,
        kind,
        target: { host: target.host, protocol, port: port! },
        ...(expiresAt === null || finite(expiresAt) ? { expiresAt } : {}),
      },
    ];
  });
}

export function projectEgressAuditChanges(
  before: EgressPolicy,
  after: EgressPolicy,
  userId: string | undefined,
  now: number,
): ProjectEgressAuditChange[] {
  const events: ProjectEgressAuditChange[] = [];
  const actor = { userId: userId ?? null, recordedAt: now };
  for (const [key, request] of Object.entries(after.requests)) {
    const previous = before.requests[key];
    if (request.status === 'pending' && request.id !== previous?.id) {
      // The trusted host only creates these requests after refusing a DNS lookup.
      if (userId === undefined)
        events.push({ ...actor, kind: 'lookup_blocked', target: { host: request.target.host } });
      events.push({ ...actor, kind: 'requested', target: request.target });
    }
    if (request.status === 'denied' && previous?.status === 'pending')
      events.push({ ...actor, kind: 'denied', target: request.target });
  }
  const previousGrants = new Map(before.grants.map((grant) => [grant.id, grant]));
  const nextGrants = new Map(after.grants.map((grant) => [grant.id, grant]));
  for (const [id, grant] of nextGrants) {
    if (!previousGrants.has(id))
      events.push({
        ...actor,
        kind: 'allowed',
        target: grant.target,
        ...(grant.lifetime
          ? { duration: 'for_now', expiresAt: null }
          : { expiresAt: grant.expiresAt }),
      });
  }
  for (const [id, grant] of previousGrants) {
    if (grant.revokedAt !== undefined || grant.expiredAt !== undefined) continue;
    const updated = nextGrants.get(id);
    const expiredAt =
      grant.lifetime === undefined
        ? grant.expiresAt !== null && grant.expiresAt <= now
          ? grant.expiresAt
          : undefined
        : updated?.expiredAt;
    if (expiredAt !== undefined) {
      events.push({
        userId: null,
        recordedAt: expiredAt,
        kind: 'expired',
        target: grant.target,
        expiresAt: expiredAt,
      });
    } else if (nextGrants.get(id)?.revokedAt !== undefined || !nextGrants.has(id)) {
      events.push({ ...actor, kind: 'revoked', target: grant.target });
    }
  }
  const blockedBefore = before.blockedHosts ?? {};
  const blockedAfter = after.blockedHosts ?? {};
  for (const host of Object.keys(blockedAfter))
    if (!Object.hasOwn(blockedBefore, host))
      events.push({ ...actor, kind: 'host_blocked', target: { host } });
  for (const host of Object.keys(blockedBefore))
    if (!Object.hasOwn(blockedAfter, host))
      events.push({ ...actor, kind: 'host_unblocked', target: { host } });
  return events;
}
