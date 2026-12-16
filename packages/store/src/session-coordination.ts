import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

export type SessionCoordinationPhase = 'reserved' | 'created' | 'linked' | 'delivered';
export interface SessionCoordinationReceipt {
  phase: SessionCoordinationPhase;
  result?: Record<string, unknown>;
}
export interface SessionCoordinationEntry {
  sourceSessionId: string;
  targetSessionId: string;
  phase: SessionCoordinationPhase;
  /** The request started the target session: a handover rather than a question. */
  createdSession: boolean;
  linkedAt: Date | null;
}
const phases: SessionCoordinationPhase[] = ['reserved', 'created', 'linked', 'delivered'];

/** Keeps retries attached to one exact request, even when its target was deleted. */
export class SessionCoordinationStore {
  constructor(private readonly db: Kysely<Database>) {}

  async claim(
    sourceSessionId: string,
    requestId: string,
    fingerprint: string,
    targetSessionId: string,
    startModel?: string,
  ): Promise<SessionCoordinationReceipt> {
    // The first approved attempt owns the model until creation. A later turn
    // retrying a provisioning failure must not silently change the provider.
    const reservation = startModel ? JSON.stringify({ startModel }) : null;
    await sql`insert into session_coordination_requests
      (source_session_id, request_id, fingerprint, target_session_id, result)
      values (${sourceSessionId}, ${requestId}, ${fingerprint}, ${targetSessionId}, ${reservation}::jsonb)
      on conflict (source_session_id, request_id) do nothing`.execute(this.db);
    const { rows } = await sql<{
      fingerprint: string;
      target_session_id: string;
      phase: SessionCoordinationPhase;
      result: Record<string, unknown> | null;
    }>`select fingerprint, target_session_id, phase, result from session_coordination_requests
      where source_session_id = ${sourceSessionId} and request_id = ${requestId}`.execute(this.db);
    const row = rows[0];
    if (!row) throw new Error('Session coordination source is unavailable');
    if (row.fingerprint !== fingerprint || row.target_session_id !== targetSessionId)
      throw new Error('Session coordination requestId was already used for a different request');
    return { phase: row.phase, ...(row.result === null ? {} : { result: row.result }) };
  }

  /** Locks the recovery receipt before a link can be created or reused. */
  async beginLink(
    sourceSessionId: string,
    requestId: string,
    targetSessionId: string,
  ): Promise<boolean> {
    const { rows } = await sql<{ target_session_id: string; phase: SessionCoordinationPhase }>`
      select target_session_id, phase from session_coordination_requests
      where source_session_id = ${sourceSessionId} and request_id = ${requestId}
      for update`.execute(this.db);
    const receipt = rows[0];
    if (!receipt || receipt.target_session_id !== targetSessionId)
      throw new Error('Session coordination request is unavailable');
    if (receipt.phase === 'linked' || receipt.phase === 'delivered') {
      const [left, right] = [sourceSessionId, targetSessionId].sort();
      const existing = await sql`select 1 from session_links
        where session_a = ${left} and session_b = ${right}`.execute(this.db);
      if (!existing.rows.length) throw new Error('Session link was revoked');
      return false;
    }
    return true;
  }

  async update(
    sourceSessionId: string,
    requestId: string,
    receipt: SessionCoordinationReceipt,
  ): Promise<void> {
    const preceding = phases.slice(0, phases.indexOf(receipt.phase) + 1);
    const result = await sql`update session_coordination_requests
      set phase = ${receipt.phase},
        result = ${receipt.result === undefined ? sql`result` : sql`${JSON.stringify(receipt.result)}::jsonb`}
      where source_session_id = ${sourceSessionId} and request_id = ${requestId}
      and phase in (${sql.join(preceding.map((phase) => sql`${phase}`))})`.execute(this.db);
    if (result.numAffectedRows === 0n) {
      const found = await sql`select 1 from session_coordination_requests
        where source_session_id = ${sourceSessionId} and request_id = ${requestId}`.execute(
        this.db,
      );
      if (found.rows.length === 0) throw new Error('Session coordination request is unavailable');
    }
  }

  /**
   * The coordination requests a session made or received, with the moment their
   * link was created. A revoked or never-created link leaves `linkedAt` null.
   */
  async listForSession(sessionId: string): Promise<SessionCoordinationEntry[]> {
    const { rows } = await sql<{
      source_session_id: string;
      target_session_id: string;
      phase: SessionCoordinationPhase;
      result: Record<string, unknown> | null;
      linked_at: Date | null;
    }>`select r.source_session_id, r.target_session_id, r.phase, r.result, l.created_at as linked_at
      from session_coordination_requests r
      left join session_links l
        on (l.session_a = r.source_session_id and l.session_b = r.target_session_id)
        or (l.session_a = r.target_session_id and l.session_b = r.source_session_id)
      where r.source_session_id = ${sessionId} or r.target_session_id = ${sessionId}
      order by l.created_at desc nulls last
      limit 200`.execute(this.db);
    return rows.map((row) => ({
      sourceSessionId: row.source_session_id,
      targetSessionId: row.target_session_id,
      phase: row.phase,
      createdSession: row.result?.created === true,
      linkedAt: row.linked_at,
    }));
  }
}
