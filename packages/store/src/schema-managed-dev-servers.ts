import type { ColumnType } from 'kysely';
import type { ManagedDevServerSecretBinding } from './managed-dev-servers.js';

/** What the operator approved for a managed dev server: compared with the current
 *  command, directory and secrets, so an edit voids it. */
export interface ManagedDevServerApprovalColumns {
  approved_provider_authority: ColumnType<string | null, string | null | undefined, string | null>;
  /** The device-signed `dev-server` statement of the current approval (ADR 0038). */
  approved_device_approval: ColumnType<unknown, string | null | undefined, string | null>;
  /** Who approved the current command; null for approvals before people (ADR 0023). */
  approved_by_user_id: ColumnType<string | null, string | null | undefined, string | null>;
  approved_secret_bindings: ColumnType<
    ManagedDevServerSecretBinding[] | null,
    string | null | undefined,
    string | null
  >;
}
