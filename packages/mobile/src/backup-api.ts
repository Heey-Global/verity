import { z } from 'zod';

export const backupDiagnosticSchema = z.object({
  stage: z.string().max(32),
  reason: z.string().max(40),
});
/** A restore probe as the server reports it. The server keeps no key in it.
 *  `status` and `phase` stay plain strings so a newer server's values do not
 *  make the whole backup status unreadable. */
export const backupProbeJobSchema = z.object({
  id: z.string().uuid(),
  status: z.string(),
  phase: z.string(),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  snapshot: z.unknown(),
  error: z.string().nullable(),
});
export type BackupProbeJob = z.infer<typeof backupProbeJobSchema>;

const timestamp = z.number().int().nonnegative().max(8_640_000_000_000_000);
const byteCount = z.string().max(32).regex(/^\d+$/);
const count = z.number().int().nonnegative().safe();
const compactSchema = z.object({
  direct: count,
  rebuilt: count,
  excluded: count,
  large: count,
  projects: count,
  affected: count,
  directBytes: byteCount,
  rebuiltBytes: byteCount,
  estimate: byteCount.nullable(),
  addedBytes: byteCount.nullable(),
  projectRefs: z.array(z.union([z.string().uuid(), z.string().regex(/^#[1-9]\d{0,15}$/)])).max(10),
  reasons: z.array(z.enum(['invalid-git', 'unstable', 'unreadable'])).max(3),
});
const backupStartSchema = z.object({ startedAt: timestamp });

/** The presence of a valid manual block advertises support for one-time backups. */
const manualBackupSchema = z.object({
  startedAt: timestamp.nullable(),
  nextAttemptAt: timestamp.nullable(),
  availableBytes: byteCount.nullable(),
  estimate: z.object({ bytes: byteCount, at: timestamp }).nullable(),
  insufficient: z.boolean(),
  blocked: z.boolean(),
  sameDisk: z.boolean().nullable(),
});

/** `GET /api/backups/status` (docs/BACKUP_API.md). `reason` stays a plain string:
 *  older servers report reasons this app does not know. */
export const backupStatusSchema = z.discriminatedUnion('available', [
  z.object({ available: z.literal(false), reason: z.string() }),
  z.object({
    available: z.literal(true),
    configured: z.boolean(),
    paused: z.boolean().optional(),
    intervalMs: z.number().optional(),
    lastSuccess: z.number().nullable().optional(),
    attempt: z
      .object({
        startedAt: z.number().int().nonnegative(),
        failure: backupDiagnosticSchema.nullable(),
      })
      .optional()
      .catch(undefined),
    compact: compactSchema.optional().catch(undefined),
    manual: manualBackupSchema.optional().catch(undefined),
    capturing: z.boolean().optional(),
    keyGeneration: z.number().optional(),
    lastProbe: z.object({ finishedAt: z.number(), sequence: z.number() }).nullable().optional(),
    probe: backupProbeJobSchema.nullable().optional(),
    /** The Secret Safe key's escrow for the recovery key. A shape this app does not
     *  know reads as absent rather than making the whole status unreadable. */
    secretsKey: z
      .object({
        escrowedAt: z.number().nullable(),
        current: z.boolean(),
        replacedAt: z.number().nullable(),
        refused: z.boolean().optional(),
      })
      .optional()
      .catch(undefined),
    alerts: z.array(z.string()),
  }),
]);
export type BackupStatus = z.infer<typeof backupStatusSchema>;

/** A newly generated recovery key, shown once. It becomes active on confirmation. */
export const backupKeyOfferSchema = z.object({
  id: z.string().uuid(),
  recoveryKey: z.string().min(1),
  expiresAt: z.number(),
});
export type BackupKeyOffer = z.infer<typeof backupKeyOfferSchema>;

type BackupRequest = (path: string, init: RequestInit) => Promise<Response>;

// Bound the response body too. A transport that ignores abort must not stop
// the status polling loop or cause an automatic retry of the start request.
async function boundedRequest(
  send: BackupRequest,
  path: string,
  init: RequestInit,
): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      send(path, { ...init, signal: controller.signal }).then((response) => response.json()),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('Backup request timed out'));
          controller.abort();
        }, 15000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export async function requestBackupStart(send: BackupRequest) {
  return backupStartSchema.parse(
    await boundedRequest(send, '/api/backups/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }),
  );
}
export async function requestBackupStatus(send: BackupRequest) {
  return backupStatusSchema.parse(
    await boundedRequest(send, '/api/backups/status', { method: 'GET' }),
  );
}
