import type { ColumnType } from 'kysely';

/** Paired devices and browsers. `installation_key` is the proven public key of
 *  the app installation or browser profile; `pending_until` is set while a new
 *  pairing has not made its first authenticated request. */
export interface AuthTokenTable {
  expires_at: ColumnType<Date | null, string | null | undefined, string | null | undefined>;
  id: string;
  user_id: ColumnType<string, string | undefined, never>;
  token_hash: string;
  label: string | null;
  created_at: ColumnType<Date, string | undefined, never>;
  last_seen_at: ColumnType<Date | null, string | undefined, string | undefined>;
  installation_key: ColumnType<string | null, string | null | undefined, string | null>;
  pending_until: ColumnType<Date | null, string | null | undefined, string | null>;
}
