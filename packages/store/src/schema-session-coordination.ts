import type { Generated, JSONColumnType } from 'kysely';
import type { SessionCoordinationPhase } from './session-coordination.js';

interface SessionCoordinationRequestsTable {
  source_session_id: string;
  request_id: string;
  fingerprint: string;
  target_session_id: string;
  phase: Generated<SessionCoordinationPhase>;
  result: JSONColumnType<Record<string, unknown> | null>;
}

interface CheckoutReservationsTable {
  worktree: string;
  session_id: string;
  project_id: string | null;
  created_at: Generated<Date>;
}

interface CheckoutAlertsTable {
  kind: string;
  state: JSONColumnType<Record<string, unknown>>;
}

export interface SessionCoordinationDatabase {
  checkout_alerts: CheckoutAlertsTable;
  checkout_reservations: CheckoutReservationsTable;
  session_coordination_requests: SessionCoordinationRequestsTable;
}
