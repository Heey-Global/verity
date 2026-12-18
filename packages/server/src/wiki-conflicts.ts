// Edit conflicts in a project's Wiki: reading one for review and resolving it.
//
// Publication (document-workspace.ts) records a conflict when a session changed
// a page that changed in the Wiki meanwhile: `Conflicts/<id>/conflict.json` and
// the proposed bytes under `Conflicts/<id>/proposed/<name>`. The page itself keeps
// its current version. Resolving keeps one version as the page, puts the other in
// the page's history and removes the record, all under the Wiki's mutation lock.
import { constants } from 'node:fs';
import { lstat, open, readFile, rm, rmdir, unlink } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { readDocument } from './document-workspace.js';
import { extractKnowledgeFile, removeKnowledgeExtraction } from './knowledge-file-ingest.js';
import { KNOWLEDGE_INSIGHTS_DIR } from './knowledge-folder.js';
import { acquireKnowledgeMutationLock } from './knowledge-mutation-lock.js';
import { addFileHistoryVersion } from './session-file-history.js';
import { fileVersion, FileWriteError, writeSessionText } from './session-file-write.js';
import { isProbablyText, openKnowledgeFileSlot } from './session-files.js';

const CONFLICT_ID = /^[0-9a-f]{24}$/u;
const PROJECT_ID = /^[A-Za-z0-9_-]{1,128}$/u;

/** Both ids name folders; anything else is refused before it reaches a path. */
function checkIds(projectId: string, id: string): void {
  if (!PROJECT_ID.test(projectId) || !CONFLICT_ID.test(id))
    throw new WikiConflictError(404, 'conflict not found');
}
/** Larger versions are compared in Files, like any file too large to edit. */
const PAGE_LIMIT = 1_000_000;

export interface WikiConflict {
  id: string;
  /** The page, relative to the Wiki. */
  path: string;
  /** The page as it is now; null when it no longer exists. */
  current: { content: string; version: string } | null;
  /** The proposed text; null for a proposed deletion or a binary file. */
  proposed: string | null;
  deletion: boolean;
  binary: boolean;
  /** The session whose working copy proposed it, when known. */
  sessionId?: string;
  createdAt: string;
}

