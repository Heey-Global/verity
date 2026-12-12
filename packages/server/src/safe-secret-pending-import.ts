import {
  deviceSignedApprovalSchema,
  positiveVersionSchema,
  safeImportEnvelopeSchema,
  safeKeyOwnerSchema,
  secretContractIdSchema,
} from '@verity/secret-contracts';
import type { EventStore, SafeSecretChangeRecorder } from '@verity/store';
import { SafeApprovalRefusedError, SafeKeyringError } from '@verity/vault';
import { z } from 'zod';

import type { SafeStorageClient } from './secret-access.js';

/**
 * A protected secret's new value (ADR 0038) passes two commits: the Safe records the
 * signed version first, then the Server stores the sealed value. Should the second fail,
 * the Safe already refuses the older stored value, and a fresh attempt is refused as
 * stale. The Server therefore keeps the import, which holds no plaintext, until the value
 * is stored, and replays it with the same statement: the Safe recognises its receipt and
 * returns the same sealed value.
 */
export const pendingImportSchema = z
  .object({
    version: positiveVersionSchema,
    /** The signed binding's name and owner, replayed verbatim rather than read again. */
    name: z.string().min(1),
    owner: safeKeyOwnerSchema,
    importKeyId: secretContractIdSchema,
    envelope: safeImportEnvelopeSchema,
    approval: deviceSignedApprovalSchema,
    /** The person whose change it is, recorded when it is stored. */
    updatedBy: z.string().min(1),
  })
  .strict();
export type PendingImport = z.infer<typeof pendingImportSchema>;

/** Refusals after which a busy or damaged Safe may still accept the import later. */
const RETRYABLE = new Set(['busy', 'damaged', 'unavailable', 'project-stopped']);

/**
 * The Safe committed nothing: it refused for good, or, on the first attempt, could not
 * even open the value. On a replay a keyring error says nothing about the earlier one.
 */
export function importNeverCommitted(error: unknown, firstAttempt = false): boolean {
  return (
    (error instanceof SafeApprovalRefusedError && !RETRYABLE.has(error.reason)) ||
    (firstAttempt && error instanceof SafeKeyringError)
  );
}

export function createPendingImports(deps: {
  store: Pick<EventStore, 'safeSecrets'>;
  safe: Pick<SafeStorageClient, 'importValue'>;
  record: (userId: string) => SafeSecretChangeRecorder;
}) {
  const { safeSecrets } = deps.store;
  const pendingImports = {
    /**
     * Stores an import the Safe may have committed but the Server has not, or drops one
     * the Safe will never commit. Throws when the Safe is not reachable or busy; the
     * import then stays for the next attempt.
     */
    async resume(projectId: string, secretId: string): Promise<void> {
      const raw = await safeSecrets.pendingImport(projectId, secretId);
      if (raw === undefined) return;
      const current = await safeSecrets.get(projectId, secretId);
      if (current === undefined) return;
      const pending = pendingImportSchema.safeParse(raw);
      // Kept when unreadable, as by an older or newer Server: it may be the only copy of a
      // value the Safe committed, and a change of this secret then waits for an operator.
      if (!pending.success) throw new Error('pending secret import unreadable');
      // Not for the next version: stored meanwhile, or never committed under this one.
      if (pending.data.version !== current.version + 1) {
        await safeSecrets.clearPendingImport(projectId, secretId, current.version);
        return;
      }
      const ownerKey = await safeSecrets.ownerKey(current.owner);
      // Without the owner's key nothing can be stored; the import waits for an operator.
      if (ownerKey === undefined) throw new Error('secret owner key missing');
      const { version, name, owner, importKeyId, envelope, approval, updatedBy } = pending.data;
      let imported;
      try {
        imported = await deps.safe.importValue({
          binding: {
            projectId,
            secretId,
            name,
            owner,
            version,
            importKeyId,
          },
          envelope,
          ownerKey,
          approval,
        });
      } catch (error) {
        // A replay of a committed value is answered from the Safe's receipt before any
        // expiry or replay check (safe-approval-devices.test.ts, "retains the version
        // fence on reset"), so a refusal here means it was never committed.
        if (importNeverCommitted(error))
          await safeSecrets.clearPendingImport(projectId, secretId, current.version);
        throw error;
      }
      await safeSecrets.replace({
        projectId,
        id: secretId,
        expectedVersion: current.version,
        updatedBy,
        sealed: imported.sealed,
        record: deps.record(updatedBy),
      });
    },

    /**
     * Resumes every waiting import, as after a Server restart, each inside `lock` so it
     * never runs beside a request for the same secret. Never throws.
     */
    async sweep(
      lock: (projectId: string, secretId: string, step: () => Promise<void>) => Promise<void> = (
        _projectId,
        _secretId,
        step,
      ) => step(),
    ): Promise<void> {
      let waiting: { projectId: string; id: string }[];
      try {
        waiting = await safeSecrets.withPendingImports();
      } catch {
        return;
      }
      for (const { projectId, id } of waiting)
        await lock(projectId, id, () => pendingImports.resume(projectId, id)).catch(
          () => undefined,
        );
    },
  };
  return pendingImports;
}

export type PendingImports = ReturnType<typeof createPendingImports>;
