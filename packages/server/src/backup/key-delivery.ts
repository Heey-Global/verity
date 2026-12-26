import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { createRecoveryKeyTransportKey, openRecoveryKey } from '@verity/vault';
import type { SealedRecoveryKey } from '@verity/secret-contracts';
import { readBounded, writeDurable } from './repository.js';
import type { BackupState } from './state.js';

const recordSchema = z
  .object({
    format: z.literal(1),
    installationId: z.string().uuid(),
    keyGeneration: z.number().int().min(1).max(999999999),
    recipient: z.string().max(4096),
  })
  .strict();

type Generation = Pick<BackupState, 'installationId' | 'keyGeneration'> & {
  host: Pick<BackupState['host'], 'recipient'>;
};

/**
 * Evidence that a generation's recovery key only ever travelled sealed (ADR 0041). It is
 * a file of its own because older servers refuse unknown fields in the backup state, and
 * names the recipient, so evidence left by an unfinished setup covers no other key. Each
 * generation has its own, so an unfinished replacement leaves the current one untouched.
 */
export class SealedKeyRecord {
  constructor(private readonly root: string) {}
  private path(generation: Generation): string {
    return join(this.root, `sealed-key-${String(generation.keyGeneration)}`);
  }
  /** Written before the generation becomes current: a crash leaves evidence without use. */
  async record(generation: Generation): Promise<void> {
    await writeDurable(
      this.path(generation),
      Buffer.from(
        JSON.stringify({
          format: 1,
          installationId: generation.installationId,
          keyGeneration: generation.keyGeneration,
          recipient: generation.host.recipient,
        }),
      ),
      false,
    );
  }
  /** Anything but readable evidence for exactly this generation counts as not sealed. */
  async covers(generation: Generation): Promise<boolean> {
    try {
      const value = recordSchema.parse(
        JSON.parse((await readBounded(this.path(generation), 8192)).toString('utf8')),
      );
      return (
        value.installationId === generation.installationId &&
        value.keyGeneration === generation.keyGeneration &&
        value.recipient === generation.host.recipient
      );
    } catch {
      return false;
    }
  }
  /** Settles the evidence for a new generation; an earlier attempt may have left some. */
  async settle(generation: Generation, sealed: boolean): Promise<void> {
    await (sealed ? this.record(generation) : this.revoke(generation));
  }
  async revoke(generation: Generation): Promise<void> {
    await rm(this.path(generation), { force: true });
    // Durable like the record itself, or a power loss could bring the evidence back.
    const directory = await open(this.root, constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
}

const LIFETIME_MS = 10 * 60 * 1000;
const MAX_PENDING = 8;

/** Single-use keys the app seals a saved recovery key for before a restore test. */
export class ProbeTransportKeys {
  private readonly pending = new Map<
    string,
    { key: ReturnType<typeof createRecoveryKeyTransportKey>; expiresAt: number }
  >();
  constructor(private readonly now: () => number = Date.now) {}
  create(): { id: string; publicKey: string; expiresAt: number } {
    for (const [id, entry] of this.pending)
      if (entry.expiresAt <= this.now() || this.pending.size >= MAX_PENDING) this.discard(id);
    const id = randomUUID();
    const key = createRecoveryKeyTransportKey();
    const expiresAt = this.now() + LIFETIME_MS;
    this.pending.set(id, { key, expiresAt });
    return { id, publicKey: key.publicKey, expiresAt };
  }
  open(id: string, sealed: SealedRecoveryKey): string {
    const entry = this.pending.get(id);
    if (!entry) throw new Error('Unknown restore test key');
    try {
      if (entry.expiresAt <= this.now()) throw new Error('Unknown restore test key');
      return openRecoveryKey(entry.key, 'probe', id, sealed);
    } finally {
      this.discard(id);
    }
  }
  clear(): void {
    for (const id of [...this.pending.keys()]) this.discard(id);
  }
  private discard(id: string): void {
    this.pending.get(id)?.key.secretKey.fill(0);
    this.pending.delete(id);
  }
}
