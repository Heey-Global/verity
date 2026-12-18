import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  unlink,
  link,
  mkdtemp,
  lstat,
  realpath,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { acquireKnowledgeMutationLock } from './knowledge-mutation-lock.js';
import { FILE_HISTORY_DIR, openFileHistory } from './session-file-history.js';

/** Server-owned state must be outside every writable agent mount. */
type Versions = Record<string, string>;
interface State {
  version: 1;
  files: Versions;
  /** Large binaries already reported, by digest, so a kept file is named once. */
  withheld?: Record<string, string>;
}
interface Intent {
  path: string;
  before: string | null;
  after: string | null;
  blob?: string;
}
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const ignored = new Set([FILE_HISTORY_DIR, '.git']);
const generatedDirectories = new Set([
  'node_modules',
  'dist',
  '.expo',
  '.cache',
  'coverage',
  '.next',
  '.venv',
  '__pycache__',
]);
// Written beside a script merely by running it. They stay unpublished like every
// generated directory, but naming them in the session notice reported nothing
// anyone had done wrong, so the notice reappeared after every generator run.
const runtimeCaches = new Set(['__pycache__']);
const skippedVersion = 'snapshot-skipped';
const ignoredPath = (path: string) =>
  path
    .split('/')
    .some(
      (part, index, parts) =>
        ignored.has(part) || (index < parts.length - 1 && generatedDirectories.has(part)),
    );
const isSkipped = (files: Versions, path: string) =>
  path
    .split('/')
    .some((_, index, parts) => files[parts.slice(0, index + 1).join('/')] === skippedVersion);
const oversizedVersion = 'snapshot-too-large';
/**
 * Wiki paths no working copy may change: decision records are written only by
 * the decision tool, and conflict records only by publication and the app.
 */
const PROTECTED_FOLDERS = new Set(['decisions', 'Conflicts']);
const isProtectedPath = (path: string) => PROTECTED_FOLDERS.has(path.split('/')[0] ?? '');
/**
 * Every session copies the Wiki, so large images and other binaries belong in
 * project Sources. A working copy keeps such a file; publication leaves it out.
 */
export const MAX_WIKI_BINARY_BYTES = 1024 * 1024;
const BINARY_EXTENSION =
  /\.(png|jpe?g|gif|webp|heic|tiff?|bmp|ico|pdf|zip|gz|tgz|tar|7z|mp3|m4a|wav|mp4|mov|webm|woff2?|ttf|otf|sqlite|db|bin)$/iu;
const isLargeBinary = (path: string, bytes: Buffer) =>
  bytes.length > MAX_WIKI_BINARY_BYTES &&
  (BINARY_EXTENSION.test(path) || bytes.subarray(0, 8192).includes(0));
/** The Wiki's change log only grows: entries are appended, never rewritten. */
const APPEND_ONLY = 'log.md';
/**
 * The published log with what `local` appended after their shared `base`
 * (known only by its digest), or undefined when either side did more than
 * append. The base ends at a line end both still share.
 */
function appendedSince(
  published: Buffer | undefined,
  local: Buffer | undefined,
  base: string,
): Buffer | undefined {
  if (published === undefined || local === undefined) return undefined;
  let shared = 0;
  const limit = Math.min(published.length, local.length);
  while (shared < limit && published[shared] === local[shared]) shared += 1;
  // One pass with a running hash: the digest at each line boundary of the shared
  // part is a copy of it, so a long log costs one read, not one hash per line.
  // The base ends either just after a line end or, when it had none, just before
  // the line end its appended text starts with.
  const hash = createHash('sha256');
  const matches = () => hash.copy().digest('hex') === base;
  let found: number | undefined = matches() ? 0 : undefined;
  let start = 0;
  for (let index = 0; index < shared; index += 1) {
    if (published[index] !== 0x0a) continue;
    hash.update(published.subarray(start, index));
    if (matches()) found = index;
    hash.update(published.subarray(index, index + 1));
    start = index + 1;
    if (matches()) found = index + 1;
  }
  if (start < shared) {
    hash.update(published.subarray(start, shared));
    if (matches()) found = shared;
  }
  if (found === undefined) return undefined;
  const appended = local.subarray(found);
  // Entries stay on lines of their own even when the published log's last one
  // was appended without a line end.
  const separator =
    published.length > 0 && published[published.length - 1] !== 0x0a && appended[0] !== 0x0a
      ? Buffer.from('\n')
      : Buffer.alloc(0);
  return Buffer.concat([published, separator, appended]);
}
const isOversized = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === 'DOCUMENT_SNAPSHOT_TOO_LARGE';

