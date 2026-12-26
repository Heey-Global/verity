import {
  lstat,
  chmod,
  mkdir,
  mkdtemp,
  open,
  opendir,
  rmdir,
  unlink,
  rm,
  statfs,
  symlink,
  type FileHandle,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  MAX_ACTIVE_TURNS,
  compactMetadataSchema,
  type CaptureMetadata,
} from './capture-metadata.js';
import type { CompactRecord } from './compact-format.js';
import { readCompact } from './compact-store.js';
import { restoreBlobs } from './compact-blobs.js';
import { prepareRestoredGit } from './restore-git.js';

type Header = Extract<CompactRecord, { type: 'capture' }>;
type BlobRecord = Extract<CompactRecord, { type: 'blob' }>;
type Source = {
  onGit?: () => Promise<void>;
  base: string;
  name: string;
  sequence: number;
  key: string;
  destination: string;
  signal?: AbortSignal;
};

export function checkCompactSpace(
  bytes: bigint,
  inodes: bigint,
  space: { bavail: bigint; bsize: bigint; files: bigint; ffree: bigint },
) {
  if (bytes + 64n * 1024n * 1024n > space.bavail * space.bsize)
    throw new Error('Insufficient compact restore space');
  if (space.files && inodes + 128n > space.ffree)
    throw new Error('Insufficient compact restore inodes');
}

// Keep only project and repository topology in memory. Payload records and
// exclusions may number in the millions and are never collected in arrays.
export async function inspectCompact(source: Omit<Source, 'destination'>) {
  const { base, name, sequence, key, signal } = source;
  const activeTurns: string[] = [];
  let files = 0,
    total = 0n,
    database = 0n;
  let bytes = 0n,
    inodes = 0n;
  const projects = new Map<string, Record<string, unknown> & { paths: string[] }>();
  const repositories = new Map<string, CaptureMetadata['git'][number]>();
  let header: Header | undefined;
  let previous: string[] = [];

  const manifest = await readCompact(
    base,
    name,
    sequence,
    key,
    (item, complete) => {
      if (!complete) throw new Error('Incomplete compact snapshot');
      if (item.type === 'capture') {
        if (name !== item.installationId + '-r' + item.keyGeneration)
          throw new Error('Wrong compact installation');
        header = item;
      }
      if (!header) throw new Error('Missing compact capture header');
      switch (item.type) {
        case 'turn':
          if (activeTurns.length >= MAX_ACTIVE_TURNS)
            throw new Error('Restore active turn limit exceeded');
          activeTurns.push(item.id);
          break;
        case 'finished':
          header.finishedAt = item.finishedAt;
          break;
        case 'project':
          if (projects.has(item.id)) throw new Error('Duplicate compact project');
          projects.set(item.id, {
            id: item.id,
            state: item.state,
            archived: item.archived,
            paths: [],
            bytes: String(item.size),
            warnings: [],
          });
          break;
        case 'ownership': {
          const project = projects.get(item.id);
          if (!project || item.path.split('/').includes('.git'))
            throw new Error('Invalid compact ownership');
          project.paths.push(item.path);
          break;
        }
        case 'git':
          if (
            repositories.has(item.path) ||
            item.status !== 'validated' ||
            dirname(item.path).split('/').includes('.git')
          )
            throw new Error('Invalid compact Git inventory');
          repositories.set(item.path, {
            projectId: item.id,
            path: item.path,
            repoKey: item.repoKey,
            status: item.status,
            pointers: [],
            findings: [],
          });
          break;
        case 'pointer': {
          const repo = repositories.get(item.git);
          if (!repo) throw new Error('Missing compact repository');
          repo.pointers.push({ path: item.path, target: item.target });
          break;
        }
        case 'file':
        case 'blob':
        case 'directory':
        case 'link':
        case 'deleted': {
          // The queue stores paths in both the table and indexes, including
          // deletion tombstones that do not materialize a file.
          if (
            item.type !== 'file' ||
            item.path.endsWith('/.git') ||
            /\/git\/.*\/(gitdir|commondir)$/.test('/' + item.path)
          )
            bytes += 512n + BigInt(Buffer.byteLength(JSON.stringify(item)) * 5);
          if (item.type === 'deleted') break;
          const parts = item.path.split('/');
          let shared = 0;
          while (shared < parts.length && parts[shared] === previous[shared]) shared++;
          const count = BigInt(parts.length - shared);
          previous = parts;
          inodes += count;

          if (item.type === 'file' || item.type === 'blob') {
            files++;
            total += BigInt(item.size);
            if (item.path.startsWith('database/')) database += BigInt(item.size);
          }
          if (item.type === 'file' || item.type === 'blob') bytes += BigInt(item.size);
        }
      }
      return Promise.resolve();
    },
    signal,
  );
  if (!header) throw new Error('Missing compact header');

  const {
    startedAt,
    finishedAt,
    databaseAt,
    barrierMs,
    sourceRoot,
    architecture,
    image,
    installationId,
    keyGeneration,
    caKeyPath,
  } = header;
  const metadata = compactMetadataSchema.parse({
    startedAt,
    finishedAt,
    databaseAt,
    barrierMs,
    sourceRoot,
    architecture,
    image,
    scope: ['database', 'identity', 'knowledge', 'sessions', 'workspaces'],
    identity: [
      'deployment-id',
      'pairing-identity.pem',
      'tls-key.pem',
      'tls-cert.pem',
      'tls-ca-cert.pem',
    ],
    caKey: { installationId, keyGeneration, path: caKeyPath },
    projects: [...projects.values()],
    git: [...repositories.values()],
    activeTurns,
    exclusions: [],
    warnings: [],
  });
  return { manifest, metadata, header, files, total, database, bytes, inodes };
}

