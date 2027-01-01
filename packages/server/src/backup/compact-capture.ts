import { WorktreeTotals } from './worktree-totals.js';
import type { CompactSpace, SpaceReport } from './compact-space.js';
import { gitFileTarget } from './restore-git.js';
import { openBackupPath } from './git.js';
import { compactMetadataSchema } from './capture-metadata.js';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { CompleteCaptureOptions } from './capture.js';
import type { CaptureMetadata } from './capture-metadata.js';
import type { CaptureEntry } from './repository.js';
import type { CompactRecord } from './compact-format.js';
import type { CompactStore } from './compact-store.js';
import { CompactIndex, type Freeze } from './compact-index.js';
import { compactFile } from './compact-file.js';
import { captureTree } from './filesystem.js';
import { IncompleteBackupError } from './capture-errors.js';
import type { CheckoutIssues } from './compact-issues.js';

export interface CompactOutput {
  store: CompactStore;
  progress?: import('./compact-progress.js').CompactProgress;
  metrics?: SpaceReport;
  sequence: number;
}

/**
 * Deletes each file of a private copy once the next is asked for, when the backup has all of
 * it. Kept until the end, every repository would take its space twice. Directories stay:
 * checkouts read later are checked against them, and only for whether the one they name exists.
 */
async function* releasing(entries: AsyncIterable<CaptureEntry>, prefix: string, dir: string) {
  for await (const entry of entries) {
    yield entry;
    if (entry.kind !== 'directory') await rm(join(dir, entry.path.slice(prefix.length + 1)));
  }
}

