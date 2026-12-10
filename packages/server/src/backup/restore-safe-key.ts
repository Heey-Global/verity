import { stat } from 'node:fs/promises';
import { Decrypter, identityToRecipient } from 'age-encryption';
import {
  SafeKeyEscrowRefusedError,
  SafeKeyringError,
  recipientFingerprint,
  requireRestoredSafeState,
  restoreSafeMasterKey,
  safeMasterKeyId,
  safeMasterKeyOpensOwnerKey,
} from '@verity/vault';
import type { SafeKeyOwner } from '@verity/secret-contracts';
import { decodeRecoveryKey } from './crypto.js';

/**
 * Secrets stored in Verity on a restored host (ADR 0035). The snapshot carries the
 * Safe master key escrowed for the recovery key; the installer restore, which holds that
 * key, opens the escrow and hands the master key to the new Safe before it first starts.
 */

/** Where the installer mounts the restored installation's gateway state volume. */
const RESTORE_GATEWAY_STATE = '/restore-gateway-state';
/** The gateway runs as the image's `node` user. */
const GATEWAY_OWNER = { uid: 1000, gid: 1000 };
const MAX_ENVELOPE_BASE64 = 4096;

interface Queryable {
  query<R extends object>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}

/**
 * What restore can do for stored secrets:
 * - `none`: the snapshot holds no secrets stored in Verity;
 * - `restorable`: an escrow for this recovery key is there;
 * - `missing`: secrets exist, but no escrow was taken before this snapshot;
 * - `other-key`: the escrow is for another recovery key;
 * - `restored`: the key is on the restored Safe's volume;
 * - `failed`: the escrow does not open, does not match its record or opens none of the
 *   snapshot's data keys, or could not be written;
 * - `unavailable`: the installer did not provide the Safe's volume.
 */
type SafeKeyRestoreStatus =
  'none' | 'restorable' | 'missing' | 'other-key' | 'restored' | 'failed' | 'unavailable';

export interface SafeKeyRestoreOutcome {
  status: SafeKeyRestoreStatus;
  /** Secrets stored in Verity in the snapshot, whatever the status. */
  secrets: number;
  /** The restore volume is gated until its matching Safe state is restored. */
  protectionPending?: true;
}

interface EscrowRow {
  master_key_id: string;
  recipient_fingerprint: string;
  envelope: string;
}

interface OwnerKeyRow {
  key_id: string;
  project_id: string | null;
  person_id: string | null;
  wrapped: string;
}

/**
 * Whether `key` opens a data key of the snapshot, or the snapshot has none. The escrow
 * row's key ID is only what the Server recorded beside the envelope, so a Server
 * compromised before the backup could escrow a key of its own under a matching ID; the
 * data keys are what the real key sealed, and a key that opens none of them is not the
 * snapshot's.
 *
 * One is enough. A Safe that lost its volume and created a new key leaves data keys of
 * the lost one beside its own, and the current key is still the one worth restoring:
 * the others no longer opened before the backup either. Requiring all of them would add
 * nothing against a Server that controls these rows, which can write a data key of its
 * own as easily as it can replace every other one; either way its key opens none of the
 * values that were stored before.
 */
async function opensSnapshotDataKeys(client: Queryable, key: Uint8Array): Promise<boolean> {
  const table = await client.query<{ present: boolean }>(
    `SELECT to_regclass('public.safe_owner_keys') IS NOT NULL AS present`,
  );
  if (!table.rows[0]?.present) return true;
  const rows = await client.query<OwnerKeyRow>(
    'SELECT key_id, project_id, person_id, wrapped FROM safe_owner_keys',
  );
  // The table's check constraint sets exactly one of the two; a row with neither is no
  // data key this release can verify, so it is left out like an absent one.
  const verifiable = rows.rows.flatMap((row): { row: OwnerKeyRow; owner: SafeKeyOwner }[] =>
    row.project_id !== null
      ? [{ row, owner: { kind: 'project' as const, projectId: row.project_id } }]
      : row.person_id !== null
        ? [{ row, owner: { kind: 'person' as const, personId: row.person_id } }]
        : [],
  );
  if (verifiable.length === 0) return true;
  return verifiable.some(({ row, owner }) =>
    safeMasterKeyOpensOwnerKey(key, { keyId: row.key_id, wrapped: row.wrapped }, owner),
  );
}

/** Snapshots from releases before built-in storage have neither table. */
async function readEscrowFacts(
  client: Queryable,
): Promise<{ secrets: number; escrow: EscrowRow | undefined }> {
  const tables = await client.query<{ secrets: boolean; escrow: boolean }>(
    `SELECT to_regclass('public.safe_secrets') IS NOT NULL AS secrets,
            to_regclass('public.safe_key_escrow') IS NOT NULL AS escrow`,
  );
  const present = tables.rows[0];
  let secrets = 0;
  if (present?.secrets) {
    const counted = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM safe_secrets',
    );
    secrets = Number(counted.rows[0]?.count ?? 0);
  }
  let escrow: EscrowRow | undefined;
  if (present?.escrow) {
    const rows = await client.query<EscrowRow>(
      'SELECT master_key_id, recipient_fingerprint, envelope FROM safe_key_escrow WHERE id = 1',
    );
    escrow = rows.rows[0];
  }
  return { secrets, escrow };
}