async function extract(
  source: Source,
  root: string,
  db: DatabaseSync,
  plan: Awaited<ReturnType<typeof inspectCompact>>,
  liveRoot: string,
) {
  const { base, name, sequence, key, signal } = source;
  db.exec(
    'PRAGMA cache_size=-4096; CREATE TABLE queue(kind TEXT, repo TEXT, path TEXT PRIMARY KEY, record TEXT); CREATE INDEX byRepo ON queue(kind,repo); BEGIN',
  );
  const defer = db.prepare('INSERT INTO queue VALUES(?,?,?,?)');
  let file: FileHandle | undefined;
  let remaining = 0;
  try {
    await readCompact(
      base,
      name,
      sequence,
      key,
      async (item) => {
        if (item.type === 'data') {
          if (!file) throw new Error('Missing compact file');
          const data = Buffer.from(item.bytes, 'base64');
          await file.writeFile(data);
          remaining -= data.length;
          if (!remaining) {
            await file.close();
            file = undefined;
          }
          return;
        }
        if (
          item.type !== 'directory' &&
          item.type !== 'file' &&
          item.type !== 'link' &&
          item.type !== 'blob' &&
          item.type !== 'deleted'
        )
          return;
        const path = join(root, item.path);
        const work = /^(workspaces|sessions)\//.test(item.path);
        if (
          !/^(git|database|identity|knowledge|workspaces|sessions|archives)(\/|$)/.test(
            item.path,
          ) ||
          (!item.path.includes('/') && item.type !== 'directory') ||
          (work &&
            (dirname(item.path).split('/').includes('.git') ||
              (item.path.endsWith('/.git') && item.type !== 'file'))) ||
          (item.type === 'link' && item.path.startsWith('git/'))
        )
          throw new Error('Unsafe compact target');
        if (item.type === 'deleted') {
          defer.run(item.type, '', item.path, '');
          return;
        }
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        if (item.type === 'file') {
          file = await open(path, 'wx', 0o600);
          // Git rewrites these private controls during relocation and repair.
          // Preserve their original permissions only after the final rewrite.
          const control = /^git\/([^/]+)\/git\/((?:.*\/)?(?:gitdir|commondir))$/.exec(item.path);
          if (work && item.path.endsWith('/.git'))
            defer.run('mode', '', item.path, String(item.mode));
          else if (control) {
            const repo = plan.metadata.git.find((g) => g.repoKey === control[1]);
            if (!repo) throw new Error('Unowned Git control');
            defer.run('mode', '', repo.path + '/' + control[2], String(item.mode));
          } else await file.chmod(item.mode);
          remaining = item.size;
          if (!remaining) {
            await file.close();
            file = undefined;
          }
        } else {
          if (item.type === 'directory') await mkdir(path, { mode: 0o700 });
          if (item.type === 'blob') {
            const repo = plan.metadata.git.find(
              (g) => item.git === g.path || item.git.startsWith(g.path + '/modules/'),
            );
            const owner = plan.metadata.projects.find((p) => p.id === repo?.projectId);
            if (!work || !owner?.paths.some((p) => item.path.startsWith(p + '/')))
              throw new Error('Wrong compact blob owner');
          }
          defer.run(
            item.type,
            item.type === 'blob' ? item.git : '',
            item.path,
            JSON.stringify(item),
          );
        }
      },
      signal,
      plan.manifest,
    );
  } finally {
    await file?.close();
  }
  db.exec('COMMIT');
  for (const scope of ['workspaces', 'sessions'])
    await mkdir(join(root, scope), { recursive: true, mode: 0o700 });
  await source.onGit?.();
  await prepareRestoredGit(root, plan.metadata, liveRoot, signal, async () => {
    for (const { repo } of db
      .prepare("SELECT DISTINCT repo FROM queue WHERE kind='blob'")
      .iterate()) {
      const rows = db
        .prepare("SELECT record FROM queue WHERE kind='blob' AND repo=?")
        .iterate(String(repo));
      function* records() {
        for (const row of rows) yield JSON.parse(String(row.record)) as BlobRecord;
      }
      await restoreBlobs(root, String(repo), records(), signal);
    }
  });
  for (const phase of ['mode', 'deleted', 'link', 'directory'])
    for (const { path, record, kind } of db
      .prepare('SELECT * FROM queue WHERE kind=? ORDER BY rowid DESC')
      .iterate(phase)) {
      signal?.throwIfAborted();
      const local = String(path);
      if (kind === 'mode') {
        await chmod(join(root, local), Number(record));
        continue;
      }
      if (kind === 'deleted') {
        const existing = await lstat(join(root, local)).catch((error: NodeJS.ErrnoException) => {
          // A file replacing a directory also removes its tracked children.
          if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
        });
        if (existing) throw new Error('Conflicting compact deletion');
        continue;
      }
      const item = JSON.parse(String(record)) as CompactRecord;
      if (item.type === 'link') await symlink(item.target, join(root, local));
      if (item.type === 'directory' && !local.startsWith('git/'))
        await chmod(join(root, local), item.mode);
    }
}

