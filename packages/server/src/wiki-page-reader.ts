import { isUtf8 } from 'node:buffer';
import { opendir, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { z } from 'zod';
import { WIKI_WORKING_COPY_PATH_LIMIT, type knowledgeToolRequestSchema } from '@verity/events';
import { openDocumentDirectory, readDocument } from './document-workspace.js';
import { projectKnowledgeDir, sharedKnowledgeDir } from './knowledge-folder.js';

type Request = Extract<
  z.infer<typeof knowledgeToolRequestSchema>,
  { operation: 'read_wiki_page' | 'read_wiki_working_copy' }
>;
const PAGE_CHARS = 40_000;
const MAX_FILE_BYTES = 4_000_000;
const MAX_DIRECTORY_ENTRIES = 10_000;
const DIRECTORY_PAGE = 200;

const invalidWorkingCopyName = (name: string) =>
  !name || name.startsWith('.') || /[\\\p{Cc}]/u.test(name);

/** Read only knowledge, through pinned no-follow descriptors, never a worktree or runtime home. */
export async function readWikiPage(
  dataRoot: string,
  projectId: string,
  request: Request,
  workingCopy?: string,
  workspaceRoot?: string,
) {
  if (request.operation === 'read_wiki_working_copy') {
    if (
      process.platform !== 'linux' ||
      workingCopy === undefined ||
      !isAbsolute(workingCopy) ||
      resolve(workingCopy) !== workingCopy ||
      workingCopy === '/'
    ) {
      throw new Error('Wiki working copy is unavailable');
    }
    const rootListing = request.path === '.' && request.list === true;
    if (!rootListing && request.path.split('/').some(invalidWorkingCopyName))
      throw new Error('Invalid Wiki working copy path');
    let path = workingCopy;
    if (workspaceRoot !== undefined) {
      const suffix = relative(workspaceRoot, workingCopy);
      // The configured root is server-owned. Resolve that alias only; all
      // components below it, including the project clone, remain no-follow.
      if (suffix && !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`))
        path = resolve(await realpath(workspaceRoot), suffix);
    }
    const directory = await openDocumentDirectory('/', path.slice(1));
    try {
      return await readWikiEntry(
        `/proc/self/fd/${directory.fd}/.`,
        rootListing ? '' : request.path,
        request,
      );
    } finally {
      await directory.close();
    }
  }
  const parts = request.path.split('/');
  if (
    parts.some(
      (part, index) =>
        !part ||
        part === '.' ||
        part === '..' ||
        /[\\\p{Cc}]/u.test(part) ||
        (part.startsWith('.') &&
          !(part === '.text' && (index === 0 || (index === 1 && parts[0] === 'shared')))),
    )
  )
    throw new Error('Invalid knowledge path');
  const shared = parts[0] === 'shared';
  if (shared) parts.shift();
  if (!['insights', 'sources', '.text'].includes(parts[0] ?? ''))
    throw new Error('Only Wiki pages and sources can be read');
  const root = shared ? sharedKnowledgeDir(dataRoot) : projectKnowledgeDir(dataRoot, projectId);
  return readWikiEntry(root, parts.join('/'), request);
}

async function readWikiEntry(root: string, path: string, request: Request) {
  const offset = request.offset ?? 0;
  if (request.list) {
    const directory = await openDocumentDirectory(root, path);
    try {
      const stream = await opendir(`/proc/self/fd/${directory.fd}`);
      const entries: { name: string; kind: 'directory' | 'file' }[] = [];
      let scanned = 0;
      let truncated = false;
      for await (const entry of stream) {
        if (++scanned > MAX_DIRECTORY_ENTRIES) {
          truncated = true;
          break;
        }
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        if (
          request.operation === 'read_wiki_working_copy' &&
          (invalidWorkingCopyName(entry.name) ||
            (path ? path.length + 1 : 0) + entry.name.length > WIKI_WORKING_COPY_PATH_LIMIT)
        )
          continue;
        if (entry.isFile() || entry.isDirectory())
          entries.push({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' });
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      const end = Math.min(entries.length, offset + DIRECTORY_PAGE);
      return {
        path: request.path,
        entries: entries.slice(offset, end),
        truncated,
        ...(end < entries.length ? { nextOffset: end } : {}),
      };
    } finally {
      await directory.close();
    }
  }
  const bytes = await readDocument(
    root,
    path,
    false,
    MAX_FILE_BYTES,
    request.operation === 'read_wiki_working_copy',
  );
  if (!bytes) throw new Error('Knowledge file not found');
  if (!isUtf8(bytes) || bytes.includes(0))
    throw new Error(
      request.operation === 'read_wiki_working_copy'
        ? 'Wiki working-copy file is not UTF-8 text'
        : 'Knowledge file is not text; read its .text counterpart',
    );
  const text = bytes.toString('utf8');
  const end = Math.min(text.length, offset + PAGE_CHARS);
  return {
    path: request.path,
    text: text.slice(offset, end),
    textLength: text.length,
    ...(end < text.length ? { nextOffset: end } : {}),
  };
}
