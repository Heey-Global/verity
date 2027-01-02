import type { ColumnType, Generated } from 'kysely';

// What a session's agent showed the user, and the local shares that serve it.
// Part of `Database` in schema.ts.

interface SessionPreviewsTable {
  id: string;
  session_id: string;
  name: string;
  /** `helper` names a server another preview depends on; it is never shown. */
  kind: 'page' | 'folder' | 'website' | 'api' | 'helper';
  /** The HTML file or folder, relative to the session worktree. */
  path: string | null;
  server_id: string | null;
  start_page: Generated<string>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** When something was last opened on its local address, kept across Server restarts. */
interface PreviewUsageTable {
  target: string;
  session_id: string;
  last_used_at: ColumnType<Date, string, string>;
}

/** Web servers an agent was reminded of once, so it is never reminded again. */
interface PreviewRemindersTable {
  session_id: string;
  server_key: string;
  reminded_at: Generated<Date>;
}

/** Durable local share intent; connector credentials are encrypted by EventStore. */
interface LocalPreviewSharesTable {
  id: string;
  project_id: string;
  session_id: string;
  managed_instance_id: string | null;
  network_port: number;
  url: string;
  target_port: number | null;
  static_path: string | null;
  connector_secret: string;
  state: 'active' | 'revoking';
  expires_at: ColumnType<Date, string, never>;
}

export interface SessionPreviewsDatabase {
  session_previews: SessionPreviewsTable;
  preview_usage: PreviewUsageTable;
  preview_reminders: PreviewRemindersTable;
  local_preview_shares: LocalPreviewSharesTable;
}
