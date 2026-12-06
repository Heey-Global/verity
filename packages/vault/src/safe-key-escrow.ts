import { createHash, randomBytes } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { AGE_X25519_RECIPIENT, SafeKeyringError, type SafeKeyring } from './safe-keyring.js';

/**
 * Escrow of the Safe master key for the backup recovery key (ADR 0035).
 *
 * The recipient comes from the Server, which created the recovery key. The Safe trusts
 * the first recipient it is asked for and pins it, together with the backup key
 * generation, in a file on its own state volume. Afterwards it encrypts for another
 * recipient only when the Server presents a higher key generation, which is what
 * replacing the recovery key does, and never again for a recipient in its log. A
 * compromised Server can still claim a replacement with a new recipient, but it cannot
 * return to an earlier one, for example an exposed key, and every change stays in a log
 * the Server cannot rewrite.
 */

/** Why the Safe produced an escrow: the first one, the pinned recipient again, or a new one. */
export type SafeKeyEscrowReason = 'initial' | 'unchanged' | 'replacement';

export interface SafeKeyEscrow {
  reason: SafeKeyEscrowReason;
  masterKeyId: string;
  keyGeneration: number;
  /** SHA-256 of the recipient string, hex. The recipient itself stays with the Server. */
  recipientFingerprint: string;
  /** The `age` file: the 32-byte master key encrypted for the recipient. */
  envelope: Uint8Array;
}

/** The Safe declined an escrow request; the message names the rule, never key material. */
export class SafeKeyEscrowRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SafeKeyEscrowRefusedError';
  }
}

/** Entries kept in the Safe's own escrow log, newest last. */
const HISTORY_LIMIT = 32;
const PIN_MAX_BYTES = 16 * 1024;
const MAX_GENERATION = 999_999_999;

const historyEntrySchema = z
  .object({
    at: z.string().datetime(),
    reason: z.enum(['initial', 'replacement']),
    keyGeneration: z.number().int().min(1).max(MAX_GENERATION),
    recipientFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    masterKeyId: z.string().max(64),
  })
  .strict();
const pinSchema = z
  .object({
    format: z.literal(1),
    recipient: z.string().regex(AGE_X25519_RECIPIENT),
    keyGeneration: z.number().int().min(1).max(MAX_GENERATION),
    history: z.array(historyEntrySchema).max(HISTORY_LIMIT),
  })
  .strict();
type SafeKeyEscrowPin = z.infer<typeof pinSchema>;

/** The pin file beside the master key: the escrow rule belongs to that key's volume. */
export function safeKeyEscrowPinPath(masterKeyPath: string): string {
  return join(dirname(masterKeyPath), 'safe-escrow.json');
}

export function recipientFingerprint(recipient: string): string {
  return createHash('sha256').update(recipient, 'utf8').digest('hex');
}

/** Escrows run one at a time per pin file, so two requests cannot both pin. */
const queues = new Map<string, Promise<unknown>>();

export function escrowSafeMasterKey(options: {
  pinPath: string;
  keyring: SafeKeyring;
  recipient: string;
  keyGeneration: number;
  now?: () => Date;
}): Promise<SafeKeyEscrow> {
  const previous = queues.get(options.pinPath) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => escrowLocked(options));
  queues.set(options.pinPath, next);
  void next
    .finally(() => {
      if (queues.get(options.pinPath) === next) queues.delete(options.pinPath);
    })
    .catch(() => undefined);
  return next;
}

async function escrowLocked(options: {
  pinPath: string;
  keyring: SafeKeyring;
  recipient: string;
  keyGeneration: number;
  now?: () => Date;
}): Promise<SafeKeyEscrow> {
  const { pinPath, keyring, recipient, keyGeneration } = options;
  if (!AGE_X25519_RECIPIENT.test(recipient)) throw new SafeKeyringError();
  if (!Number.isSafeInteger(keyGeneration) || keyGeneration < 1 || keyGeneration > MAX_GENERATION)
    throw new SafeKeyringError();
  const pin = await readPin(pinPath);
  const fingerprint = recipientFingerprint(recipient);
  let reason: SafeKeyEscrowReason;
  if (pin === undefined) {
    reason = 'initial';
  } else if (pin.recipient === recipient) {
    // The pinned recipient is never a risk, whatever generation the Server names.
    reason = 'unchanged';
  } else if (pin.history.some((entry) => entry.recipientFingerprint === fingerprint)) {
    // A recovery key that was replaced may have been exposed; going back to it would
    // hand the master key to whoever holds it now. The log is bounded, so this covers
    // the first recipient and those of the latest 31 changes.
    throw new SafeKeyEscrowRefusedError('The Safe does not escrow for a replaced recovery key.');
  } else if (keyGeneration > pin.keyGeneration) {
    reason = 'replacement';
  } else {
    throw new SafeKeyEscrowRefusedError(
      'The Safe escrows for another recovery key only after a replacement with a higher key generation.',
    );
  }
  const envelope = await keyring.sealMasterKeyFor(recipient);
  if (reason !== 'unchanged') {
    const entry = {
      at: (options.now?.() ?? new Date()).toISOString(),
      reason,
      keyGeneration,
      recipientFingerprint: fingerprint,
      masterKeyId: keyring.masterKeyId,
    };
    // The pin is written before the escrow leaves the Safe: an escrow the Safe did not
    // record would be one the log cannot show.
    await writePin(pinPath, {
      format: 1,
      recipient,
      keyGeneration,
      history: boundedHistory([...(pin?.history ?? []), entry]),
    });
    console.warn(
      `verity-agent-gateway: escrowed the Safe master key for backup key generation ${String(keyGeneration)} (${reason}, recipient ${fingerprint.slice(0, 16)})`,
    );
  }
  return {
    reason,
    masterKeyId: keyring.masterKeyId,
    keyGeneration,
    recipientFingerprint: fingerprint,
    envelope,
  };
}

/** The first entry stays: it names the recipient trusted on first use. */
function boundedHistory<T>(entries: T[]): T[] {
  if (entries.length <= HISTORY_LIMIT) return entries;
  return [entries[0]!, ...entries.slice(-(HISTORY_LIMIT - 1))];
}

async function readPin(path: string): Promise<SafeKeyEscrowPin | undefined> {
  let raw: Buffer;
  try {
    raw = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  // A damaged pin must not turn into "no pin": that would trust the next recipient.
  // Like a refusal, only a deliberate reset on the host resolves it.
  const parsed =
    raw.length > PIN_MAX_BYTES ? undefined : pinSchema.safeParse(safeJson(raw.toString('utf8')));
  if (parsed?.success !== true)
    throw new SafeKeyEscrowRefusedError('The Safe escrow pin is damaged.');
  return parsed.data;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function writePin(path: string, pin: SafeKeyEscrowPin): Promise<void> {
  const temporary = join(dirname(path), `.safe-escrow-${randomBytes(8).toString('hex')}`);
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(pin)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  const directory = await open(dirname(path), 'r');
  try {
    await directory.sync().catch(() => undefined);
  } finally {
    await directory.close();
  }
}
