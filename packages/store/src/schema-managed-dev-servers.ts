import type { ColumnType } from 'kysely';
import type { ManagedDevServerSecretBinding } from './managed-dev-servers.js';

/** A dev server the agent set up for a project (concept 2.6). `name_key` is the
 *  name normalized to upper-case letters, digits and underscores; it is unique per
 *  project because it also names the sibling URL variable. No column holds a credential. */
export interface ManagedDevServersTable {
  secret_bindings: ColumnType<ManagedDevServerSecretBinding[], string | undefined, string>;
  id: string;
  project_id: ColumnType<string, string, never>;
  name: string;
  name_key: string;
  command: string;
  workdir: ColumnType<string, string | undefined, string>;
  /** Command template and subdirectory the operator approved for local publishing. */
  approved_command: ColumnType<string | null, string | null | undefined, string | null>;
  approved_workdir: ColumnType<string | null, string | null | undefined, string | null>;
  approved_provider_authority: ColumnType<string | null, string | null | undefined, string | null>;
  /** The device-signed `dev-server` statement of the current approval (ADR 0038). */
  approved_device_approval: ColumnType<unknown, string | null | undefined, string | null>;
  /** Who approved the current command; null for approvals before people (ADR 0023). */
  approved_by_user_id: ColumnType<string | null, string | null | undefined, string | null>;
  /** The session the approval covers starts in; null for approvals before scopes. */
  approved_session_id: ColumnType<string | null, string | null | undefined, string | null>;
  /** When an "Allow once" approval stops covering starts; null when it has no end. */
  approved_until: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  approved_secret_bindings: ColumnType<
    ManagedDevServerSecretBinding[] | null,
    string | null | undefined,
    string | null
  >;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string | undefined>;
}
