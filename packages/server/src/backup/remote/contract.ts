import { z } from 'zod';

/** Wire contract of docs/protocols/uplink-backup-v1.md. */
export const REMOTE_BACKUP_PATH = '/backup/v1';
/** A sealed 2 MiB page plus its envelope; sealed reference blocks and files are smaller. */
export const MAX_REMOTE_OBJECT_BYTES = 2 * 1024 * 1024 + 65600;
/** The catalog lists every reference block of a snapshot, so it may exceed an object. */
export const MAX_REMOTE_CATALOG_BYTES = 8 * 1024 * 1024 + 65600;
export const MISSING_BATCH = 1000;
/** Raw 32-byte object IDs per reference part. */
export const REFERENCES_PER_PART = 32768;
export const MAX_REFERENCE_PARTS = 4096;

export const objectIdSchema = z.string().regex(/^[0-9a-f]{64}$/);
/** Random; says nothing about the installation, the sequence or the kind of a snapshot. */
export const remoteIdSchema = z.string().regex(/^[0-9a-f]{32}$/);

const timestamp = z.string().datetime({ offset: true });
export const commitRequestSchema = z
  .object({
    /** `update` carries device revocations without a new snapshot. */
    type: z.enum(['snapshot', 'update']),
    parts: z.number().int().min(1).max(MAX_REFERENCE_PARTS),
    objects: z
      .number()
      .int()
      .min(1)
      .max(MAX_REFERENCE_PARTS * REFERENCES_PER_PART),
    catalogDigest: objectIdSchema,
  })
  .strict();
export type CommitRequest = z.infer<typeof commitRequestSchema>;

// Answers ignore unknown members, so the service can add some without a new version.
export const commitAnswerSchema = z.object({
  committedAt: timestamp,
  /** The service refuses to delete the snapshot before this time, whoever asks. */
  retainedUntil: timestamp,
});
export type CommitAnswer = z.infer<typeof commitAnswerSchema>;
export const missingAnswerSchema = z.object({
  missing: z.array(objectIdSchema).max(MISSING_BATCH),
});
export const remoteEntrySchema = commitAnswerSchema.extend({
  id: remoteIdSchema,
  type: z.enum(['snapshot', 'update']),
});
export type RemoteEntry = z.infer<typeof remoteEntrySchema>;
export const repositoryAnswerSchema = z.object({
  usedBytes: z.number().int().nonnegative().safe(),
  /** Newest first. */
  entries: z.array(remoteEntrySchema).max(10000),
});
export type RepositoryAnswer = z.infer<typeof repositoryAnswerSchema>;

const knownCodes = [
  'unauthorized',
  'not_entitled',
  'quota_exceeded',
  'missing_objects',
  'post_quantum_required',
  'invalid_request',
  'not_found',
  'conflict',
  'rate_limited',
  'unavailable',
] as const;
export type RemoteBackupErrorCode =
  | (typeof knownCodes)[number]
  /** Raised here: no connection, no hybrid key exchange, or an answer outside the contract. */
  | 'unreachable'
  | 'insecure_transport'
  | 'invalid_answer'
  /** The token request: the ID belongs to another subscription, as after a new key. */
  | 'foreign_repository';
export function remoteErrorCode(body: unknown, status: number): RemoteBackupErrorCode {
  const code = z.object({ code: z.enum(knownCodes) }).safeParse(body);
  if (code.success) return code.data.code;
  return status === 401 ? 'unauthorized' : status >= 500 ? 'unavailable' : 'invalid_answer';
}
/** Carries a fixed code only: a service message must not reach the log or the app. */
export class RemoteBackupError extends Error {
  constructor(
    readonly code: RemoteBackupErrorCode,
    options?: ErrorOptions,
  ) {
    super(`Remote backup failed: ${code}`, options);
    this.name = 'RemoteBackupError';
  }
}