async function pinnedDirectory(path: string) {
  const before = await lstat(path);
  if (!before.isDirectory() || before.isSymbolicLink())
    throw Object.assign(new Error('unsafe document directory'), {
      code: before.isSymbolicLink() ? 'ELOOP' : 'ENOTDIR',
    });
  const directory = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  const after = await directory.stat();
  if (before.dev !== after.dev || before.ino !== after.ino) {
    await directory.close();
    throw Object.assign(new Error('document directory changed'), { code: 'ELOOP' });
  }
  return directory;
}

async function durableWrite(path: string, bytes: string | Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, path);
  const parent = await open(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
}

/** Walk through pinned, no-follow directory descriptors; agent symlinks cannot
 * redirect a snapshot or a refresh outside the selected document root. */
async function parentSlot(root: string, path: string, create: boolean) {
  const parts = path.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || p.includes('\\') || p.includes('\0')))
    throw new Error('invalid document path');
  const actualRoot = await realpath(root);
  let directory = await pinnedDirectory(root);
  try {
    for (const part of parts.slice(0, -1)) {
      const next = `/proc/self/fd/${directory.fd}/${part}`;
      if (create) {
        await mkdir(next).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') throw error;
        });
        await directory.sync();
      }
      const child = await pinnedDirectory(next);
      await directory.close();
      directory = child;
      const actual = await realpath(`/proc/self/fd/${directory.fd}`);
      if (actual !== actualRoot && !actual.startsWith(actualRoot === '/' ? '/' : `${actualRoot}/`))
        throw new Error('document directory escaped its root');
    }
    return {
      directory,
      path: `/proc/self/fd/${directory.fd}/${parts.at(-1)!}`,
      name: parts.at(-1)!,
    };
  } catch (error) {
    await directory.close();
    throw error;
  }
}

