import { z } from 'zod';

/** The lease feature and the wire capability of docs/protocols/uplink-backup-v1.md. */
const BACKUP_FEATURE = 'backup-storage';
export const BACKUP_CAPABILITY = 'backup-storage-v1';
const MAX_LIFETIME_MS = 60 * 60 * 1000;
/** Clocks differ; a token must still be usable for a moment by this one. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

const issuedSchema = z.object({
  type: z.literal('backup.issued'),
  repositoryId: z.string(),
  origin: z.string().max(300),
  token: z.string().regex(/^[\x21-\x7e]{1,2048}$/),
  expiresAt: z.string().datetime({ offset: true }),
});
const refusalSchema = z.object({
  type: z.literal('backup.error'),
  code: z
    .enum(['not_entitled', 'quota_exceeded', 'foreign_repository', 'unavailable'])
    .catch('unavailable'),
});

export type BackupTokenRefusal = z.infer<typeof refusalSchema>['code'];
export interface BackupTokenGrant {
  origin: string;
  token: string;
  expiresAt: number;
}

/** Whether Uplink stores backups for this subscription; undefined while it is unknown. */
export function backupGrant(
  keyMissing: boolean,
  leaseUntil: number,
  features: ReadonlySet<string> | undefined,
  supported: boolean,
): boolean | undefined {
  if (keyMissing) return false;
  // An expired lease empties the features although nobody withdrew them.
  if (features === undefined || leaseUntil <= Date.now()) return undefined;
  return features.has(BACKUP_FEATURE) && supported;
}

/** The grant for exactly this repository, or why there is none. */
export function parseBackupGrant(
  frame: unknown,
  repositoryId: string,
  now: number = Date.now(),
): BackupTokenGrant | BackupTokenRefusal {
  const refusal = refusalSchema.safeParse(frame);
  if (refusal.success) return refusal.data.code;
  const issued = issuedSchema.safeParse(frame);
  if (!issued.success || issued.data.repositoryId !== repositoryId)
    throw new Error('invalid Uplink backup token');
  const { origin, token } = issued.data;
  const expiresAt = Date.parse(issued.data.expiresAt);
  if (
    !URL.canParse(origin) ||
    new URL(origin).protocol !== 'https:' ||
    new URL(origin).origin !== origin ||
    expiresAt <= now ||
    expiresAt > now + MAX_LIFETIME_MS + CLOCK_SKEW_MS
  )
    throw new Error('invalid Uplink backup token');
  return { origin, token, expiresAt };
}

/** Asks for a token once the connection stands; a refused subscription is an answer too. */
export async function requestBackupGrant(
  repositoryId: string,
  connection: {
    /** Without a key, or with one Uplink turned down: dialling again changes nothing. */
    refused: () => boolean;
    ready: () => Promise<void>;
    granted: () => boolean | undefined;
    request: (
      type: string,
      fields: Record<string, unknown>,
      answers: readonly string[],
    ) => Promise<unknown>;
  },
): Promise<BackupTokenGrant | BackupTokenRefusal> {
  if (connection.refused()) return 'not_entitled';
  try {
    await connection.ready();
  } catch (error) {
    if (connection.refused()) return 'not_entitled';
    throw error;
  }
  if (connection.granted() !== true) return 'not_entitled';
  const answers = ['backup.issued', 'backup.error'];
  return parseBackupGrant(
    await connection.request('backup.token', { repositoryId }, answers),
    repositoryId,
  );
}
