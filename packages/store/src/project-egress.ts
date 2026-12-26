import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from './schema.js';
import {
  projectEgressAuditChanges,
  projectEgressHostAuditChanges,
  type ProjectEgressAuditChange,
  type ProjectEgressAuditWriter,
} from './project-egress-audit.js';

type StoredPolicy = EgressPolicy & { auditOutbox?: ProjectEgressAuditChange[] };
const MAX_AUDIT_OUTBOX = 10_000;

export interface EgressTarget {
  host: string;
  protocol: 'tcp' | 'udp';
  port: number;
}
export class ProjectEgressError extends Error {
  constructor(readonly code: 'invalid' | 'forbidden' | 'stale' | 'missing' | 'capacity') {
    super(code);
  }
}
/** Only a destination, never a URL, payload, wildcard or caller-supplied scope. */
export function canonicalEgressTarget(target: EgressTarget): EgressTarget {
  if (
    !target ||
    typeof target.host !== 'string' ||
    !['tcp', 'udp'].includes(target.protocol) ||
    !Number.isInteger(target.port) ||
    target.port < 1 ||
    target.port > 65535
  )
    throw new ProjectEgressError('invalid');
  let host = target.host;
  if (!host || host !== host.trim() || /[\s/@?#%\\]/u.test(host))
    throw new ProjectEgressError('invalid');
  if (isIP(host) === 6) host = new URL(`http://[${host}]/`).hostname.slice(1, -1);
  else if (isIP(host) !== 4) {
    host = domainToASCII(host).toLowerCase().replace(/\.$/u, '');
    if (
      host.length > 253 ||
      !host.includes('.') ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(host)
    )
      throw new ProjectEgressError('invalid');
  }
  return { host, protocol: target.protocol, port: target.port };
}
export const egressTargetKey = (target: EgressTarget): string =>
  JSON.stringify(canonicalEgressTarget(target));
export interface EgressRequest {
  id: string;
  target: EgressTarget;
  revision: number;
  requestedBy: string[];
  createdAt: number;
  /** Unanswered requests have no deadline; grant expiry starts at approval. */
  expiresAt: number | null;
  status: 'pending' | 'allowed' | 'denied';
  decidedBy?: string;
  decidedAt?: number;
  sandboxGeneration?: string;
  temporary?: boolean;
  /** Answered with "Allow once"; an expiry alone may come from an older pending deadline. */
  once?: boolean;
}
export interface EgressGrant {
  id: string;
  target: EgressTarget;
  approvedBy: string;
  approvedAt: number;
  expiresAt: number | null;
  revokedAt?: number;
  expiredAt?: number;
  lifetime?: { sessionId: string; sandboxGeneration: string };
}
export interface EgressPolicy {
  revision: number;
  requests: Record<string, EgressRequest>;
  grants: EgressGrant[];
  blockedHosts?: Record<string, { blockedBy: string; blockedAt: number }>;
}
export function egressGrantCovers(
  policy: EgressPolicy,
  target: EgressTarget,
  now: number,
  sandboxGeneration?: string,
): boolean {
  if (policy.blockedHosts?.[canonicalEgressTarget(target).host]) return false;
  const key = egressTargetKey(target);
  return policy.grants.some(
    (g) =>
      g.revokedAt === undefined &&
      g.expiredAt === undefined &&
      (g.lifetime === undefined
        ? g.expiresAt === null || g.expiresAt > now
        : g.lifetime.sandboxGeneration === sandboxGeneration) &&
      egressTargetKey(g.target) === key,
  );
}
/** "Allow once": admission works on names and corridors, not single connections, so one
 *  use is the time the waiting step needs to connect. */
export const EGRESS_ONCE_MS = 5 * 60_000;
const emptyPolicy = (): EgressPolicy => ({ revision: 0, requests: {}, grants: [] });

/** Draft policy only: persistence does not enable network enforcement. */
/** `requestedBy` entry for a request the host recorded from a Sandbox DNS lookup. */
const SANDBOX_REQUESTER = 'sandbox';

export class ProjectEgressStore {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly now = Date.now,
  ) {}

  private auditWriter?: ProjectEgressAuditWriter;

  setAuditWriter(writer: ProjectEgressAuditWriter): void {
    this.auditWriter = writer;
  }

  /** The host database role can write only this policy table. Move queued changes
   * into the audit trail under the same row lock as a policy mutation. */
  async flushAuditOutbox(projectId?: string, txn?: Transaction<Database>): Promise<void> {
    const writer = this.auditWriter;
    if (!writer) return;
    const flush = async (tx: Transaction<Database>) => {
      let pending = tx
        .selectFrom('project_egress_policy')
        .select(['project_id', 'state'])
        .where(sql<boolean>`state ? 'auditOutbox'`);
      if (projectId !== undefined) pending = pending.where('project_id', '=', projectId);
      const rows = await pending.orderBy('project_id').limit(50).forUpdate().skipLocked().execute();
      for (const row of rows) {
        const { auditOutbox, ...state } = row.state as StoredPolicy;
        const changes = projectEgressHostAuditChanges(auditOutbox ?? []);
        if (changes.length) await writer(tx, row.project_id, changes);
        await tx
          .updateTable('project_egress_policy')
          .set({ state })
          .where('project_id', '=', row.project_id)
          .execute();
      }
    };
    if (txn) await flush(txn);
    else await this.db.transaction().execute(flush);
  }

  async withReadAccess<T>(
    projectId: string,
    userId: string,
    read: (tx: Transaction<Database>) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction().execute(async (tx) => {
      await this.authorized(tx, projectId, userId, 'read');
      return read(tx);
    });
  }

  private async authorized(
    tx: Transaction<Database>,
    projectId: string,
    userId: string,
    permission: 'read' | 'execute' | 'manage',
  ): Promise<void> {
    const row = await tx
      .selectFrom('project_memberships as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .innerJoin('projects as p', 'p.id', 'm.project_id')
      .select([
        'm.can_read',
        'm.can_execute',
        'm.can_manage',
        'u.status',
        'u.role',
        'p.kind',
        'p.created_by_user_id',
      ])
      .where('m.project_id', '=', projectId)
      .where('m.user_id', '=', userId)
      .forUpdate()
      .executeTakeFirst();
    if (
      !row ||
      row.status !== 'active' ||
      !row[`can_${permission}`] ||
      (row.kind === 'control_plane' &&
        (row.role !== 'administrator' || row.created_by_user_id !== userId))
    )
      throw new ProjectEgressError('forbidden');
  }

  /** `userId` undefined is the trusted host service: grants are project settings whose
   * rights were checked when they were decided, so the host borrows no user's authority. */
  private async access<T>(
    projectId: string,
    userId: string | undefined,
    permission: 'read' | 'execute' | 'manage',
    operation: (state: EgressPolicy, now: number) => T,
    write = true,
    existingTransaction?: Transaction<Database>,
    precheck?: (tx: Transaction<Database>) => Promise<void>,
  ): Promise<T> {
    const apply = async (tx: Transaction<Database>): Promise<T> => {
      // Membership/user/project locks also serialize permission revocation with decisions.
      if (userId !== undefined) await this.authorized(tx, projectId, userId, permission);
      await precheck?.(tx);
      await sql`insert into project_egress_policy(project_id, state) values (${projectId}, ${JSON.stringify(emptyPolicy())}::jsonb) on conflict do nothing`.execute(
        tx,
      );
      const result = await sql<{
        state: StoredPolicy;
      }>`select state from project_egress_policy where project_id = ${projectId} for update`.execute(
        tx,
      );
      const { auditOutbox, ...state } = result.rows[0]!.state;
      const before = write ? structuredClone(state) : undefined;
      const now = this.now();
      // Retain unanswered cards created before approval deadlines were removed. Policy
      // revisions and live management rights still have to match before a decision.
      for (const request of Object.values(state.requests))
        if (request.status === 'pending') request.expiresAt = null;
      // Only live grants consume capacity; the current request retains its decision.
      if (write)
        state.grants = state.grants.filter(
          (grant) =>
            grant.revokedAt === undefined &&
            grant.expiredAt === undefined &&
            (grant.lifetime !== undefined || grant.expiresAt === null || grant.expiresAt > now),
        );
      const value = operation(state, now);
      if (before) {
        const changes = projectEgressAuditChanges(before, state, userId, now);
        const queued = projectEgressHostAuditChanges(auditOutbox ?? []);
        let stored: StoredPolicy = state;
        if (this.auditWriter) {
          const pending = [...queued, ...changes];
          if (pending.length) await this.auditWriter(tx, projectId, pending);
        } else {
          const pending = [...queued, ...projectEgressHostAuditChanges(changes)];
          // A full outbox refuses new decisions, never an expiry: session deletion, moves and
          // sandbox retirement end temporary rules here, and must not keep them alive.
          if (
            changes.some((change) => change.kind !== 'expired') &&
            pending.length > MAX_AUDIT_OUTBOX
          )
            throw new ProjectEgressError('capacity');
          if (pending.length) stored = { ...state, auditOutbox: pending };
        }
        await sql`update project_egress_policy set state = ${JSON.stringify(stored)}::jsonb where project_id = ${projectId}`.execute(
          tx,
        );
      }
      return value;
    };
    return existingTransaction ? apply(existingTransaction) : this.db.transaction().execute(apply);
  }
  read(projectId: string, userId: string): Promise<EgressPolicy> {
    return this.access(projectId, userId, 'read', (state) => state, false);
  }
  /** Trusted Server path: the current policies of several projects in one read, without
   * creating or locking rows. A project this Server does not know is absent. */
  async policies(projectIds: readonly string[]): Promise<ReadonlyMap<string, EgressPolicy>> {
    if (projectIds.length === 0) return new Map();
    const rows = await this.db
      .selectFrom('projects as p')
      .leftJoin('project_egress_policy as e', 'e.project_id', 'p.id')
      .select(['p.id', 'e.state'])
      .where('p.id', 'in', [...projectIds])
      .execute();
    return new Map(rows.map((row) => [row.id, row.state ?? emptyPolicy()]));
  }
  /** Trusted host admission path; never exposed to a user route. Call again
   * immediately before admission; this read never renews grants.
   */
  readForAdmission(projectId: string, expectedRevision?: number): Promise<EgressPolicy> {
    if (
      expectedRevision !== undefined &&
      (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    )
      throw new ProjectEgressError('invalid');
    return this.access(
      projectId,
      undefined,
      'execute',
      (state) => {
        if (expectedRevision !== undefined && state.revision !== expectedRevision)
          throw new ProjectEgressError('stale');
        return state;
      },
      false,
    );
  }
  request(
    projectId: string,
    userId: string,
    input: EgressTarget,
  ): Promise<EgressRequest | { covered: true }> {
    return this.fileRequest(projectId, userId, userId, input);
  }
  /** Trusted host path: a Sandbox asked for an ungranted name. Recorded as one pending
   * request of the project, attributed to the Sandbox rather than to any user. */
  requestFromSandbox(
    projectId: string,
    input: EgressTarget,
    sandboxGeneration?: string,
  ): Promise<EgressRequest | { covered: true }> {
    return this.fileRequest(projectId, undefined, SANDBOX_REQUESTER, input, sandboxGeneration);
  }
  private fileRequest(
    projectId: string,
    userId: string | undefined,
    requester: string,
    input: EgressTarget,
    sandboxGeneration?: string,
  ): Promise<EgressRequest | { covered: true }> {
    const target = canonicalEgressTarget(input),
      key = egressTargetKey(target);
    return this.access(projectId, userId, 'execute', (state, now) => {
      if (state.blockedHosts?.[target.host]) throw new ProjectEgressError('forbidden');
      if (egressGrantCovers(state, target, now, sandboxGeneration)) return { covered: true };
      const old = state.requests[key];
      // A card a person filed, or one from before generations were recorded, stays the same
      // card: it only learns the asking sandbox, so its reviewers and requesters are kept.
      if (
        sandboxGeneration !== undefined &&
        old?.status === 'pending' &&
        old.sandboxGeneration === undefined
      ) {
        old.sandboxGeneration = sandboxGeneration;
        if (!old.requestedBy.includes(requester) && old.requestedBy.length < 100)
          old.requestedBy.push(requester);
        return old;
      }
      // A one-time or session approval that no longer covers has ended and asks again; a
      // pending card from another sandbox generation is policy-stale. Denials and every
      // other existing decision keep their card until a manager reopens it.
      const replace =
        (old?.status === 'allowed' && old.once === true) ||
        (sandboxGeneration !== undefined &&
          ((old?.status === 'pending' && old.sandboxGeneration !== sandboxGeneration) ||
            (old?.status === 'allowed' && old.temporary === true)));
      if (old && !replace) {
        if (!old.requestedBy.includes(requester) && old.requestedBy.length < 100)
          old.requestedBy.push(requester);
        return old;
      }
      if (!old && Object.keys(state.requests).length >= 1000)
        throw new ProjectEgressError('capacity');
      const request: EgressRequest = {
        id: randomUUID(),
        target,
        revision: state.revision,
        requestedBy: [requester],
        createdAt: now,
        expiresAt: null,
        status: 'pending',
        ...(sandboxGeneration !== undefined ? { sandboxGeneration } : {}),
      };
      state.requests[key] = request;
      return request;
    });
  }
  decide(
    projectId: string,
    userId: string,
    requestId: string,
    revision: number,
    allow: boolean,
    /** `once` admits the target briefly; a session lasts until that session or sandbox ends. */
    duration?: 'always' | 'once' | { sessionId: string },
  ): Promise<EgressRequest> {
    const sessionId = typeof duration === 'object' ? duration.sessionId : undefined;
    return this.access(
      projectId,
      userId,
      'manage',
      (state, now) => {
        const request = Object.values(state.requests).find((r) => r.id === requestId);
        if (!request) throw new ProjectEgressError('missing');
        if (
          state.revision !== revision ||
          request.revision !== revision ||
          request.status !== 'pending'
        )
          throw new ProjectEgressError('stale');
        if (state.blockedHosts?.[request.target.host]) throw new ProjectEgressError('forbidden');
        const sandboxGeneration = request.sandboxGeneration;
        if (sessionId !== undefined && sandboxGeneration === undefined)
          throw new ProjectEgressError('stale');
        request.status = allow ? 'allowed' : 'denied';
        request.decidedBy = userId;
        request.decidedAt = now;
        if (allow) {
          if (state.grants.length >= 1000) throw new ProjectEgressError('capacity');
          const lifetime =
            sessionId !== undefined && sandboxGeneration !== undefined
              ? { sessionId, sandboxGeneration }
              : undefined;
          if (lifetime) request.temporary = true;
          const expiresAt = duration === 'once' ? now + EGRESS_ONCE_MS : now + 3_600_000;
          // Marks a one-time answer, so the next lookup after it lapses asks again.
          if (duration === 'once') {
            request.once = true;
            request.expiresAt = expiresAt;
          }
          state.grants.push({
            id: randomUUID(),
            target: request.target,
            approvedBy: userId,
            approvedAt: now,
            // Older admission hosts only understand absolute expiry and must fail closed.
            expiresAt: lifetime ? 0 : duration === 'always' ? null : expiresAt,
            ...(lifetime ? { lifetime } : {}),
          });
        }
        state.revision++;
        return request;
      },
      true,
      undefined,
      sessionId === undefined
        ? undefined
        : async (tx) => {
            // Deletion and moves lock the same session row before removing its authority.
            if (!allow) throw new ProjectEgressError('invalid');
            const session = await tx
              .selectFrom('sessions')
              .select('session_id')
              .where('session_id', '=', sessionId)
              .where('project_id', '=', projectId)
              .forUpdate()
              .executeTakeFirst();
            if (!session) throw new ProjectEgressError('stale');
          },
    );
  }
  /** End temporary rules in the same transaction that removes the owning session. */
  async expireSession(
    tx: Transaction<Database>,
    projectId: string,
    sessionId: string,
  ): Promise<void> {
    if (
      !(await tx
        .selectFrom('project_egress_policy')
        .select('project_id')
        .where('project_id', '=', projectId)
        .executeTakeFirst())
    )
      return;
    await this.access(
      projectId,
      undefined,
      'execute',
      (state, now) => {
        if (this.expireGrants(state, now, (lifetime) => lifetime.sessionId === sessionId))
          state.revision++;
      },
      true,
      tx,
    );
  }

  /** Called after the host acknowledges retirement of the exact old generation. */
  async expireSandbox(projectId: string, generation: string): Promise<void> {
    await this.access(projectId, undefined, 'execute', (state, now) => {
      let changed = this.expireGrants(
        state,
        now,
        (lifetime) => lifetime.sandboxGeneration === generation,
      );
      for (const request of Object.values(state.requests)) {
        if (request.sandboxGeneration !== generation) continue;
        delete request.sandboxGeneration;
        changed = true;
      }
      if (changed) state.revision++;
    });
  }

  private expireGrants(
    state: EgressPolicy,
    now: number,
    ends: (lifetime: NonNullable<EgressGrant['lifetime']>) => boolean,
  ): boolean {
    let expired = false;
    for (const grant of state.grants) {
      if (!grant.lifetime || !ends(grant.lifetime)) continue;
      grant.expiredAt = now;
      delete grant.lifetime;
      expired = true;
    }
    return expired;
  }

  reopen(
    projectId: string,
    userId: string,
    input: EgressTarget,
    revision: number,
  ): Promise<EgressRequest> {
    const target = canonicalEgressTarget(input),
      key = egressTargetKey(target);
    return this.access(projectId, userId, 'manage', (state, now) => {
      if (state.blockedHosts?.[target.host]) throw new ProjectEgressError('forbidden');
      if (state.revision !== revision) throw new ProjectEgressError('stale');
      const previous = state.requests[key];
      if (!previous) throw new ProjectEgressError('missing');
      const request: EgressRequest = {
        id: randomUUID(),
        target,
        revision: ++state.revision,
        requestedBy: [userId],
        createdAt: now,
        expiresAt: null,
        status: 'pending',
        ...(previous.sandboxGeneration !== undefined
          ? { sandboxGeneration: previous.sandboxGeneration }
          : {}),
      };
      state.requests[key] = request;
      return request;
    });
  }
  /** Explicit manager cleanup; denial suppression cannot be silently discarded. */
  removeRequest(
    projectId: string,
    userId: string,
    requestId: string,
    revision: number,
  ): Promise<void> {
    return this.access(projectId, userId, 'manage', (state) => {
      if (state.revision !== revision) throw new ProjectEgressError('stale');
      const entry = Object.entries(state.requests).find(([, request]) => request.id === requestId);
      if (!entry) throw new ProjectEgressError('missing');
      if (entry[1].status === 'denied') throw new ProjectEgressError('forbidden');
      delete state.requests[entry[0]];
      state.revision++;
    });
  }

  /** Explicit settings action, never the default approval-card lifetime. */
  setPermanent(
    projectId: string,
    userId: string,
    input: EgressTarget,
    revision: number,
  ): Promise<EgressGrant> {
    const target = canonicalEgressTarget(input);
    return this.access(projectId, userId, 'manage', (state, now) => {
      if (state.blockedHosts?.[target.host]) throw new ProjectEgressError('forbidden');
      if (state.revision !== revision) throw new ProjectEgressError('stale');
      const key = egressTargetKey(target);
      // Setting a rule answers the card that asks for the same target.
      const request = state.requests[key];
      const answered = request?.status === 'pending';
      if (answered) {
        request.status = 'allowed';
        request.decidedBy = userId;
        request.decidedAt = now;
      }
      // A second rule for one target would keep it open after the first is removed.
      const existing = state.grants.find(
        (grant) =>
          grant.revokedAt === undefined &&
          grant.expiredAt === undefined &&
          grant.lifetime === undefined &&
          grant.expiresAt === null &&
          egressTargetKey(grant.target) === key,
      );
      if (existing) {
        if (answered) state.revision++;
        return existing;
      }
      if (state.grants.length >= 1000) throw new ProjectEgressError('capacity');
      const grant: EgressGrant = {
        id: randomUUID(),
        target,
        approvedBy: userId,
        approvedAt: now,
        expiresAt: null,
      };
      state.grants.push(grant);
      state.revision++;
      return grant;
    });
  }

  setHostBlocked(
    projectId: string,
    userId: string,
    host: string,
    revision: number,
    blocked: boolean,
  ): Promise<void> {
    const canonical = canonicalEgressTarget({ host, protocol: 'tcp', port: 443 }).host;
    return this.access(projectId, userId, 'manage', (state, now) => {
      if (state.revision !== revision) throw new ProjectEgressError('stale');
      const hosts = (state.blockedHosts ??= {});
      if (Boolean(hosts[canonical]) === blocked) return;
      if (blocked) {
        if (Object.keys(hosts).length >= 1000) throw new ProjectEgressError('capacity');
        hosts[canonical] = { blockedBy: userId, blockedAt: now };
        for (const grant of state.grants) {
          if (grant.target.host === canonical) grant.revokedAt = now;
        }
        for (const [key, request] of Object.entries(state.requests)) {
          // A lifted host block permits a fresh request while preserving explicit port denials.
          if (request.target.host === canonical && request.status !== 'denied') {
            delete state.requests[key];
          }
        }
      } else {
        delete hosts[canonical];
      }
      state.revision++;
    });
  }

  revoke(projectId: string, userId: string, grantId: string, revision: number): Promise<void> {
    return this.access(projectId, userId, 'manage', (state, now) => {
      if (state.revision !== revision) throw new ProjectEgressError('stale');
      const grant = state.grants.find((g) => g.id === grantId);
      if (!grant) throw new ProjectEgressError('missing');
      grant.revokedAt = now;
      state.revision++;
    });
  }
}