export async function readDocument(
  root: string,
  path: string,
  absentAfterReplacement = false,
  maxBytes = 64 * 1024 * 1024,
  requireSingleLink = false,
): Promise<Buffer | undefined> {
  let slot;
  try {
    slot = await parentSlot(root, path, false);
    const expected = await lstat(slot.path);
    if (!expected.isFile() || expected.isSymbolicLink())
      throw Object.assign(new Error('unsafe document file'), {
        code: expected.isDirectory() ? 'EISDIR' : 'ELOOP',
      });
    const file = await open(
      slot.path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const before = await file.stat();
      if (before.dev !== expected.dev || before.ino !== expected.ino)
        throw Object.assign(new Error('document file changed'), { code: 'DOCUMENT_ENTRY_CHANGED' });
      if (requireSingleLink && before.nlink !== 1) throw new Error('unsafe document link');
      if (!before.isFile())
        throw Object.assign(new Error(`document is not a regular file: ${path}`), {
          code: 'EISDIR',
        });
      // Bound one snapshot; large files stay visible in the view rather than
      // allowing an agent to exhaust the server's memory during publication.
      if (before.size > maxBytes)
        throw Object.assign(new Error(`document exceeds snapshot limit: ${path}`), {
          code: 'DOCUMENT_SNAPSHOT_TOO_LARGE',
        });
      // Read at most the observed size plus one byte. A growing file must never
      // make readFile allocate beyond the snapshot limit before we can reject it.
      const buffer = Buffer.alloc(before.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
        if (!bytesRead) break;
        length += bytesRead;
      }
      const bytes = buffer.subarray(0, length);
      const after = await file.stat();
      if (
        length !== before.size ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs
      )
        throw Object.assign(new Error(`document is still being written: ${path}`), {
          code: 'DOCUMENT_ENTRY_CHANGED',
        });
      return bytes;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (
      missing(error) ||
      (absentAfterReplacement &&
        ['EISDIR', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
    )
      return undefined;
    throw error;
  } finally {
    await slot?.directory.close();
  }
}

/** Caller holds the project Knowledge mutation lock. New immutable records never
 * replace an editor's file, even if the pathname appeared during the write. */
export async function createCanonicalDocument(root: string, path: string, bytes: Buffer) {
  const slot = await parentSlot(root, path, true);
  const temporary = `/proc/self/fd/${slot.directory.fd}/.document-${randomUUID()}`;
  try {
    const file = await open(temporary, 'wx', 0o644);
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary, slot.path);
    await slot.directory.sync();
  } finally {
    try {
      await unlink(temporary).catch((error: unknown) => {
        if (!missing(error)) throw error;
      });
    } finally {
      await slot.directory.close();
    }
  }
}

/** Pin the directory before enumerating; never follow an agent-authored symlink. */
export async function openDocumentDirectory(root: string, path: string) {
  return (await parentSlot(root, path ? `${path}/placeholder` : 'placeholder', false)).directory;
}

async function inventory(
  root: string,
  base: Versions = {},
  warnings: Set<string> = new Set(),
  reasons: Map<string, 'generated' | 'unsupported'> = new Map(),
): Promise<Versions> {
  const result: Versions = Object.create(null) as Versions;
  const skip = (path: string, reason: 'generated' | 'unsupported' = 'unsupported') => {
    warnings.add(path);
    reasons.set(path, reason);
    result[path] = skippedVersion;
    for (const previous of Object.keys(base))
      if (previous.startsWith(`${path}/`)) result[previous] = skippedVersion;
  };
  for (const path of Object.keys(base)) if (ignoredPath(path)) result[path] = skippedVersion;
  async function walk(path: string): Promise<void> {
    const slot = path ? await parentSlot(root, `${path}/placeholder`, false) : undefined;
    const handle =
      slot?.directory ??
      (await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW));
    try {
      const entries = await readdir(`/proc/self/fd/${handle.fd}`, { withFileTypes: true });
      for (const entry of entries) {
        if (ignored.has(entry.name)) continue;
        const rel = path ? `${path}/${entry.name}` : entry.name;
        if (
          entry.isSymbolicLink() ||
          (entry.isDirectory() && generatedDirectories.has(entry.name)) ||
          (!entry.isFile() && !entry.isDirectory())
        ) {
          skip(
            rel,
            entry.isDirectory() && !entry.isSymbolicLink() && generatedDirectories.has(entry.name)
              ? 'generated'
              : 'unsupported',
          );
          continue;
        }
        if (entry.isDirectory()) {
          try {
            await walk(rel);
          } catch (error) {
            if (
              !['ELOOP', 'ENOTDIR', 'ENOENT', 'EACCES', 'DOCUMENT_ENTRY_CHANGED'].includes(
                (error as NodeJS.ErrnoException).code ?? '',
              )
            )
              throw error;
            skip(rel);
          }
        } else {
          try {
            const bytes = await readDocument(root, rel);
            if (bytes) result[rel] = digest(bytes);
          } catch (error) {
            if (
              ['ELOOP', 'ENOTDIR', 'EISDIR', 'ENOENT', 'EACCES', 'DOCUMENT_ENTRY_CHANGED'].includes(
                (error as NodeJS.ErrnoException).code ?? '',
              )
            ) {
              skip(rel);
              continue;
            }
            if (!isOversized(error)) throw error;
            // Keep an entry: omission would misinterpret an oversized edit as deletion.
            result[rel] = oversizedVersion;
          }
        }
      }
    } finally {
      await handle.close();
    }
  }
  await walk('');
  return result;
}

/** One private filesystem view of Documents. No Git is involved. Publication
 * uses the SAME knowledge-root lock as Explorer saves, uploads, moves and deletes. */
export class DocumentWorkspace {
  readonly skippedPaths = new Set<string>();
  readonly skippedReasons = new Map<string, 'generated' | 'unsupported'>();
  get excludedEntries() {
    return [...this.skippedPaths].map((path) => ({
      path,
      reason: this.skippedReasons.get(path) ?? ('unsupported' as const),
    }));
  }
  get warning(): string | undefined {
    const paths = [...this.skippedPaths].filter(
      (path) =>
        this.skippedReasons.get(path) !== 'generated' ||
        !runtimeCaches.has(path.slice(path.lastIndexOf('/') + 1)),
    );
    if (!paths.length) return undefined;
    return `Documents sync skipped unsupported or generated entries: ${paths.slice(0, 10).join(', ')}${paths.length > 10 ? ' (and more)' : ''}. These entries remain on disk and are not published. Move code, builds and package installs to the code working directory; replace document symlinks with regular files.`;
  }

  constructor(
    readonly documents: string,
    readonly view: string,
    readonly stateRoot: string,
  ) {}

  private async state(): Promise<State> {
    try {
      const state = JSON.parse(await readFile(join(this.stateRoot, 'state.json'), 'utf8')) as State;
      if (state.version !== 1 || !state.files) throw new Error('invalid document workspace state');
      state.files = Object.assign(Object.create(null) as Versions, state.files);
      return state;
    } catch (error) {
      if (missing(error)) return { version: 1, files: Object.create(null) as Versions };
      throw error;
    }
  }
  private async save(state: State) {
    await durableWrite(join(this.stateRoot, 'state.json'), JSON.stringify(state));
  }

  private async replace(root: string, path: string, bytes: Buffer | undefined) {
    const slot = await parentSlot(root, path, bytes !== undefined);
    try {
      if (root === this.view) {
        const previous = await readDocument(root, path);
        if (previous !== undefined) {
          const history = await openFileHistory(`/proc/self/fd/${slot.directory.fd}`);
          try {
            const record = await mkdtemp(`/proc/self/fd/${history.fd}/save-`);
            await durableWrite(join(record, 'name'), slot.name);
            await durableWrite(join(record, 'snapshot'), previous);
            // Retain the inode as well: a detached writer can save through its
            // open descriptor after refresh replaced the visible pathname.
            await link(slot.path, join(record, 'original'));
            await durableWrite(join(record, 'complete'), '');
          } finally {
            await history.close();
          }
        }
      }
      if (bytes === undefined) {
        await unlink(slot.path).catch((e: unknown) => {
          if (!missing(e)) throw e;
        });
      } else {
        const temp = `/proc/self/fd/${slot.directory.fd}/.document-${randomUUID()}`;
        const output = await open(temp, 'wx', 0o644);
        try {
          await output.writeFile(bytes);
          await output.sync();
        } finally {
          await output.close();
        }
        await rename(temp, slot.path);
      }
      await slot.directory.sync();
    } finally {
      await slot.directory.close();
    }
  }

  /** Resolve an interrupted publication before another view or Explorer can write. */
  private async recover(state: State): Promise<void> {
    let intent: Intent;
    try {
      intent = JSON.parse(await readFile(join(this.stateRoot, 'intent.json'), 'utf8')) as Intent;
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    let current: Buffer | undefined;
    try {
      current = await readDocument(this.documents, intent.path);
    } catch (error) {
      if (
        !isOversized(error) &&
        !['EISDIR', 'ENOTDIR', 'ELOOP', 'EACCES'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      )
        throw error;
      // Another writer replaced the path or an ancestor after the intent was
      // recorded. Keep the old base so publication can retain a conflict.
      await unlink(join(this.stateRoot, 'intent.json'));
      return;
    }
    const currentVersion = current === undefined ? null : digest(current);
    if (currentVersion === intent.after) {
      if (intent.after === null) delete state.files[intent.path];
      else state.files[intent.path] = intent.after;
      await this.save(state);
    }
    // If publication did not happen, the unchanged view still carries the edit.
    // If another writer intervened, publish() will produce a conflict copy.
    await unlink(join(this.stateRoot, 'intent.json'));
  }

  async hasPendingChanges(): Promise<boolean> {
    const state = await this.state();
    const local = await inventory(this.view, state.files, this.skippedPaths, this.skippedReasons);
    await inventory(this.documents, state.files, this.skippedPaths, this.skippedReasons);
    return [...new Set([...Object.keys(state.files), ...Object.keys(local)])].some(
      (path) =>
        local[path] !== skippedVersion && (state.files[path] ?? null) !== (local[path] ?? null),
    );
  }

  async prepare(): Promise<void> {
    await mkdir(this.view, { recursive: true });
    await mkdir(this.documents, { recursive: true });
    await mkdir(this.stateRoot, { recursive: true, mode: 0o700 });
    const release = await acquireKnowledgeMutationLock(dirname(this.documents));
    try {
      const state = await this.state();
      await this.recover(state);
      const local = await inventory(this.view, state.files, this.skippedPaths, this.skippedReasons);
      const current = await inventory(
        this.documents,
        state.files,
        this.skippedPaths,
        this.skippedReasons,
      );
      for (const path of new Set([...Object.keys(state.files), ...Object.keys(current)])) {
        if (
          [oversizedVersion, skippedVersion].includes(local[path] ?? '') ||
          [oversizedVersion, skippedVersion].includes(current[path] ?? '') ||
          ignoredPath(path) ||
          isSkipped(local, path) ||
          isSkipped(current, path)
        )
          continue;
        if ((local[path] ?? null) !== (state.files[path] ?? null)) continue;
        if ((local[path] ?? null) === (current[path] ?? null)) continue;
        try {
          const actual = await readDocument(this.view, path);
          if ((actual === undefined ? null : digest(actual)) !== (local[path] ?? null)) continue;
          const bytes = await readDocument(this.documents, path);
          await this.replace(this.view, path, bytes);
          if (bytes === undefined) delete state.files[path];
          else state.files[path] = digest(bytes);
          await this.save(state);
        } catch (error) {
          if (
            !isOversized(error) &&
            !['EISDIR', 'ENOTDIR', 'ELOOP', 'EACCES'].includes(
              (error as NodeJS.ErrnoException).code ?? '',
            )
          )
            throw error;
          // Retain both trees and their bases on a structural collision. Refresh
          // must not recursively erase a working directory or block future turns.
        }
      }
      await this.save(state);
    } finally {
      release();
    }
  }

  /** Transfer outstanding edits explicitly; published source documents stay in
   * their original project. A unique namespace avoids overwriting target files. */
  async transferPending(target: DocumentWorkspace, prefix: string): Promise<string[]> {
    const state = await this.state();
    const before = await inventory(this.view, state.files, this.skippedPaths, this.skippedReasons);
    const copied: string[] = [];
    for (const path of new Set([...Object.keys(state.files), ...Object.keys(before)])) {
      if (
        before[path] === skippedVersion ||
        ignoredPath(path) ||
        (state.files[path] ?? null) === (before[path] ?? null)
      )
        continue;
      const bytes = await readDocument(this.view, path, before[path] === undefined);
      const destination =
        bytes === undefined
          ? `${prefix}.deletions/${digest(Buffer.from(path))}.json`
          : `${prefix}/${path}`;
      const proposal = bytes ?? Buffer.from(JSON.stringify({ deletedPath: path }));
      const existing = await readDocument(target.view, destination);
      if (existing !== undefined && !existing.equals(proposal))
        throw new Error('Transferred document already changed; both working copies were retained');
      if (existing === undefined) await target.replace(target.view, destination, proposal);
      copied.push(destination);
    }
    if (
      JSON.stringify(before) !==
      JSON.stringify(
        await inventory(this.view, state.files, this.skippedPaths, this.skippedReasons),
      )
    )
      throw new Error('Source documents changed during transfer; retry after writers have stopped');
    return copied;
  }

  async publish(): Promise<{
    changed: string[];
    conflicts: string[];
    restored: string[];
    binaries: string[];
  }> {
    const release = await acquireKnowledgeMutationLock(dirname(this.documents));
    const result = {
      changed: [] as string[],
      conflicts: [] as string[],
      restored: [] as string[],
      binaries: [] as string[],
    };
    try {
      const state = await this.state();
      await this.recover(state);
      const local = await inventory(this.view, state.files, this.skippedPaths, this.skippedReasons);
      const withheld: Record<string, string> = {};
      for (const path of new Set([...Object.keys(state.files), ...Object.keys(local)])) {
        if (isSkipped(local, path)) continue;
        let base = state.files[path] ?? null;
        let next = local[path] ?? null;
        const guarded = isProtectedPath(path);
        if (
          (!guarded && (next === oversizedVersion || next === skippedVersion)) ||
          ignoredPath(path) ||
          base === next
        )
          continue;
        if (guarded) {
          // Put the published record back instead of publishing over it, whatever
          // the working copy holds there (also a file too large to read); across a
          // file/folder collision its entry goes and the next refresh brings ours.
          let published: Buffer | undefined;
          try {
            published = await readDocument(this.documents, path);
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code ?? '';
            if (isOversized(error) || ['ELOOP', 'EACCES'].includes(code)) {
              this.skippedPaths.add(path);
              continue;
            }
            if (!['ENOTDIR', 'EISDIR'].includes(code)) throw error;
          }
          await this.replace(this.view, path, published);
          if (published === undefined) delete state.files[path];
          else state.files[path] = digest(published);
          await this.save(state);
          result.restored.push(path);
          continue;
        }
        let bytes = await readDocument(this.view, path, next === null);
        if ((bytes === undefined ? null : digest(bytes)) !== next)
          throw new Error(`document changed during publication: ${path}`);
        if (bytes !== undefined && isLargeBinary(path, bytes)) {
          // Not published and not recorded: the file stays in this working copy
          // until it is imported into Sources or removed. Named once per version.
          if (next !== null) {
            if (state.withheld?.[path] !== next) result.binaries.push(path);
            withheld[path] = next;
          }
          continue;
        }
        let current: Buffer | undefined;
        let structural = false;
        try {
          current = await readDocument(this.documents, path);
        } catch (error) {
          if (
            isOversized(error) ||
            ['ELOOP', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')
          ) {
            this.skippedPaths.add(path);
            continue;
          }
          if (!['ENOTDIR', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
            throw error;
          // File/directory collisions are conflicts, never recursive replacements.
          current = Buffer.from('directory conflict');
          structural = true;
        }
        const head = current === undefined ? null : digest(current);
        // Two sessions that each only appended to the log, or a proposal applied
        // meanwhile, keep both: this one's new entries follow the published ones.
        const merged =
          path === APPEND_ONLY && !structural && head !== base && base !== null
            ? appendedSince(current, bytes, base)
            : undefined;
        if (merged !== undefined) {
          bytes = merged;
          next = digest(merged);
          base = head;
        }
        // An edit to the log that does not only append is a conflict, like any
        // edit made against an outdated version.
        const rewritesLog =
          path === APPEND_ONLY &&
          current !== undefined &&
          (bytes === undefined || !bytes.subarray(0, current.length).equals(current));
        if (head === next) {
          if (next === null) delete state.files[path];
          else state.files[path] = next;
          await this.save(state);
          continue;
        }
        if (head !== base || rewritesLog) {
          const id = digest(Buffer.from(JSON.stringify([this.view, path, base, next, head]))).slice(
            0,
            24,
          );
          const conflict = `Conflicts/${id}`;
          // Conflict artifacts are additive and deterministic, including deletion
          // proposals; retries never choose an existing user's filename.
          const note = {
            path,
            workspace: this.view,
            base,
            current: head,
            proposed: next,
            deletion: next === null,
          };
          const recordPath = `${conflict}/conflict.json`;
          const prior = await readDocument(this.documents, recordPath);
          if (prior && prior.toString() !== JSON.stringify(note))
            throw new Error('conflict record collision');
          if (!prior) {
            if (bytes)
              await this.replace(
                this.documents,
                `${conflict}/proposed/${path.split('/').at(-1)!}`,
                bytes,
              );
            await this.replace(this.documents, recordPath, Buffer.from(JSON.stringify(note)));
          }
          // The proposed text now lives in the conflict record. Bring the working
          // copy up to the current version so the conflict is reported once and
          // does not come back after someone resolves it.
          if (!structural) {
            await this.replace(this.view, path, current);
            if (current === undefined) delete state.files[path];
            else state.files[path] = head!;
            await this.save(state);
          }
          result.conflicts.push(recordPath);
          continue;
        }
        const slot = await parentSlot(this.documents, path, bytes !== undefined);
        try {
          // Use the Explorer history layout so text versions appear in its
          // existing Versions action. Binary snapshots are retained as well.
          if (current !== undefined) {
            const history = join(
              `/proc/self/fd/${slot.directory.fd}`,
              FILE_HISTORY_DIR,
              `save-${randomUUID().replaceAll('-', '')}`,
            );
            await mkdir(history, { recursive: true, mode: 0o700 });
            await durableWrite(join(history, 'name'), slot.name);
            await durableWrite(join(history, 'snapshot'), current);
            await durableWrite(join(history, 'complete'), '');
          }
        } finally {
          await slot.directory.close();
        }
        await durableWrite(
          join(this.stateRoot, 'intent.json'),
          JSON.stringify({ path, before: base, after: next } satisfies Intent),
        );
        await this.replace(this.documents, path, bytes);
        // The working copy learns the merged log only once it is published, so
        // a failure before never leaves it ahead of the Wiki.
        if (merged !== undefined) await this.replace(this.view, path, merged);
        if (next === null) delete state.files[path];
        else state.files[path] = next;
        await this.save(state);
        await unlink(join(this.stateRoot, 'intent.json'));
        result.changed.push(path);
      }
      // Remembered only once publication completed, so a failed pass names them again;
      // a file no longer withheld is forgotten and named again if it comes back.
      if (JSON.stringify(state.withheld ?? {}) !== JSON.stringify(withheld)) {
        if (Object.keys(withheld).length) state.withheld = withheld;
        else delete state.withheld;
        await this.save(state);
      }
      return result;
    } finally {
      release();
    }
  }
}

export const DOCUMENT_SESSION_DIRECTORY = '.verity-document-sessions';
export function isDocumentWorkspace(path: string): boolean {
  return path.split('/').includes(DOCUMENT_SESSION_DIRECTORY);
}

/** Code sessions keep Documents beside their Git worktrees. */
export function documentViewForSession(session: {
  sessionId: string;
  worktree: string;
}): string | undefined {
  if (isDocumentWorkspace(session.worktree)) return session.worktree;
  const segments = session.worktree.split('/');
  const index = segments.lastIndexOf('.verity-sessions');
  if (index < 0 || !/^[A-Za-z0-9_-]+$/.test(session.sessionId)) return undefined;
  return join(
    segments.slice(0, index).join('/') || '/',
    DOCUMENT_SESSION_DIRECTORY,
    `code-${session.sessionId}`,
  );
}

export function documentWorkspace(dataRoot: string, projectId: string, view: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error('invalid project id');
  return new DocumentWorkspace(
    join(dataRoot, 'knowledge', projectId, 'insights'),
    view,
    join(dataRoot, 'document-workspaces', projectId, digest(Buffer.from(view))),
  );
}

export function createDocumentWorkspaceProvisioner(
  dataRoot: string,
  projectId: string,
  workspaceRoot: string,
) {
  return {
    async add(name: string): Promise<string> {
      const segment = name.replace(/[^A-Za-z0-9_-]/g, '-');
      if (!segment) throw new Error('invalid document workspace name');
      const view = join(workspaceRoot, DOCUMENT_SESSION_DIRECTORY, segment);
      // A retry must not bind a second session to an existing writer's view.
      await mkdir(dirname(view), { recursive: true });
      await mkdir(view);
      await documentWorkspace(dataRoot, projectId, view).prepare();
      return view;
    },
    async remove(view: string): Promise<void> {
      if (!isDocumentWorkspace(view)) throw new Error('not a document workspace');
      const workspace = documentWorkspace(dataRoot, projectId, view);
      await workspace.publish();
      // Keep all files after deletion, including unresolved and late changes.
      // The workspace directory is deliberately not removed.
    },
  };
}
