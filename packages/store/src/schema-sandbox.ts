import type { JSONColumnType } from 'kysely';
import type { PendingSandboxUpdateRecord } from './pending-sandbox-updates.js';
import type { SandboxUpdateState } from './sandbox-update-state.js';

interface SandboxUpdateStateTable {
  project_id: string;
  value: JSONColumnType<SandboxUpdateState>;
}

interface PendingSandboxUpdatesTable {
  project_id: string;
  value: JSONColumnType<PendingSandboxUpdateRecord>;
}

export interface SandboxDatabase {
  pending_sandbox_updates: PendingSandboxUpdatesTable;
  sandbox_update_state: SandboxUpdateStateTable;
}

export interface SandboxRepairIntentsTable {
  project_id: string;
  version: number;
  attempt_id: string;
  status: string;
  source_generation: string | null;
  target_image_ref: string | null;
  failures: number;
  retry_at: Date;
  storage_refused: boolean;
  return_to_sleep: boolean;
  sleeping_since: Date | null;
  sleep_fingerprint: string | null;
  last_failure_at: Date;
  last_failure_message: string;
}
