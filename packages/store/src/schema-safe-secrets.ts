import type { ColumnType, Generated } from 'kysely';

// Built-in Safe storage (ADR 0035), part of `Database` in schema.ts. Nothing here
// opens a value: values are ciphertext under a data key that only the Safe unwraps.

/** One data key per owner, wrapped by the Safe's master key. */
interface SafeOwnerKeysTable {
  key_id: string;
  /** Set for a project's key; exactly one of the two owner columns is. */
  project_id: string | null;
  /** Set for a person's key, used by "Only me" secrets. */
  person_id: string | null;
  wrapped: string;
  created_at: ColumnType<Date, string | undefined, never>;
}

/** A built-in secret's metadata and the current version's ciphertext. */
interface SafeSecretsTable {
  id: string;
  project_id: string;
  name: string;
  usage: 'everyone' | 'code' | 'owner';
  owner_kind: 'project' | 'person';
  owner_id: string;
  created_by: string;
  version: number;
  key_id: string;
  nonce: string;
  ciphertext: string;
  created_at: ColumnType<Date, string | undefined, never>;
  updated_at: ColumnType<Date, string | undefined, string>;
  updated_by: string;
  /** A protected value's import awaiting storage (ADR 0038); cleared whenever a new
   *  version is stored. */
  pending_import: ColumnType<unknown, string | null | undefined, string | null>;
}

/** Secret IDs stay reserved after deletion so their approvals never match a new secret. */
interface SafeSecretIdReservationsTable {
  id: string;
  project_id: string;
  /** Name of a personal secret, kept hidden from other people after deletion. */
  private_name: string | null;
}

/** A further project a secret is available in ("Use in other projects"). */
interface SafeSecretSharesTable {
  secret_id: string;
  /** The project the secret is shared into; its home project is the secret's own. */
  project_id: string;
  shared_by: string;
  created_at: ColumnType<Date, string | undefined, never>;
}

/** The current escrow of the Safe master key for the backup recovery key; one row. */
interface SafeKeyEscrowTable {
  id: number;
  master_key_id: string;
  key_generation: number;
  recipient_fingerprint: string;
  /** The `age` file, base64. Only the recovery key opens it. */
  envelope: string;
  escrowed_at: ColumnType<Date, string | undefined, string>;
}

/** Every change of the escrow, without ciphertext. */
interface SafeKeyEscrowEventsTable {
  id: Generated<string>;
  reason: 'initial' | 'unchanged' | 'replacement';
  master_key_id: string;
  key_generation: number;
  recipient_fingerprint: string;
  recorded_at: ColumnType<Date, string | undefined, never>;
}

/**
 * A host a secret may reach over HTTPS (ADR 0036). Exactly one of the two sources is
 * set: a built-in secret, or a Doppler binding and the secret's name in it.
 */
interface SecretDestinationsTable {
  id: Generated<string>;
  /** The project that manages the secret: a built-in secret's home, or the binding's. */
  project_id: string;
  secret_id: string | null;
  binding_id: string | null;
  secret_name: string | null;
  destination: string;
  created_by: string;
  created_at: ColumnType<Date, string | undefined, never>;
}

/** The trap secret Verity set up in a project, or that the trap is off (ADR 0038). */
interface SafeDecoysTable {
  project_id: string;
  /** The current trap; null once it is gone. */
  secret_id: string | null;
  turned_off_by: string | null;
  turned_off_at: ColumnType<Date | null, string | null | undefined, string | null>;
}

export interface SafeSecretsDatabase {
  safe_owner_keys: SafeOwnerKeysTable;
  safe_secrets: SafeSecretsTable;
  safe_secret_id_reservations: SafeSecretIdReservationsTable;
  safe_secret_shares: SafeSecretSharesTable;
  safe_key_escrow: SafeKeyEscrowTable;
  safe_key_escrow_events: SafeKeyEscrowEventsTable;
  secret_destinations: SecretDestinationsTable;
  safe_decoys: SafeDecoysTable;
}