export async function publishCompact(
  options: CompleteCaptureOptions,
  output: CompactOutput,
  run: string,
  metadata: CaptureMetadata,
  frozen: Freeze[],
  discoveries: Map<string, string>,
  issues: CheckoutIssues,
  space: CompactSpace,
  database: AsyncIterable<CaptureEntry>,
  identity: () => AsyncIterable<CaptureEntry>,
  scopes: readonly string[],
) {
  const { signal, release, schema, kind } = options;
  const { startedAt, databaseAt, barrierMs, sourceRoot, architecture, image, caKey } = metadata;
  compactMetadataSchema.parse(metadata);
  const index = new CompactIndex(run, space.charge);
  const totals = new WorktreeTotals();

  const owner = new Map(
    metadata.projects.flatMap((project) => project.paths.map((path) => [path, project] as const)),
  );
  async function* encode(
    entries: AsyncIterable<CaptureEntry>,
    work = false,
  ): AsyncGenerator<CompactRecord> {
    for await (const file of entries) {
      signal.throwIfAborted();

      const candidate = work ? index.consume(file.path) : undefined;
      const rule = totals.rule(file.path);
      if (file.kind === 'directory') yield { type: 'directory', path: file.path, mode: file.mode };
      else if (file.kind === 'symlink')
        yield { type: 'link', path: file.path, target: file.target };
      else {
        const pointer = work && file.path.endsWith('/.git');
        if (pointer && (!file.sizeBytes || file.sizeBytes > 4108n))
          issues.add(file.path, 'invalid-git');
        for await (const item of compactFile(
          file,
          run,
          signal,
          pointer ? undefined : candidate,
          work ? issues.source : undefined,
          space.charge,
          rule,
        )) {
          if (pointer && item.type === 'data' && file.sizeBytes && file.sizeBytes <= 4108n) {
            try {
              const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
                Buffer.from(item.bytes, 'base64'),
              );
              const local = gitFileTarget(metadata, file.path, text, true);
              const repo = frozen.find((g) => local.startsWith(g.path + '/'));
              if (!repo) throw new Error('Unowned Git pointer');
              const target = await openBackupPath(
                repo.copy.git,
                local.slice(repo.path.length + 1),
                true,
              );
              await target.close();
            } catch (error) {
              const code = (error as NodeJS.ErrnoException).code;
              if (
                code &&
                ![
                  'ENOENT',
                  'EACCES',
                  'EPERM',
                  'ELOOP',
                  'ENOTDIR',
                  'ERR_ENCODING_INVALID_ENCODED_DATA',
                ].includes(code)
              )
                throw error;
              issues.add(file.path, 'invalid-git');
            }
          }

          if (work && (item.type === 'file' || item.type === 'blob')) {
            totals.file(file.path, item.size, item.type, !!candidate && !pointer);
            const project = owner.get(file.path.split('/', 2).join('/'));
            if (project) project.bytes = String(BigInt(project.bytes) + BigInt(item.size));
            if (item.type === 'file' && item.size >= 100 * 1024 * 1024)
              yield { type: 'warning', message: 'Large raw file (100 MiB or more): ' + file.path };
          }
          yield item;
        }
      }
    }
  }
  async function* records(): AsyncGenerator<CompactRecord> {
    yield {
      type: 'capture',
      release,
      schema,
      startedAt,
      finishedAt: new Date().toISOString(),
      databaseAt,
      barrierMs,
      sourceRoot,
      architecture,
      image,
      installationId: caKey.installationId,
      keyGeneration: caKey.keyGeneration,
      caKeyPath: caKey.path,
    };
    const common = { signal, compactRestore: true, ordered: index, requireStableIdentity: true };
    if (scopes.includes('archives'))
      yield* encode(
        captureTree(join(sourceRoot, 'archives'), {
          ...common,
          prefix: 'archives',
          excludeRegenerable: false,
          onExcluded: (path, size) => index.exclude(path, size),
        }),
      );
    options.onStage?.('database');
    yield* encode(database);
    options.onStage?.('git');
    await index.load(sourceRoot, frozen, signal, issues.source, (root, key) =>
      totals.register(root, key),
    );
    for (const { copy, repoKey } of [...frozen].sort((a, b) => (a.repoKey < b.repoKey ? -1 : 1))) {
      for (const entry of copy.omitted ?? []) index.exclude(entry.path, entry.size);
      for (const [name, dir] of [
        ['git', copy.git],
        ['user-files', copy.userFiles],
      ] as const) {
        const prefix = 'git/' + repoKey + '/' + name;
        const tree = captureTree(dir, {
          ...common,
          prefix,
          excludeRegenerable: false,
          onExcluded: () => {
            throw new Error('Unexpected frozen Git exclusion');
          },
        });
        yield* encode(releasing(tree, prefix, dir));
      }
    }

    yield* encode(identity());
    options.onStage?.('files');
    for (const scope of [...scopes].sort()) {
      if (scope === 'archives') continue;
      const work = scope === 'workspaces' || scope === 'sessions';
      yield* encode(
        captureTree(join(sourceRoot, scope), {
          ...common,
          prefix: scope,
          excludeRegenerable: work,
          onExcluded: (path, size) => {
            totals.rule(path);
            index.exclude(path, size);
          },
          onExcludedSizeLimit: () => {},
          ...(work
            ? {
                onSourceFailure: issues.source,
                onGit: (path: string, kind: string) => {
                  if (discoveries.get(path) !== kind) issues.add(path, 'unstable');
                  discoveries.delete(path);
                },
              }
            : {}),
        }),
        work,
      );
    }
    for (const path of discoveries.keys()) issues.add(path, 'unstable');
    yield* issues.records(metadata.projects);
    yield* index.excluded();
    for (const item of index.deleted())
      if (item.type === 'deleted' && !issues.has(item.path)) yield item;
    for (const project of metadata.projects) {
      const { id, state, archived, paths, bytes, warnings } = project;
      yield { type: 'project', id, state, archived, size: Number(bytes) };
      for (const path of paths) yield { type: 'ownership', id, path };
      for (const message of warnings) yield { type: 'warning', id, message };
    }
    for (const git of metadata.git) {
      yield {
        type: 'git',
        id: git.projectId,
        path: git.path,
        repoKey: git.repoKey,
        status: git.status,
      };
      for (const pointer of git.pointers) yield { type: 'pointer', git: git.path, ...pointer };
    }
    for (const id of metadata.activeTurns) yield { type: 'turn', id };
    if (output.metrics?.sharedFilesystem)
      yield {
        type: 'warning',
        message:
          'Original data and backup share a filesystem. Disk failure can destroy both copies.',
      };
    yield { type: 'finished', finishedAt: new Date().toISOString() };
    options.onStage?.('publication');
  }
  async function* monitored() {
    for await (const item of records()) {
      output.progress?.observe(item);
      yield item;
    }
  }
  try {
    const snapshot = await output.store.write(
      { sequence: output.sequence, capturedAt: databaseAt, kind },
      monitored(),
      signal,
      space,
    );
    if (output.metrics) output.metrics.addedBytes = space.added;
    output.progress?.published(space.added);
    if (!snapshot.complete) throw new IncompleteBackupError(snapshot.sequence);
    if (output.progress) output.progress.worktrees = totals.read();
    return snapshot;
  } finally {
    index.close();
  }
}
