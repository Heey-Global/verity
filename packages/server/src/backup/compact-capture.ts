import { gitFileTarget } from './restore-git.js';
import { openBackupPath } from './git.js';
import { compactMetadataSchema } from './capture-metadata.js';
import { join } from 'node:path';
import type { CompleteCaptureOptions } from './capture.js';
import type { CaptureMetadata } from './capture-metadata.js';
import type { CaptureEntry } from './repository.js';
import type { CompactRecord } from './compact-format.js';
import type { CompactStore } from './compact-store.js';
import { CompactIndex, type Freeze } from './compact-index.js';
import { compactFile } from './compact-file.js';
import { captureTree } from './filesystem.js';
import { BackupFileChangedError } from './capture-errors.js';

export interface CompactOutput {
  store: CompactStore;
  sequence: number;
}

export async function publishCompact(
  options: CompleteCaptureOptions,
  output: CompactOutput,
  run: string,
  metadata: CaptureMetadata,
  frozen: Freeze[],
  discoveries: Map<string, string>,
  database: AsyncIterable<CaptureEntry>,
  identity: () => AsyncIterable<CaptureEntry>,
  scopes: readonly string[],
) {
  const { signal, release, schema, kind } = options;
  const { startedAt, databaseAt, barrierMs, sourceRoot, architecture, image, caKey } = metadata;
  compactMetadataSchema.parse({ ...metadata, activeTurns: [] });
  const index = new CompactIndex(run);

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
      if (file.kind === 'directory') yield { type: 'directory', path: file.path, mode: file.mode };
      else if (file.kind === 'symlink')
        yield { type: 'link', path: file.path, target: file.target };
      else {
        const pointer = work && file.path.endsWith('/.git');
        if (pointer && (!file.sizeBytes || file.sizeBytes > 4108n))
          throw new Error('Invalid Git pointer size');
        for await (const item of compactFile(file, run, signal, pointer ? undefined : candidate)) {
          if (pointer && item.type === 'data') {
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
          }

          if (work && (item.type === 'file' || item.type === 'blob')) {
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
    await index.load(sourceRoot, frozen, signal);
    for (const { copy, repoKey } of [...frozen].sort((a, b) => (a.repoKey < b.repoKey ? -1 : 1))) {
      for (const [name, dir] of [
        ['git', copy.git],
        ['user-files', copy.userFiles],
      ] as const)
        yield* encode(
          captureTree(dir, {
            ...common,
            prefix: 'git/' + repoKey + '/' + name,
            excludeRegenerable: false,
            onExcluded: () => {
              throw new Error('Unexpected frozen Git exclusion');
            },
          }),
        );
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
          onExcluded: (path, size) => index.exclude(path, size),
          onExcludedSizeLimit: () => {},
          ...(work
            ? {
                onGit: (path: string, kind: string) => {
                  if (discoveries.get(path) !== kind) throw new BackupFileChangedError();
                  discoveries.delete(path);
                },
              }
            : {}),
        }),
        work,
      );
    }
    if (discoveries.size) throw new BackupFileChangedError();
    yield* index.excluded();
    yield* index.deleted();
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
    yield { type: 'finished', finishedAt: new Date().toISOString() };
    options.onStage?.('publication');
  }
  try {
    return await output.store.write(
      { sequence: output.sequence, capturedAt: databaseAt, kind, complete: true },
      records(),
      signal,
    );
  } finally {
    index.close();
  }
}
