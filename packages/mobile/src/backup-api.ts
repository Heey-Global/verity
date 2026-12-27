import { z } from 'zod';

import { VerityApiError } from './api-error.js';
import {
  createRecoveryKeyTransportKey,
  openRecoveryKey,
  recoveryKeyProof,
  sealRecoveryKey,
  type RandomBytes,
} from './backup-key-transport.js';

export type { RandomBytes } from './backup-key-transport.js';

const gitFailure = z.enum([
  'timeout',
  'signal',
  'missing',
  'not-executable',
  'connectivity',
  'process',
]);
export const backupDiagnosticSchema = z.object({
  stage: z.string().max(32),
  gitReason: gitFailure.optional().catch(undefined),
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
  estimate: z.object({ bytes: byteCount, at: timestamp, stale: z.boolean().optional() }).nullable(),
  nearlyFull: z.boolean().optional(),
  insufficient: z.boolean(),
  blocked: z.boolean(),
  sameDisk: z.boolean().nullable(),
});

/** `blocked` and `code` stay plain strings: a newer server may know more of them. */
const remoteCopySchema = z.object({
  enabled: z.boolean(),
  /** False: this server keeps only the newest and the pre-update backups. */
  localHistory: z.boolean(),
  blocked: z.string().nullable(),
  lastCopy: z.object({ at: timestamp, usedBytes: count.nullable() }).nullable(),
  uploading: z.object({ uploadedBytes: count, totalBytes: count.nullable() }).nullable(),
  failure: z.object({ code: z.string(), since: timestamp }).nullable(),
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
        gitChecks: z
          .array(
            z.object({
              projectRef: z.string().uuid(),
              reason: z.union([gitFailure, z.literal('ok')]),
              outputTruncated: z.boolean(),
            }),
          )
          .max(10)
          .optional()
          .catch(undefined),
      })
      .optional()
      .catch(undefined),
    compact: compactSchema.optional().catch(undefined),
    manual: manualBackupSchema.optional().catch(undefined),
    capturing: z.boolean().optional(),
    keyGeneration: z.number().optional(),
    /** The recovery key only ever travelled sealed; absent from older servers. */
    sealedKey: z.boolean().optional(),
    lastProbe: z
      .object({
        capturedAt: timestamp.optional().catch(undefined),
        finishedAt: z.number(),
        sequence: z.number(),
      })
      .nullable()
      .optional(),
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
    /** Verity Backup; absent while the subscription does not include it. */
    remote: remoteCopySchema.optional().catch(undefined),
    alerts: z.array(z.string()),
  }),
]);
export type BackupStatus = z.infer<typeof backupStatusSchema>;

const sealedKeySchema = z.object({ enc: z.string(), ciphertext: z.string() });
const plainOfferSchema = z.object({
  id: z.string().uuid(),
  recoveryKey: z.string().min(1),
  expiresAt: z.number(),
});
const sealedOfferSchema = z.object({
  id: z.string().uuid(),
  sealedRecoveryKey: sealedKeySchema,
  expiresAt: z.number(),
});
const probeKeySchema = z.object({ id: z.string().uuid(), publicKey: z.string() });

/** A newly generated recovery key, shown once. It becomes active on confirmation. */
export type BackupKeyOffer = z.infer<typeof plainOfferSchema> & {
  /** It arrived sealed for this device, so confirming must not send it back. */
  sealed?: true;
};

type BackupPost = (path: string, body: object) => Promise<unknown>;

/**
 * Asks for a new recovery key, sealed for a key pair made for this request (ADR 0041).
 * A server from before that ignores the public key, or refuses the unknown field with
 * 400, and answers with the key itself.
 */
export async function requestBackupKeyOffer(
  post: BackupPost,
  path: string,
  body: object,
  randomBytes: RandomBytes,
): Promise<BackupKeyOffer> {
  const key = createRecoveryKeyTransportKey(randomBytes);
  try {
    const answer = await post(path, { ...body, sealTo: key.publicKey }).catch((error: unknown) => {
      if (error instanceof VerityApiError && error.status === 400) return post(path, body);
      throw error;
    });
    const sealed = sealedOfferSchema.safeParse(answer);
    if (!sealed.success) return plainOfferSchema.parse(answer);
    const { id, expiresAt, sealedRecoveryKey } = sealed.data;
    const recoveryKey = openRecoveryKey(key, 'offer', id, sealedRecoveryKey);
    return { id, recoveryKey, expiresAt, sealed: true };
  } finally {
    key.secretKey.fill(0);
  }
}

/** Always the "lost" replacement: older snapshots stay readable with the old key. */
export function requestLostKeyReplacement(post: BackupPost, randomBytes: RandomBytes) {
  const body = { reason: 'lost' };
  return requestBackupKeyOffer(post, '/api/backups/key-replacement', body, randomBytes);
}

/** Proves receipt of a sealed key; Verity keeps no copy of the key either way. */
export function backupKeyConfirmation(offer: BackupKeyOffer): object {
  return offer.sealed
    ? { id: offer.id, proof: recoveryKeyProof(offer.id, offer.recoveryKey) }
    : { id: offer.id, recoveryKey: offer.recoveryKey };
}

/** Starts a restore test with the saved key, sealed for a single-use key of the server. */
export async function requestBackupProbe(
  post: BackupPost,
  recoveryKey: string,
  randomBytes: RandomBytes,
): Promise<BackupProbeJob> {
  const answer = await post('/api/backups/probes/key', {}).catch((error: unknown) => {
    // A server from before ADR 0041 has no such route.
    if (error instanceof VerityApiError && error.status === 404) return undefined;
    throw error;
  });
  if (answer === undefined)
    return backupProbeJobSchema.parse(await post('/api/backups/probes', { recoveryKey }));
  const key = probeKeySchema.parse(answer);
  const sealed = sealRecoveryKey(key.publicKey, 'probe', key.id, recoveryKey, randomBytes);
  return backupProbeJobSchema.parse(await post('/api/backups/probes', { keyId: key.id, sealed }));
}

type BackupRequest = (path: string, init: RequestInit) => Promise<Response>;

/** The switch for Verity Backup, bound to the client's `send`. */
export function backupRemoteClient(send: BackupRequest) {
  const json = (method: string, body: object): RequestInit => ({
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return {
    /** Switching on fails with 409 and the reason as its code while something blocks it. */
    setEnabled: async (remote: boolean): Promise<void> => {
      await send('/api/backups/locations', json('PATCH', { remote }));
    },
    /** Whether this server keeps its backup history; the newest backup always stays. */
    setLocalHistory: async (localHistory: boolean): Promise<void> => {
      await send('/api/backups/locations', json('PATCH', { localHistory }));
    },
    /** Skips the waiting time after a failure. */
    retry: async (): Promise<void> => {
      await send('/api/backups/remote/retry', json('POST', {}));
    },
  };
}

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