/** One version of the page; a version over the limit is not read, only noted. */
async function readVersion(
  wiki: string,
  path: string,
): Promise<{ bytes: Buffer | undefined; tooLarge?: true }> {
  try {
    return { bytes: await readDocument(wiki, path, false, PAGE_LIMIT) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { bytes: undefined };
    // Anything else (too large, not a plain file) is compared in Files.
    return { bytes: undefined, tooLarge: true };
  }
}

export class WikiConflictError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class WikiConflicts {
  constructor(
    /** The project's knowledge folder (`<data>/knowledge/<project>`). */
    private readonly knowledgeRoot: (projectId: string) => Promise<string>,
    private readonly onChange: (projectId: string) => void = () => undefined,
  ) {}

  async get(projectId: string, id: string): Promise<WikiConflict> {
    checkIds(projectId, id);
    const wiki = join(await this.knowledgeRoot(projectId), KNOWLEDGE_INSIGHTS_DIR);
    return await this.read(wiki, id);
  }

  /**
   * Keep `keep` as the page. `version` is the page version the person saw
   * (null when it was absent); a page that changed since is refused.
   */
  async resolve(
    projectId: string,
    id: string,
    keep: 'current' | 'proposed',
    version: string | null,
  ): Promise<void> {
    checkIds(projectId, id);
    const root = await this.knowledgeRoot(projectId);
    const wiki = join(root, KNOWLEDGE_INSIGHTS_DIR);
    const release = await acquireKnowledgeMutationLock(root);
    try {
      const conflict = await this.read(wiki, id);
      if ((conflict.current?.version ?? null) !== version)
        throw new WikiConflictError(409, 'The page changed since the conflict was opened. Reload.');
      // Without the proposed text in hand, either choice would drop a version
      // with the record; such a conflict is handled in Files, where both remain.
      if (conflict.binary || (!conflict.deletion && conflict.proposed === null))
        throw new WikiConflictError(
          422,
          conflict.binary
            ? 'A binary file is resolved in Files.'
            : 'The proposed version is missing. Resolve this conflict in Files.',
        );
      const page = `${KNOWLEDGE_INSIGHTS_DIR}/${conflict.path}`;
      // The history keeps the exact bytes, not text decoded for display.
      const raw = (relative: string) => readDocument(wiki, relative, false, PAGE_LIMIT);
      if (keep === 'proposed') {
        if (conflict.deletion) {
          const currentBytes = await raw(conflict.path);
          if (currentBytes) {
            await this.remember(wiki, conflict.path, currentBytes, version);
            await removeKnowledgeExtraction(root, page).catch(() => undefined);
          }
        } else if (conflict.proposed !== null) {
          const slot = await openKnowledgeFileSlot(
            { root: 'documents', dir: wiki },
            conflict.path,
          ).catch(() => {
            throw new WikiConflictError(
              409,
              "The page's folder is gone. Resolve this conflict in Files.",
            );
          });
          try {
            // The save keeps the replaced version in the page's history.
            await writeSessionText(slot, conflict.proposed, version, 0o666);
          } finally {
            await slot.close();
          }
          await extractKnowledgeFile(root, page).catch(() => undefined);
        }
      } else if (!conflict.deletion) {
        const proposedBytes = await raw(
          `Conflicts/${encodeURIComponent(id)}/proposed/${basename(conflict.path)}`,
        );
        if (proposedBytes) await this.remember(wiki, conflict.path, proposedBytes);
      }
      await this.discard(wiki, id);
    } catch (error) {
      if (error instanceof FileWriteError) throw new WikiConflictError(error.status, error.message);
      throw error;
    } finally {
      release();
    }
    this.onChange(projectId);
  }

  private async read(wiki: string, id: string): Promise<WikiConflict> {
    if (!CONFLICT_ID.test(id)) throw new WikiConflictError(404, 'conflict not found');
    // The id is checked against a hex pattern; encoding keeps it one path segment.
    const recordPath = `Conflicts/${encodeURIComponent(id)}/conflict.json`;
    const raw = await readDocument(wiki, recordPath, false, 16_384).catch(() => undefined);
    if (raw === undefined) throw new WikiConflictError(404, 'conflict not found');
    let record: { path?: unknown; workspace?: unknown; deletion?: unknown };
    try {
      record = JSON.parse(raw.toString('utf8')) as typeof record;
    } catch {
      throw new WikiConflictError(422, 'The conflict record cannot be read.');
    }
    const path = typeof record.path === 'string' ? record.path : '';
    const parts = path.split('/');
    if (!path || parts.some((part) => !part || part === '.' || part === '..'))
      throw new WikiConflictError(422, 'The conflict record names no page.');
    const deletion = record.deletion === true;
    const proposed = deletion
      ? { bytes: undefined as Buffer | undefined, tooLarge: undefined }
      : await readVersion(wiki, `Conflicts/${encodeURIComponent(id)}/proposed/${basename(path)}`);
    const current = await readVersion(wiki, path);
    const proposedBytes = proposed.bytes;
    const currentBytes = current.bytes;
    // A side that is not text, or too large to compare here, keeps the conflict
    // out of the app: its versions could only be kept as text, mangling them.
    // Text the app can show and save back unchanged: UTF-8 that round-trips.
    const plainText = (bytes: Buffer) =>
      isProbablyText(bytes) && Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes);
    const binary =
      proposed.tooLarge === true ||
      current.tooLarge === true ||
      (proposedBytes !== undefined && !plainText(proposedBytes)) ||
      (currentBytes !== undefined && !plainText(currentBytes));
    const session =
      typeof record.workspace === 'string'
        ? /(?:^|\/)code-([A-Za-z0-9_-]+)$/u.exec(record.workspace)?.[1]
        : undefined;
    const created = await lstat(join(wiki, recordPath));
    return {
      id,
      path,
      current:
        currentBytes === undefined
          ? null
          : {
              content: binary ? '' : currentBytes.toString('utf8'),
              version: fileVersion(currentBytes),
            },
      proposed: proposedBytes === undefined || binary ? null : proposedBytes.toString('utf8'),
      deletion,
      binary,
      ...(session ? { sessionId: session } : {}),
      createdAt: created.mtime.toISOString(),
    };
  }

  /**
   * Keeps a version that is not the page any more in the page's history, then
   * deletes the page when `remove`. Both go through the page's pinned folder, so
   * a folder swapped for a link meanwhile cannot redirect them; a folder that is
   * gone refuses rather than dropping the version.
   */
  private async remember(
    wiki: string,
    path: string,
    content: Buffer,
    /** Delete the page afterwards, if it still has this version. */
    remove?: string | null,
  ): Promise<void> {
    let slot;
    try {
      slot = await openKnowledgeFileSlot({ root: 'documents', dir: wiki }, path);
    } catch {
      throw new WikiConflictError(
        409,
        "The page's folder is gone. Resolve this conflict in Files.",
      );
    }
    try {
      const target = `${slot.directoryPath}/${slot.name}`;
      if (remove !== undefined) {
        const now = await readFile(target).catch(() => undefined);
        // Checked again at the pinned file, before anything is written: nothing
        // saved meanwhile is deleted unseen, and a refusal leaves no stray version.
        if (now === undefined || fileVersion(now) !== remove)
          throw new WikiConflictError(
            409,
            'The page changed since the conflict was opened. Reload.',
          );
      }
      await addFileHistoryVersion(slot.directoryPath, slot.name, content);
      if (remove !== undefined && (await lstat(target)).isFile()) await unlink(target);
    } finally {
      await slot.close();
    }
  }

  private async discard(wiki: string, id: string): Promise<void> {
    const conflicts = join(wiki, 'Conflicts');
    const handle = await open(
      conflicts,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      await rm(`/proc/self/fd/${String(handle.fd)}/${encodeURIComponent(id)}`, { recursive: true });
    } finally {
      await handle.close();
    }
    // The folder goes with its last record, so the Wiki shows no empty folder;
    // rmdir refuses one that still holds records.
    const stats = await lstat(conflicts).catch(() => undefined);
    if (stats?.isDirectory() && !stats.isSymbolicLink())
      await rmdir(conflicts).catch(() => undefined);
  }
}
