import type { PoolClient } from 'pg';
import { statfs } from 'node:fs/promises';
import { recoverHostKeys } from './crypto.js';
import { type BackupDatabaseCatalog, importDatabaseExport } from './database.js';
import type { BackupKind } from './format.js';
import { openBackupPath } from './git.js';
import { prepareRestoredGit } from './restore-git.js';
import { verifyRestoredIdentity } from './restore-identity.js';
import { readRevocations } from './revocations.js';
import { readRecoveryKeys, readRecovery, type RecoveryManifest } from './recovery-source.js';
import type { ProbePhase } from './probe-jobs.js';

export interface BackupProbeOptions {
  signal?: AbortSignal;
  phase?: (phase: ProbePhase) => Promise<void>;
  format?: 1 | 2;
  backupRoot: string;
  repository: string;
  sequence: number;
  kind: BackupKind;
  recoveryKey: string;
  stagingParent: string;
  architecture: 'amd64' | 'arm64';
  /** Resolve the signed image and prove native architecture/schema support before allocating staging. */
  checkRelease: (manifest: RecoveryManifest, architecture: 'amd64' | 'arm64') => Promise<void>;
  /** Must create a disposable DB, migrate using the pinned image, and drop it in finally. */
  withDatabase: (
    manifest: RecoveryManifest,
    estimatedBytes: bigint,
    run: (client: PoolClient) => Promise<void>,
  ) => Promise<void>;
}
export interface BackupProbeResult {
  format: 1 | 2;
  repository: string;
  sequence: number;
  finishedAt: string;
  capturedAt?: number;
  deploymentId: string;
  files: number;
  plaintextBytes: string;
  warnings: string[];
  revocationFindings: string[];
}

/** Authenticate and restore everything in disposable resources; no live state or identity writes. */
export async function probeSnapshot(options: BackupProbeOptions): Promise<BackupProbeResult> {
  options.signal?.throwIfAborted();
  const phase = async (value: ProbePhase) => {
    options.signal?.throwIfAborted();
    await options.phase?.(value);
  };
  const snapshot = await readRecovery(
    {
      source: options.backupRoot,
      repository: options.repository,
      sequence: options.sequence,
      kind: options.kind,
      ...(options.format === undefined ? {} : { format: options.format }),
    },
    options.recoveryKey,
    options.signal,
  );
  const { manifest, total, database } = snapshot;
  if (!manifest.capture) throw new Error('Snapshot has no recoverable installation inventory');
  await phase('release');
  await options.checkRelease(manifest, options.architecture);
  const keys = await readRecoveryKeys(options.backupRoot, manifest.repository);
  await recoverHostKeys(options.recoveryKey, keys, options.signal);
  const filesystem = await statfs(options.stagingParent, { bigint: true });
  if (filesystem.bavail * filesystem.bsize < total + 64n * 1024n * 1024n)
    throw new Error('Insufficient restore probe staging space');
  await phase('staging');
  const { tree: stage, dispose } = await snapshot.stage(options.stagingParent, undefined, () =>
    phase('git'),
  );
  try {
    // The entire snapshot is extracted/authenticated even when a component is unused by this release.
    await phase('identity');
    const identity = await verifyRestoredIdentity(stage, options.recoveryKey, options.signal);
    const deploymentId = identity.deploymentId;
    identity.caPrivateKey.fill(0);
    if (manifest.format === 1) await phase('git');
    const warnings =
      manifest.format === 2
        ? []
        : await prepareRestoredGit(stage, manifest.capture, stage, options.signal);
    if (warnings.length) throw new Error('Restore probe found incomplete Git history');
    const catalogFile = await openBackupPath(stage, 'database/catalog.json', false);
    let catalog: BackupDatabaseCatalog;
    try {
      const info = await catalogFile.stat();
      if (info.size > 8 * 1024 * 1024) throw new Error('Backup database catalog exceeds limit');
      const bytes = Buffer.alloc(info.size + 1);
      const { bytesRead } = await catalogFile.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== info.size) throw new Error('Backup database catalog changed');
      catalog = JSON.parse(bytes.subarray(0, bytesRead).toString()) as BackupDatabaseCatalog;
    } finally {
      await catalogFile.close();
    }
    if (manifest.format === 2 && catalog.capturedAt !== manifest.capturedAt)
      throw new Error('Compact database snapshot mismatch');
    let imported = false;
    await phase('database');
    await options.withDatabase(manifest, database * 3n, async (client) => {
      if (imported) throw new Error('Restore probe database callback invoked twice');
      await importDatabaseExport(
        client,
        catalog,
        async function* (path) {
          const file = await openBackupPath(stage, path, false);
          try {
            // Explicit bounded reads avoid sharing a FileHandle's lifetime with
            // an autoClose:false stream while COPY waits for source completion.
            for (;;) {
              options.signal?.throwIfAborted();
              const bytes = Buffer.alloc(256 * 1024);
              const { bytesRead } = await file.read(bytes, 0, bytes.length, null);
              if (!bytesRead) break;
              yield bytes.subarray(0, bytesRead);
            }
          } finally {
            await file.close();
          }
        },
        options.signal,
      );
      imported = true;
    });
    if (!imported) throw new Error('Restore probe database import did not complete');
    await phase('revocations');
    const journal = await readRevocations(
      options.backupRoot,
      options.recoveryKey,
      options.signal,
      new Set(),
    );
    options.signal?.throwIfAborted();
    return {
      format: manifest.format,
      repository: manifest.repository,
      sequence: manifest.sequence,
      finishedAt: new Date().toISOString(),
      capturedAt: Date.parse(manifest.capturedAt),
      deploymentId,
      files: snapshot.files,
      plaintextBytes: total.toString(),
      warnings,
      revocationFindings: journal.findings,
    };
  } finally {
    await dispose();
  }
}
