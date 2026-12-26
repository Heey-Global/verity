import { randomUUID, timingSafeEqual } from 'node:crypto';
import { recoveryKeyProof, sealRecoveryKey } from '@verity/vault';
import type { SealedRecoveryKey } from '@verity/secret-contracts';
import { confirmRecoveryKey, generateBackupKeys, type BackupHostKeys } from './crypto.js';
const SETUP_LIFETIME_MS = 10 * 60 * 1000;

/** The offered key is gone (expired or replaced); only a new offer can succeed. */
export class BackupSetupExpiredError extends Error {
  constructor() {
    super('Backup setup expired; start again');
    this.name = 'BackupSetupExpiredError';
  }
}

/** A new key, in the clear only for apps that did not ask for a sealed one (ADR 0041). */
export type BackupKeyOffer = { id: string; expiresAt: number } & (
  | { recoveryKey: string; sealedRecoveryKey?: never }
  | { sealedRecoveryKey: SealedRecoveryKey; recoveryKey?: never }
);
/** The key itself, or the proof an app returns for a sealed offer. */
export type BackupKeyConfirmation = string | { proof: string };

/** One in-memory setup candidate. Only its public recipient and host signing keys survive confirmation. */
export class BackupSetup {
  private pending:
    | { id: string; expiresAt: number; host: BackupHostKeys; proof: string; sealed: boolean }
    | undefined;
  private busy = false;
  constructor(
    private readonly configured: () => Promise<boolean>,
    private readonly now: () => number = Date.now,
    private readonly replacement = false,
    private readonly supportsHybrid: () => Promise<boolean> = () => Promise.resolve(false),
  ) {}
  begin(): Promise<{ id: string; recoveryKey: string; expiresAt: number }>;
  begin(sealTo: string | undefined): Promise<BackupKeyOffer>;
  async begin(sealTo?: string): Promise<BackupKeyOffer> {
    if (this.busy) throw new Error('Backup setup is already in progress');
    this.busy = true;
    try {
      if ((await this.configured()) !== this.replacement)
        throw new Error(
          this.replacement ? 'Backups are not configured' : 'Backups are already configured',
        );
      const { host, recoveryKey } = await generateBackupKeys(await this.supportsHybrid());
      const id = randomUUID();
      const expiresAt = this.now() + SETUP_LIFETIME_MS;
      const offer: BackupKeyOffer =
        sealTo === undefined
          ? { id, recoveryKey, expiresAt }
          : { id, sealedRecoveryKey: sealRecoveryKey(sealTo, 'offer', id, recoveryKey), expiresAt };
      // The proof stands in for the key, which this process does not keep.
      this.pending = {
        id,
        host,
        expiresAt,
        proof: recoveryKeyProof(id, recoveryKey),
        sealed: sealTo !== undefined,
      };
      return offer;
    } finally {
      this.busy = false;
    }
  }
  cancel(): void {
    if (this.busy) throw new Error('Backup setup is already in progress');
    this.pending = undefined;
  }
  /** The offered key arrived in the clear, which a later confirmation cannot undo. */
  expose(recoveryKey: string): void {
    if (this.pending && recoveryKeyProof(this.pending.id, recoveryKey) === this.pending.proof)
      this.pending.sealed = false;
  }
  async confirm(
    id: string,
    confirmation: BackupKeyConfirmation,
    /** `sealed` is live: the key can still arrive in the clear while this runs. */
    commit: (host: BackupHostKeys, sealed: () => boolean) => Promise<void>,
  ): Promise<void> {
    if (this.busy) throw new Error('Backup setup is already in progress');
    this.busy = true;
    try {
      const candidate = this.pending;
      if (!candidate || candidate.id !== id || this.now() >= candidate.expiresAt) {
        this.pending = undefined;
        throw new BackupSetupExpiredError();
      }
      if ((await this.configured()) !== this.replacement)
        throw new Error(
          this.replacement ? 'Backups are not configured' : 'Backups are already configured',
        );
      if (typeof confirmation === 'string') {
        await confirmRecoveryKey(confirmation, candidate.host);
        this.expose(confirmation);
      } else if (
        !/^[0-9a-f]{64}$/.test(confirmation.proof) ||
        !timingSafeEqual(
          Buffer.from(confirmation.proof, 'hex'),
          Buffer.from(candidate.proof, 'hex'),
        )
      )
        throw new Error('Recovery key does not match setup');
      await commit(candidate.host, () => candidate.sealed);
      this.pending = undefined;
    } finally {
      this.busy = false;
    }
  }
}
