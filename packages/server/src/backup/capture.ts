import { CompactProgress } from './compact-progress.js';
import { CompactEstimate } from './compact-space.js';
import { trackedBytes } from './compact-index.js';
import { CheckoutIssues } from './compact-issues.js';
import { publishCompact, type CompactOutput } from './compact-capture.js';
import type { CompactRoot } from './compact-format.js';
import { BackupFileChangedError } from './capture-errors.js';
import { withBackupWork } from './priority.js';
import { constants } from 'node:fs';
import { Readable } from 'node:stream';
import { open, rm, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { beginDatabaseExport } from './database.js';
import { captureTree } from './filesystem.js';
import { GitSourceError, freezeGitDirectory, type FrozenGit } from './git.js';
import { BackupLifecycleCoordinator } from './lifecycle.js';
import { type BackupRepository, type CaptureEntry } from './repository.js';
import { type BackupKind, type BackupManifest } from './format.js';
import { type CaptureMetadata, captureMetadataSchema } from './capture-metadata.js';
import type { BackupDestination } from './destination.js';
import { withCaptureStaging } from './capture-staging.js';
import { openCaIdentityReceipt } from './identity-receipt.js';
import { validateReadableIdentity } from './restore-identity.js';

const IDENTITY_FILES = [
  'deployment-id',
  'pairing-identity.pem',
  'tls-key.pem',
  'tls-cert.pem',
  'tls-ca-cert.pem',
] as const;
const DATA_SCOPES = ['workspaces', 'sessions', 'knowledge'] as const;
export interface CaptureInventory {
  projects: Omit<CaptureMetadata['projects'][number], 'bytes'>[];
  activeTurns: string[];
}
export interface CompleteCaptureOptions {
  onGitCheck?: (
    projectId: string,
    reason: import('./git.js').GitCheckReason,
    outputTruncated: boolean,
  ) => void;
  onCompact?: (progress: CompactProgress) => void;
  onStage?: (stage: import('./diagnostics.js').CaptureStage) => void;
  root: string;
  identityRoot: string;
  caCiphertext: string;
  installationId: string;
  keyGeneration: number;
  image: string;
  release: string;
  schema: string;
  architecture: 'amd64' | 'arm64';
  kind: BackupKind;
  connect: () => Promise<PoolClient>;
  repository: BackupRepository;
  lifecycle: BackupLifecycleCoordinator;
  destination: BackupDestination;
  /** Read through this same dedicated snapshot client before opening a COPY stream. */
  inventory: (client: PoolClient, compact?: boolean) => Promise<CaptureInventory>;
  /** Persisted project bookkeeping; never trust a sandbox marker or inode as identity. */
  repoKey: (projectId: string, path: string) => Promise<string>;
  signal: AbortSignal;
  deadline?: number;
  onEstimate?: (bytes: bigint) => Promise<void>;
}

async function bytesAt(path: string, maximum: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size > maximum) throw new Error('Invalid backup identity file');
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (
      BigInt(size) !== before.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    )
      throw new Error('Identity changed during capture');
    return bytes.subarray(0, size);
  } finally {
    await file.close();
  }
}

/** One DB snapshot, short Git barrier, and project copy leases lasting through immutable publication. */
export async function captureInstallation(
  options: CompleteCaptureOptions,
): Promise<BackupManifest> {
  options.signal.throwIfAborted();
  return withBackupWork(() =>
    withCaptureStaging(options.root, (run) => captureInRun(options, run)),
  );
}

