import type { SafeKeyEscrowEvent, SafeKeyEscrowReason, SafeKeyEscrowRecord } from '@verity/store';
import {
  SafeKeyEscrowRefusedError,
  SecretSafeOutdatedError,
  assertSecretSafeOperation,
  escrowSafeKey,
  recipientFingerprint,
} from '@verity/vault';

/**
 * Keeps the escrow of the Safe master key current for the backup recovery key
 * (ADR 0035). The Safe decides whom it encrypts for; this side asks after setup, after a
 * key replacement, at start and before every capture, so each snapshot carries the
 * escrow of the key the Safe holds at that moment.
 */

/** How long the app points out a replaced recovery key next to the backup status. */
const REPLACEMENT_NOTICE_MS = 30 * 24 * 60 * 60 * 1000;

export interface SafeKeyEscrowRecords {
  current(): Promise<SafeKeyEscrowRecord | undefined>;
  record(
    input: Omit<SafeKeyEscrowRecord, 'escrowedAt'> & { reason: SafeKeyEscrowReason },
  ): Promise<boolean>;
  events(limit?: number): Promise<SafeKeyEscrowEvent[]>;
  /** Drops the current escrow unless it is for this recipient; returns whether it did. */
  discardUnless(recipientFingerprint: string): Promise<boolean>;
}

/** What the backup status reports about the escrow; absent without built-in storage. */
export interface SafeKeyEscrowStatus {
  /** When the current escrow was stored; null while there is none. */
  escrowedAt: number | null;
  /** Whether the escrow is for the current recovery key and the Safe's current key. */
  current: boolean;
  /** When the Safe last moved the escrow to a new recovery key, within the notice window. */
  replacedAt: number | null;
  /** The Safe refused the current recovery key: it pinned another one under a key
   *  generation at least as high. Only a deliberate reset on the host clears this. */
  refused: boolean;
}

export interface SafeKeyEscrowSync {
  /** Never throws; a failure shows in {@link SafeKeyEscrowSync.status} as not current. */
  sync(recipient: string, keyGeneration: number): Promise<void>;
  /**
   * Whether the Safe escrows for a hybrid recipient (ADR 0037). It offers `hybrid-key`
   * from the same release on; an older Safe, or one that cannot be asked, gets X25519.
   */
  acceptsHybrid(): Promise<boolean>;
  status(
    recipient: string,
    keyGeneration: number,
    now?: number,
  ): Promise<SafeKeyEscrowStatus | undefined>;
}

export function createSafeKeyEscrowSync(options: {
  socketPath: string;
  records: SafeKeyEscrowRecords;
  log: (message: string) => void;
}): SafeKeyEscrowSync {
  /** undefined until the first attempt; false when the Safe has no built-in storage. */
  let offered: boolean | undefined;
  /** The Safe's master key as of the last successful escrow. */
  let masterKeyId: string | undefined;
  let failed = false;
  let refused = false;
  /** The failure last logged, so a lasting condition is reported once, not per retry. */
  let logged: string | undefined;
  /** The last queued sync; each waits for the one before, so results land in order. */
  let queue: Promise<void> = Promise.resolve();

  const attempt = async (recipient: string, keyGeneration: number): Promise<void> => {
    try {
      await assertSecretSafeOperation(options.socketPath, 'escrow');
      offered = true;
    } catch (error) {
      if (!(error instanceof SecretSafeOutdatedError)) throw error;
      // A Safe that stores secrets but cannot escrow them leaves them out of backups.
      // Only an answer without `builtin` means no built-in storage; a Safe that just went
      // away must not read as one that never stored anything.
      const builtin = await assertSecretSafeOperation(options.socketPath, 'builtin').then(
        () => true,
        (reason: unknown) => {
          if (reason instanceof SecretSafeOutdatedError) return false;
          throw reason;
        },
      );
      if (builtin) throw error;
      // No master key, or a gateway from an earlier release: nothing to escrow now. An
      // escrow for an earlier recovery key must still leave the next snapshot.
      await options.records.discardUnless(recipientFingerprint(recipient));
      offered = false;
      failed = false;
      refused = false;
      return;
    }
    const result = await escrowSafeKey({
      socketPath: options.socketPath,
      recipient,
      keyGeneration,
    });
    masterKeyId = result.masterKeyId;
    // The Safe says `replacement` only once: if that answer was lost, a retry reads
    // `unchanged`. The Server's own history decides, so the notice is not lost with it.
    const [previous] = await options.records.events(1);
    const reason =
      previous === undefined
        ? 'initial'
        : previous.recipientFingerprint !== result.recipientFingerprint
          ? 'replacement'
          : result.reason;
    const changed = await options.records.record({ ...result, reason });
    if (changed && reason === 'replacement')
      options.log(
        `verity: the Secret Safe escrowed its master key for a replaced recovery key (key generation ${String(keyGeneration)})`,
      );
    failed = false;
    refused = false;
    logged = undefined;
  };

  return {
    acceptsHybrid: () =>
      assertSecretSafeOperation(options.socketPath, 'hybrid-key').then(
        () => true,
        () => false,
      ),
    async sync(recipient, keyGeneration) {
      // Calls arrive from setup, replacement, capture and status. Chained, the last one
      // started is the last to set the shared state the status reports.
      const run = () =>
        attempt(recipient, keyGeneration).catch(async (error: unknown) => {
          failed = true;
          refused = error instanceof SafeKeyEscrowRefusedError;
          // An escrow for an earlier recovery key, possibly an exposed one, must not reach
          // the next snapshot just because the Safe could not be asked for a new one.
          await options.records
            .discardUnless(recipientFingerprint(recipient))
            .catch(() => undefined);
          const message =
            error instanceof SafeKeyEscrowRefusedError
              ? 'verity: the Secret Safe refused to escrow its master key for the current recovery key; it escrows for another recovery key only after a replacement, and never for a replaced one'
              : 'verity: the Secret Safe master key could not be escrowed for backups; built-in secrets may not be recoverable from new snapshots';
          if (message !== logged) options.log(message);
          logged = message;
        });
      const work = queue.then(run);
      queue = work.catch(() => undefined);
      await work;
    },
    async status(recipient, keyGeneration, now = Date.now()) {
      if (offered === false) return undefined;
      let stored: SafeKeyEscrowRecord | undefined;
      let events: SafeKeyEscrowEvent[];
      try {
        stored = await options.records.current();
        events = await options.records.events(20);
      } catch {
        // Unreadable records count as a missing escrow only where one is expected.
        if (offered === undefined && !failed) return undefined;
        const message = 'verity: the escrow of the Secret Safe master key could not be read';
        if (message !== logged) options.log(message);
        logged = message;
        return { escrowedAt: null, current: false, replacedAt: null, refused: false };
      }
      // A Safe that could never be reached still has to show up as a missing escrow.
      if (offered === undefined && stored === undefined && !failed) return undefined;
      const replacement = events.find((event) => event.reason === 'replacement');
      const replacedAt = replacement?.recordedAt.getTime() ?? null;
      return {
        escrowedAt: stored?.escrowedAt.getTime() ?? null,
        current:
          !failed &&
          stored !== undefined &&
          stored.keyGeneration === keyGeneration &&
          stored.recipientFingerprint === recipientFingerprint(recipient) &&
          (masterKeyId === undefined || stored.masterKeyId === masterKeyId),
        replacedAt:
          replacedAt !== null && now - replacedAt <= REPLACEMENT_NOTICE_MS ? replacedAt : null,
        refused: failed && refused,
      };
    },
  };
}
