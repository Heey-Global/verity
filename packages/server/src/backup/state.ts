import { isBackupRecipient } from '@verity/vault';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { attemptSchema, type Attempt } from './diagnostics.js';
import { z } from 'zod';
import { readBounded, writeDurable } from './repository.js';
import { withRepositoryLock } from './repository-lock.js';
import { validateScheduleState } from './scheduler.js';

const encoded = z
  .string()
  .max(4096)
  .regex(/^[A-Za-z0-9_-]+$/);
const time = z.number().int().nonnegative().nullable();
const schema = z
  .object({
    format: z.literal(1),
    installationId: z.string().uuid(),
    targetId: z.string().uuid(),
    keyGeneration: z.number().int().min(1).max(999999999),
    repositoryNumber: z.number().int().min(1).max(999999999),
    confirmedAt: z.number().int().nonnegative(),
    host: z
      .object({
        recipient: z.string().refine(isBackupRecipient),
        signingKey: encoded,
        verificationKey: encoded,
        fingerprintKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      })
      .strict(),
    schedule: z
      .object({
        intervalMs: z.number().int(),
        paused: z.boolean(),
        lastSuccess: time,
        lastAttempt: time,
        failures: z.number().int().nonnegative(),
      })
      .strict(),
    lastProbe: z
      .object({
        format: z.literal(2).optional(),
        repository: z.string().max(128),
        sequence: z.number().int().positive(),
        finishedAt: z.number().int().nonnegative(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type BackupState = z.infer<typeof schema>;

export function validateBackupState(value: unknown, installationId: string): BackupState {
  const state = schema.parse(value);
  if (state.installationId !== installationId)
    throw new Error('Backup state belongs to another installation');
  validateScheduleState(state.schedule);
  const signingKey = createPrivateKey({
    key: Buffer.from(state.host.signingKey, 'base64url'),
    type: 'pkcs8',
    format: 'der',
  });
  const publicKey = createPublicKey(signingKey);
  if (
    signingKey.asymmetricKeyType !== 'ed25519' ||
    publicKey.export({ format: 'der', type: 'spki' }).toString('base64url') !==
      state.host.verificationKey
  )
    throw new Error('Invalid host backup signing identity');
  if (
    state.lastProbe?.repository !== undefined &&
    !state.lastProbe.repository.startsWith(state.installationId + '-r')
  )
    throw new Error('Probe state belongs to another installation');
  return state;
}

/** A private, atomic document outside snapshot scopes. It never contains a recovery/decryption key. */
export class BackupStateStore {
  constructor(
    readonly root: string,
    readonly installationId: string,
  ) {
    z.string().uuid().parse(installationId);
  }
  async load(): Promise<BackupState | undefined> {
    try {
      return validateBackupState(
        JSON.parse((await readBounded(join(this.root, 'state'), 64 * 1024)).toString('utf8')),
        this.installationId,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new Error('Backup state is invalid; setup and writes are disabled', { cause: error });
    }
  }
  // The format-1 state is strict on older servers. Diagnostics must never
  // invalidate that file, even if a server rolls back or a write is torn.
  async saveAttempt(state: BackupState, attempt: Attempt): Promise<void> {
    await writeDurable(
      join(this.root, 'last-attempt'),
      Buffer.from(
        JSON.stringify({
          ...this.anchor(state),
          attempt: attemptSchema.parse(attempt),
        }),
      ),
      false,
    );
  }
  // Keep the strict v1 state readable by a rolled-back server. Never attribute a
  // stale display timestamp to a different successful probe.
  async saveProbeTime(state: BackupState, capturedAt: number) {
    await writeDurable(
      join(this.root, 'probe-time'),
      Buffer.from(JSON.stringify({ ...state.lastProbe, capturedAt })),
      false,
    );
  }
  async probeDetails({ lastProbe }: BackupState) {
    if (!lastProbe) return null;
    try {
      const bytes = await readBounded(join(this.root, 'probe-time'), 512);
      const data = z
        .object({
          repository: z.literal(lastProbe.repository),
          sequence: z.literal(lastProbe.sequence),
          finishedAt: z.literal(lastProbe.finishedAt),
          format: lastProbe.format === 2 ? z.literal(2) : z.undefined().optional(),
          capturedAt: z.number().int().nonnegative().max(8640000000000000),
        })
        .strict()
        .parse(JSON.parse(bytes.toString()));
      return { ...lastProbe, capturedAt: data.capturedAt };
    } catch {
      return lastProbe;
    }
  }
  private anchor(state: BackupState) {
    return {
      installationId: state.installationId,
      generation: state.keyGeneration,
      lastAttempt: state.schedule.lastAttempt,
      lastSuccess: state.schedule.lastSuccess,
      failures: state.schedule.failures,
    };
  }
  async loadAttempt(state: BackupState): Promise<Attempt | undefined> {
    try {
      const data: unknown = JSON.parse(
        (await readBounded(join(this.root, 'last-attempt'), 4096)).toString('utf8'),
      );
      const anchor = this.anchor(state);
      return z
        .object({
          installationId: z.literal(anchor.installationId),
          generation: z.literal(anchor.generation),
          lastAttempt: z.literal(anchor.lastAttempt),
          lastSuccess: z.literal(anchor.lastSuccess),
          failures: z.literal(anchor.failures),
          attempt: attemptSchema,
        })
        .strict()
        .parse(data).attempt;
    } catch {
      // Missing, unrelated or damaged diagnostics never hide backup health.
      return undefined;
    }
  }
  async create(state: BackupState): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await withRepositoryLock(join(this.root, 'state.lock'), async () => {
      const checked = validateBackupState(state, this.installationId);
      await writeDurable(join(this.root, 'state'), Buffer.from(JSON.stringify(checked)), true);
    });
  }
  /** The caller holds operation.lock and has durably reserved a new repository. */
  async replace(previous: BackupState, next: BackupState): Promise<void> {
    await withRepositoryLock(join(this.root, 'state.lock'), async () => {
      const current = await this.load();
      const checked = validateBackupState(next, this.installationId);
      if (
        !current ||
        current.targetId !== checked.targetId ||
        checked.repositoryNumber <= previous.repositoryNumber ||
        checked.keyGeneration <= previous.keyGeneration ||
        checked.host.recipient === previous.host.recipient
      )
        throw new Error('Invalid backup replacement');
      if (
        current.repositoryNumber === checked.repositoryNumber &&
        JSON.stringify(current.host) === JSON.stringify(checked.host)
      )
        return;
      if (
        current.repositoryNumber !== previous.repositoryNumber ||
        JSON.stringify(current.host) !== JSON.stringify(previous.host)
      )
        throw new Error('Backup replacement state changed');
      // Pause and interval remain editable while capture/publication holds operation.lock.
      checked.schedule.paused = current.schedule.paused;
      checked.schedule.intervalMs = current.schedule.intervalMs;
      await writeDurable(join(this.root, 'state'), Buffer.from(JSON.stringify(checked)), false);
    });
  }
  async update(change: (current: BackupState) => BackupState): Promise<BackupState> {
    return withRepositoryLock(join(this.root, 'state.lock'), async () => {
      const current = await this.load();
      if (!current) throw new Error('Backups are not configured');
      const next = validateBackupState(change(structuredClone(current)), this.installationId);
      if (
        next.targetId !== current.targetId ||
        next.repositoryNumber !== current.repositoryNumber ||
        next.keyGeneration !== current.keyGeneration ||
        JSON.stringify(next.host) !== JSON.stringify(current.host)
      )
        throw new Error('Backup identity changes require a new repository');
      await writeDurable(join(this.root, 'state'), Buffer.from(JSON.stringify(next)), false);
      return next;
    });
  }
}