export function captureCompactInstallation(options: CompleteCaptureOptions, output: CompactOutput) {
  delete output.metrics;
  delete output.progress;
  options.signal.throwIfAborted();
  return withBackupWork(() =>
    withCaptureStaging(options.root, (run) => {
      const progress = new CompactProgress();
      output.progress = progress;
      options.onCompact?.(progress);
      return captureInRun(
        {
          ...options,
          onEstimate: async (bytes) => {
            progress.estimate = bytes;
            await options.onEstimate?.(bytes);
          },
        },
        run,
        output,
      );
    }),
  );
}
function captureInRun(options: CompleteCaptureOptions, run: string): Promise<BackupManifest>;
function captureInRun(
  options: CompleteCaptureOptions,
  run: string,
  output: CompactOutput,
): Promise<CompactRoot>;
async function captureInRun(
  options: CompleteCaptureOptions,
  run: string,
  output?: CompactOutput,
): Promise<BackupManifest | CompactRoot> {
  const scopes: string[] = [...DATA_SCOPES];
  if (output) {
    try {
      await lstat(join(options.root, 'archives'));
      scopes.push('archives');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const { signal, lifecycle } = options;
  signal.throwIfAborted();
  options.onStage?.('destination');
  await options.destination.assertWritable();
  const startedAt = new Date().toISOString();
  const barrierStarted = performance.now();
  let database: Awaited<ReturnType<typeof beginDatabaseExport>> | undefined;
  let release: (() => void) | undefined;
  const frozen: { path: string; projectId: string; repoKey: string; copy: FrozenGit }[] = [];
  const metadata: CaptureMetadata = {
    startedAt,
    finishedAt: startedAt,
    databaseAt: startedAt,
    barrierMs: 0,
    sourceRoot: options.root,
    architecture: options.architecture,
    image: options.image,
    scope: ['database', ...DATA_SCOPES, 'identity'],
    activeTurns: [],
    projects: [],
    exclusions: [],
    warnings: [],
    identity: [...IDENTITY_FILES],
    caKey: {
      installationId: options.installationId,
      keyGeneration: options.keyGeneration,
      path: 'identity/ca-key.age',
    },
    git: [],
  };
  const deadline =
    options.deadline ?? performance.now() + (options.kind === 'pre-update' ? 1 : 6) * 3600000;
  const issues = new CheckoutIssues(signal);
  const size = output ? new CompactEstimate() : undefined;
  let databaseBytes = 0n;
  const space = output?.store.spaceGuard(options.destination, run);
  const notify = async (bytes: bigint, details: import('./compact-space.js').EstimateDetails) => {
    if (output?.progress) output.progress.details = details;
    await options.onEstimate?.(bytes);
  };

  const discoveries = new Map<string, 'directory' | 'file' | 'symlink'>();
  try {
    const lease = await lifecycle.beginCapture(async () => {
      signal.throwIfAborted();
      // Keep discovery inside the lifecycle barrier, but delay the MVCC
      // snapshot until the advisory filesystem walk is complete.
      let estimate = 0n;
      options.onStage?.('files');
      for (const scope of scopes) {
        const work = !output || scope === 'workspaces' || scope === 'sessions';
        for await (const entry of captureTree(join(options.root, scope), {
          signal,
          prefix: scope,
          compactRestore: !!output,
          excludeRegenerable: work,
          skipExcludedSize: true,
          ...(output && work
            ? {
                onSourceFailure: (path: string, error: unknown) => {
                  size?.incomplete();
                  issues.source(path, error);
                },
              }
            : {}),
          onExcluded: (path) => size?.account(path),
          ...(work ? { onGit: (path, kind) => discoveries.set(path, kind) } : {}),
        })) {
          signal.throwIfAborted();
          size?.add(entry);
          if (entry.kind !== 'directory' && entry.kind !== 'symlink')
            estimate += entry.sizeBytes ?? 0n;
        }
      }
      signal.throwIfAborted();
      if (size) {
        options.onStage?.('git');
        await size.measureGit(options.root, discoveries, issues, signal);
      }
      options.onStage?.('database');
      const client = await options.connect();
      database = await beginDatabaseExport(client, { signal, deadline });
      metadata.databaseAt = database.catalog.capturedAt;
      options.onStage?.('inventory');
      const inventory = await options.inventory(client, !!output);
      metadata.projects = inventory.projects.map((project) => ({
        ...project,
        bytes: '0',
        warnings: [
          ...project.warnings,
          'Writable container layers, in-container services, external custom mounts and agent gateway sign-ins are not included.',
        ],
      }));
      metadata.activeTurns = inventory.activeTurns;
      options.onStage?.('database');

      const databaseSize = await client.query<{ bytes: string }>(
        'SELECT pg_database_size(current_database())::text AS bytes',
      );
      databaseBytes = BigInt(databaseSize.rows[0]!.bytes);
      estimate += databaseBytes;
      if (output && size && space) {
        options.onStage?.('destination');
        await space.start(size, databaseBytes, notify, options.root);
      }
      options.onStage?.('git');
      for (const [gitPath, kind] of discoveries) {
        signal.throwIfAborted();
        if (kind === 'file') continue; // Restored pointers are checked again before any Git command.
        const project = metadata.projects.find((candidate) =>
          candidate.paths.some((path) => gitPath.startsWith(path + '/')),
        );
        if (!project) {
          throw new Error('Git directory has no captured project ownership');
        }
        const repoKey = await options.repoKey(project.id, gitPath);
        if (kind === 'symlink') {
          if (output) {
            issues.add(gitPath, 'invalid-git');
            continue;
          }
          metadata.git.push({
            repoKey,
            projectId: project.id,
            path: gitPath,
            status: 'not-validated',
            findings: ['symlink:.git omitted'],
            pointers: [],
          });
          continue;
        }
        let copy: FrozenGit;
        try {
          copy = await freezeGitDirectory(
            options.root,
            gitPath,
            run,
            project.paths,
            signal,
            !!output,
            space?.charge,
          );
        } catch (error) {
          if (!output || !(error instanceof GitSourceError)) throw error;
          issues.source(gitPath, error.original);
          size?.attempted(gitPath);
          continue;
        }
        if (copy.stagedBytes !== undefined) {
          size?.recordFreeze(copy.stagedBytes);
          output?.progress?.copied(copy.stagedBytes);
        }
        size?.attempted(gitPath);
        if (size) await space?.recheck(size, databaseBytes, notify);
        if (copy.check)
          options.onGitCheck?.(project.id, copy.check.reason, copy.check.outputTruncated);
        if (!output)
          for await (const entry of captureTree(copy.directory, {
            signal,
            prefix: 'estimate',
            compactRestore: !!output,
            excludeRegenerable: false,
            onExcluded: () => undefined,
          }))
            if (entry.kind !== 'directory' && entry.kind !== 'symlink')
              estimate += entry.sizeBytes ?? 0n;
        frozen.push({ path: gitPath, projectId: project.id, repoKey, copy });
      }
      options.onStage?.('destination');
      if (output && size && space) {
        size.reference(
          await trackedBytes(options.root, frozen, (path) => discoveries.has(path), signal),
        );
        output.metrics = await space.plan(size, databaseBytes, notify);
      } else {
        await options.onEstimate?.(estimate);
        await options.destination.assertWritable(estimate);
      }
      metadata.barrierMs = performance.now() - barrierStarted;
      return { projectIds: metadata.projects.map((project) => project.id), value: undefined };
    });
    release = lease.release;
    options.onStage?.('git');
    for (const git of frozen) {
      for (let attempt = 1; git.copy.status === 'unstable' && attempt < 3; attempt++) {
        signal.throwIfAborted();
        const old = git.copy;
        try {
          git.copy = await lifecycle.refreeze(() =>
            freezeGitDirectory(
              options.root,
              git.path,
              run,
              metadata.projects.find((project) => project.id === git.projectId)!.paths,
              signal,
              !!output,
              space?.charge,
            ),
          );
        } catch (error) {
          if (!output || !(error instanceof GitSourceError)) throw error;
          issues.source(git.path, error.original);
          break;
        }
        await rm(old.directory, { recursive: true, force: true });
        if (size && output && space && git.copy.stagedBytes !== undefined) {
          size.recordFreeze(git.copy.stagedBytes, old.stagedBytes);
          // A complete retry can use more disk than a partial copy even when
          // both fit the original estimate. Check current free space again.
          output.metrics = await space.plan(size, databaseBytes, notify);
        }
        if (git.copy.check)
          options.onGitCheck?.(
            git.projectId,
            git.copy.check.reason,
            git.copy.check.outputTruncated,
          );
      }
      if (output && git.copy.status !== 'validated')
        issues.add(git.path, git.copy.status === 'unstable' ? 'unstable' : 'invalid-git');
      metadata.git.push({
        repoKey: git.repoKey,
        projectId: git.projectId,
        path: git.path,
        status: git.copy.status,
        findings: git.copy.findings,
        pointers: git.copy.pointers,
      });
    }
    const onExcluded = (path: string, bytes: bigint): void => {
      if (metadata.exclusions.length >= 50000)
        throw new Error('Backup exclusion count exceeds limit');
      metadata.exclusions.push({ path, bytes: String(bytes) });
    };
    async function* entries(): AsyncGenerator<CaptureEntry> {
      options.onStage?.('database');
      yield* database!.files;
      // COPY is fully consumed before opening live file sources; all project leases remain held.
      options.onStage?.('files');
      for (const scope of DATA_SCOPES)
        yield* captureTree(join(options.root, scope), {
          signal,
          prefix: scope,
          excludeRegenerable: true,
          onExcluded,
          onExcludedSizeLimit: () =>
            metadata.warnings.push(
              'Excluded sizes for ' +
                scope +
                ' are lower bounds because the counting limit was reached.',
            ),
          onGit: (path, kind) => {
            if (discoveries.get(path) !== kind) throw new BackupFileChangedError();
            discoveries.delete(path);
          },
        });
      if (discoveries.size) throw new BackupFileChangedError();
      for (const git of frozen) {
        yield* captureTree(git.copy.git, {
          signal,
          prefix: `git/${git.repoKey}/git`,
          excludeRegenerable: false,
          onExcluded,
        });
        yield* captureTree(git.copy.userFiles, {
          signal,
          prefix: `git/${git.repoKey}/user-files`,
          excludeRegenerable: false,
          onExcluded,
        });
      }
      yield* identityEntries();
    }
    async function* identityEntries(): AsyncGenerator<CaptureEntry> {
      options.onStage?.('identity');
      const identity = new Map<string, Buffer>();
      for (const name of IDENTITY_FILES)
        identity.set(name, await bytesAt(join(options.identityRoot, name), 1024 * 1024));
      validateReadableIdentity(identity);
      const encryptedCa = openCaIdentityReceipt(
        await bytesAt(options.caCiphertext, 384 * 1024),
        identity.get('tls-ca-cert.pem')!,
        options.installationId,
        options.keyGeneration,
        options.repository.host.recipient,
      );
      identity.set('ca-key.age', encryptedCa);
      for (const [name, bytes] of output
        ? [...identity].sort(([a], [b]) => (a < b ? -1 : 1))
        : identity) {
        yield { path: `identity/${name}`, mode: 0o600, source: Readable.from([bytes]) };
      }
    }
    if (output)
      return await publishCompact(
        options,
        output,
        run,
        metadata,
        frozen,
        discoveries,
        issues,
        space!,
        database!.files,
        identityEntries,
        scopes,
      );
    async function* measured(): AsyncGenerator<CaptureEntry> {
      for await (const entry of entries()) {
        signal.throwIfAborted();
        if (entry.kind === 'directory' || entry.kind === 'symlink') {
          yield entry;
          continue;
        }
        let size = 0n;
        const source = entry.source;
        const project =
          metadata.projects.find((candidate) =>
            candidate.paths.some((path) => entry.path.startsWith(path + '/')),
          ) ??
          metadata.projects.find((candidate) =>
            frozen.some(
              (git) =>
                git.projectId === candidate.id && entry.path.startsWith(`git/${git.repoKey}/`),
            ),
          );
        yield {
          ...entry,
          source: async function* (attempt: number) {
            size = 0n;
            for await (const bytes of typeof source === 'function' ? source(attempt) : source) {
              signal.throwIfAborted();
              size += BigInt(bytes.byteLength);
              yield bytes;
            }
          },
        };
        if (project) project.bytes = String(BigInt(project.bytes) + size);
      }
    }
    options.onStage?.('publication');
    return await options.repository.capture(
      measured(),
      {
        release: options.release,
        schema: options.schema,
        capturedAt: metadata.databaseAt,
        kind: options.kind,
      },
      () => {
        signal.throwIfAborted();
        options.onStage?.('publication');
        metadata.finishedAt = new Date().toISOString();
        for (const project of metadata.projects)
          if (BigInt(project.bytes) > 2n * 1024n ** 3n)
            project.warnings.push('Captured project data exceeds 2 GB.');
        return captureMetadataSchema.parse(metadata);
      },
      signal,
    );
  } finally {
    try {
      await database?.close();
    } finally {
      release?.();
    }
  }
}