async function recoveryRecipient(recoveryKey: string): Promise<string> {
  return identityToRecipient(decodeRecoveryKey(recoveryKey).identity);
}

function planned(
  facts: { secrets: number; escrow: EscrowRow | undefined },
  recipient: string,
): SafeKeyRestoreOutcome {
  const { secrets, escrow } = facts;
  if (escrow === undefined) return { status: secrets === 0 ? 'none' : 'missing', secrets };
  if (escrow.recipient_fingerprint !== recipientFingerprint(recipient))
    return { status: 'other-key', secrets };
  return { status: 'restorable', secrets };
}

/**
 * Opens the escrow with the recovery key and returns the master key only if it matches
 * the recorded identity and opens the snapshot's data keys; the caller wipes it. A
 * database read that fails throws, so the step that asked can be retried.
 */
async function openEscrowedKey(
  client: Queryable,
  escrow: EscrowRow,
  recoveryKey: string,
): Promise<Uint8Array | undefined> {
  let key: Uint8Array;
  try {
    if (escrow.envelope.length > MAX_ENVELOPE_BASE64) return undefined;
    const decrypter = new Decrypter();
    decrypter.addIdentity(decodeRecoveryKey(recoveryKey).identity);
    key = await decrypter.decrypt(Buffer.from(escrow.envelope, 'base64'));
  } catch {
    return undefined;
  }
  try {
    if (key.length !== 32 || safeMasterKeyId(key) !== escrow.master_key_id) {
      key.fill(0);
      return undefined;
    }
    if (!(await opensSnapshotDataKeys(client, key))) {
      key.fill(0);
      return undefined;
    }
    return key;
  } catch (error) {
    key.fill(0);
    throw error;
  }
}

/**
 * Before acceptance: says whether the snapshot's stored secrets can come back. The trial
 * holds the recovery key already, so it opens the escrow and runs the same checks as the
 * restore itself; an escrow that would fail is reported while the operator can still
 * decline the snapshot.
 */
export async function inspectSafeKeyEscrow(
  client: Queryable,
  recoveryKey: string,
): Promise<SafeKeyRestoreOutcome> {
  const facts = await readEscrowFacts(client);
  const plan = planned(facts, await recoveryRecipient(recoveryKey));
  if (plan.status !== 'restorable' || facts.escrow === undefined) return plan;
  const key = await openEscrowedKey(client, facts.escrow, recoveryKey);
  if (key === undefined) return { ...plan, status: 'failed' };
  key.fill(0);
  return plan;
}

/**
 * After acceptance: opens the escrow with the recovery key, checks the key against the
 * recorded identity and the snapshot's data keys, and writes it with the pin into the
 * Safe's state directory.
 *
 * An escrow that cannot be opened or does not match its record, a different key already
 * on the volume, and a volume the installer did not mount are outcomes: the rest of the
 * installation is restored by now, and the operator learns which secrets have to be
 * entered again. A failure to write the volume throws instead, before the restore
 * records acceptance, so the installer retries it rather than letting the Safe start
 * with a key of its own; writing again is safe.
 */
export async function restoreSafeKeyFromEscrow(options: {
  client: Queryable;
  recoveryKey: string;
  /** The restored backup state's recipient and key generation, which the Safe pins. */
  recipient: string;
  keyGeneration: number;
  directory?: string;
  /** Test seam; the gateway's `node` user otherwise. */
  owner?: { uid: number; gid: number };
}): Promise<SafeKeyRestoreOutcome> {
  const facts = await readEscrowFacts(options.client);
  // Whether the escrow opens depends on the recovery key, as it did before acceptance.
  const plan = planned(facts, await recoveryRecipient(options.recoveryKey));
  const directory = options.directory ?? RESTORE_GATEWAY_STATE;
  try {
    if (!(await stat(directory)).isDirectory()) return { ...plan, status: 'unavailable' };
  } catch {
    return { ...plan, status: 'unavailable' };
  }
  const owner = options.owner ?? GATEWAY_OWNER;
  await requireRestoredSafeState(directory, owner);
  const gated = { ...plan, protectionPending: true as const };
  if (plan.status !== 'restorable' || facts.escrow === undefined) return gated;
  const key = await openEscrowedKey(options.client, facts.escrow, options.recoveryKey);
  if (key === undefined) return { ...gated, status: 'failed' };
  try {
    await restoreSafeMasterKey({
      directory,
      key,
      recipient: options.recipient,
      keyGeneration: options.keyGeneration,
      owner,
    });
    return { ...gated, status: 'restored' };
  } catch (error) {
    // Another key or recovery key on the volume, or a recipient or generation the Safe
    // refuses: retrying cannot change either.
    if (error instanceof SafeKeyEscrowRefusedError || error instanceof SafeKeyringError)
      return { ...gated, status: 'failed' };
    throw error;
  } finally {
    key.fill(0);
  }
}
