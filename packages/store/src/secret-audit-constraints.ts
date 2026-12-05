import { sql, type Kysely } from 'kysely';

/** Lifecycle kinds that carry neither a request hash nor a gateway call. */
export type SecretAuditRecordKind = 'secret_used' | 'secret_changed';

/**
 * Installs the kinds `secret_audit_events` admits. The gateway kinds and `recordKinds`
 * carry no request hash; every other kind needs one. Each migration that adds a kind
 * passes the full list, and its `down` the list before it.
 */
export async function installSecretAuditEventConstraints(
  db: Kysely<unknown>,
  recordKinds: readonly SecretAuditRecordKind[],
): Promise<void> {
  const gatewayKinds = sql`'gateway_call_received', 'gateway_call_served', 'gateway_call_rejected'`;
  const withoutRequestHash =
    recordKinds.length === 0
      ? gatewayKinds
      : sql`${gatewayKinds}, ${sql.join(recordKinds.map((kind) => sql.lit(kind)))}`;
  await sql`alter table secret_audit_events
    drop constraint secret_audit_events_kind_check,
    drop constraint secret_audit_events_identifier_check,
    add constraint secret_audit_events_kind_check check (kind in (
      'approval_approved', 'approval_denied', 'grant_issued', 'grant_redeemed',
      'grant_redemption_refused', 'job_succeeded', 'job_failed', 'job_cancelled',
      'cleanup_complete', 'cleanup_attention', ${withoutRequestHash}
    )),
    add constraint secret_audit_events_identifier_check check (
      (kind in (${withoutRequestHash})) = (request_hash is null)
      and not (request_hash is not null and request_mac is not null)
      and (kind not in ('gateway_call_received', 'gateway_call_served') or request_mac is not null)
    )`.execute(db);
}

/** Events of `kind` exist, so removing the kind would break the chains they are part of. */
export async function secretAuditKindRecorded(
  db: Kysely<unknown>,
  kind: SecretAuditRecordKind,
): Promise<boolean> {
  const recorded = await sql<{ count: string | number | bigint }>`select count(*) as count
    from secret_audit_events where kind = ${kind}`.execute(db);
  return Number(recorded.rows[0]?.count ?? 0) > 0;
}
