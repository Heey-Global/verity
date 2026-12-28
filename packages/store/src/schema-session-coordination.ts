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

interface CheckoutCleanupTable {
  id: 'global';
  mode: Generated<'off' | 'report' | 'remove'>;
  report: JSONColumnType<Record<string, unknown>> | null;
}

/** Recovery copies of automatically removed checkouts, relative to the clone root. */
interface CheckoutCopiesTable {
  clone: string;
  copy: string;
  project_id: string;
  kind: 'checkout' | 'leftover';
  created_at: Generated<Date>;
  delete_after: Date;
}

export interface SessionCoordinationDatabase {
  checkout_cleanup: CheckoutCleanupTable;
  checkout_copies: CheckoutCopiesTable;
  checkout_alerts: CheckoutAlertsTable;
  checkout_reservations: CheckoutReservationsTable;
  session_coordination_requests: SessionCoordinationRequestsTable;
}
