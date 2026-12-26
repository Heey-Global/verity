import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { inspectCompact, stageInspectedCompact } from './compact-restore.js';
import { openBackupPath } from './git.js';
import { validateRepositoryName } from './format.js';
import { readBounded, readSnapshot } from './repository.js';
import { stageSnapshot } from './staging.js';
import type { BackupManifest } from './format.js';
import type { RestoreSelection } from './restore-job.js';

export type RecoveryManifest =
  BackupManifest | (Omit<BackupManifest, 'format' | 'files'> & { format: 2 });
type Selection = Omit<RestoreSelection, 'newIdentity'>;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// A version is selected before authentication. Never retry a failed read against another format.
export async function readRecovery(selection: Selection, key: string, signal?: AbortSignal) {
  const { source, repository, sequence, kind } = selection;
  if (selection.format === 2) {
    const input = { base: source, name: repository, sequence, key, ...(signal ? { signal } : {}) };
    const plan = await inspectCompact(input);
    const { manifest: root, metadata: capture, header, files, total, database } = plan;
    if (
      root.kind !== kind ||
      root.capturedAt !== capture.databaseAt ||
      typeof header.schema !== 'string'
    )
      throw new Error('Compact snapshot selection mismatch');
    const manifest = { ...root, release: header.release, schema: header.schema, capture };
    return {
      manifest,
      files,
      total,
      database,
      hash: hash(root),
      stage: async (destination: string, liveRoot?: string, onGit?: () => Promise<void>) => {
        const tree = await stageInspectedCompact(
          { ...input, destination, ...(onGit ? { onGit } : {}) },
          plan,
          liveRoot,
        );
        return { tree: tree.root, dispose: tree.dispose };
      },
    };
  }
  if (selection.format !== undefined && selection.format !== 1)
    throw new Error('Unsupported backup format');
  const repositories = join(source, 'repositories');
  const manifest = await readSnapshot(repositories, repository, sequence, key, kind, signal);
  let total = 0n,
    database = 0n;
  for (const file of manifest.files)
    for (const object of file.objects) {
      total += BigInt(object.plaintextBytes);
      if (file.path.startsWith('database/')) database += BigInt(object.plaintextBytes);
    }
  return {
    manifest,
    files: manifest.files.length,
    total,
    database,
    hash: hash(manifest),
    stage: async (destination: string) => {
      const tree = await stageSnapshot(destination, repositories, manifest, key, signal);
      return { tree, dispose: () => rm(tree, { recursive: true, force: true }) };
    },
  };
}

// Keep both intermediate directories pinned while opening the bounded key bundle.
export async function readRecoveryKeys(source: string, repository: string) {
  validateRepositoryName(repository);
  const directory = await openBackupPath(source, 'repositories/' + repository, true);
  try {
    return await readBounded('/proc/self/fd/' + String(directory.fd) + '/keys', 16384);
  } finally {
    await directory.close();
  }
}
