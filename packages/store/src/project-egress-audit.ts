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

/** The host-owned queue must never assert a human decision or actor. */
export function projectEgressHostAuditChanges(
  changes: readonly ProjectEgressAuditChange[],
): ProjectEgressAuditChange[] {
  return changes
    .filter(
      ({ userId, kind }) =>
        userId === null &&
        (kind === 'requested' || kind === 'lookup_blocked' || kind === 'expired'),
    )
    .map((change) => ({ ...change, userId: null }));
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