// All paths remain private until the caller moves them out. Restore owner
// access top down for cleanup, never following restored links.
export async function disposeRecoveryTree(path: string): Promise<void> {
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!entry) return;
  if (!entry.isDirectory()) return unlink(path);
  return disposeTree(path);
}

async function disposeTree(path: string): Promise<void> {
  // Do not race an in-flight recursive rm or queue a million unlinks.
  try {
    await chmod(path, 0o700);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for await (const entry of await opendir(path)) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await disposeTree(child);
    else await unlink(child);
  }
  await rmdir(path);
}

// Only use in a private installer job directory under the restore lock.
export async function discardCompactScratch(parent: string) {
  const dir = await opendir(parent).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!dir) return;
  for await (const entry of dir) {
    if (/^\.compact-[a-zA-Z0-9]{6}$/.test(entry.name))
      await disposeRecoveryTree(join(parent, entry.name));
  }
}

// Explicit V2 staging only. The caller still owns database, identity and release
// validation before promotion. Probes always discard their private tree.
export async function stageCompact(source: Source, liveRoot?: string) {
  const plan = await inspectCompact(source);
  return stageInspectedCompact(source, plan, liveRoot);
}

export async function stageInspectedCompact(
  source: Source,
  plan: Awaited<ReturnType<typeof inspectCompact>>,
  liveRoot?: string,
) {
  const space = await statfs(source.destination, { bigint: true });
  checkCompactSpace(plan.bytes + plan.inodes * space.bsize, plan.inodes, space);
  const scratch = await mkdtemp(join(source.destination, '.compact-'));
  const root = join(scratch, 'tree');
  try {
    await mkdir(root, { mode: 0o700 });
    const db = new DatabaseSync(join(scratch, 'queue'));
    try {
      await extract(source, root, db, plan, liveRoot ?? root);
    } finally {
      db.close();
    }
    await rm(join(scratch, 'queue'));
    return {
      root,
      header: plan.header,
      manifest: plan.manifest,
      dispose: () => disposeTree(scratch),
    };
  } catch (error) {
    await disposeTree(scratch);
    throw error;
  }
}
export async function probeCompact<T>(
  source: Source,
  verify: (tree: Awaited<ReturnType<typeof stageCompact>>) => Promise<T>,
) {
  const tree = await stageCompact(source);
  try {
    return await verify(tree);
  } finally {
    await tree.dispose();
  }
}
