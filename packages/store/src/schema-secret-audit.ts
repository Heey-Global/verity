import type { ColumnType } from 'kysely';

// The secret audit chain, part of `Database` in schema.ts.

/**
 * Append-only, hash-chained provenance trail for Brokered Secrets. `(project_id, sequence)` is the
 * per-project chain position; `event_json` is the canonical safe projection the `event_hash` is
 * computed over. No column holds a secret value — only ids, versioned refs, and hashes. `sequence`
 * is int4 (portable number read across pg/pglite); its ~2.1e9 ceiling per project is ample for
 * Phase 1 — the day a single project needs more audit events, migrate this column to bigint.
 */
interface SecretAuditEventsTable {
  project_id: string;
  sequence: number;
  kind: string;
  /** Null on the `gateway_*` kinds, which are keyed by `request_mac` instead. */
  request_hash: string | null;
  /** Keyed MAC over an MCP gateway call's canonical request (ADR 0014 D3). Denormalized
   *  out of `event_json` so reconciliation can find a call's records without reading the
   *  whole chain; null on every lifecycle kind and on a rejected malformed body. */
  request_mac: string | null;
  grant_id: string | null;
  job_id: string | null;
  approval_id: string | null;
  event_json: string;
  prev_hash: string;
  event_hash: string;
  recorded_at: ColumnType<Date, string, never>;
}

export interface SecretAuditDatabase {
  secret_audit_events: SecretAuditEventsTable;
}
