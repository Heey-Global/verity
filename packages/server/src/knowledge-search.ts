import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import {
  SHARED_KNOWLEDGE_SCOPE,
  type EventStore,
  type KnowledgeChunk,
  type KnowledgeChunkKind,
} from '@verity/store';
import { projectDecisionSummaries } from './knowledge-decisions.js';
import { knowledgeExtractionPath } from './knowledge-file-ingest.js';
import {
  KNOWLEDGE_INSIGHTS_DIR,
  OVERVIEW_FILE_NAME,
  projectKnowledgeDir,
  sharedKnowledgeDir,
} from './knowledge-folder.js';

/** Files read as text as they are; every other source is searched by its extracted text. */
const TEXT_FILE = /\.(md|markdown|txt|csv|json|ya?ml)$/iu;
const MAX_FILES = 4_000;
const MAX_DEPTH = 16;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TEXT_CHARS = 512 * 1024;
const CHUNK_CHARS = 1_500;
const MAX_CHUNKS = 400;
/** Records of the Wiki's own process, never knowledge: edit conflicts await a person. */
const SKIPPED_FOLDERS = new Set([`${KNOWLEDGE_INSIGHTS_DIR}/Conflicts`]);
const DECISION_HEADER = /^<!-- verity-decision:v1 .*-->\n/u;

type KnowledgeDecisionStatus = 'current' | 'superseded' | 'unresolved';

export interface KnowledgeSearchResult {
  /** The project the file belongs to, or null for shared knowledge. */
  projectId: string | null;
  /** Relative to the project's knowledge folder, or to the shared folder. */
  path: string;
  title: string;
  kind: KnowledgeChunkKind;
  /** Only for decisions: the status the decision directory computes. */
  status?: KnowledgeDecisionStatus;
  excerpt: string;
}

interface Candidate {
  /** The path a hit names: a source keeps its own path even when its text was extracted. */
  path: string;
  /** The files whose content and stat make up the fingerprint, text file last. */
  files: string[];
  kind: KnowledgeChunkKind;
}

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && rel !== '..');
}

/** Every searchable file below `root`, bounded, without following links out of it. */
async function candidates(root: string): Promise<Candidate[]> {
  const rootInfo = await lstat(root).catch(() => undefined);
  if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink()) return [];
  const realRoot = await realpath(root);
  const found: Candidate[] = [];
  const rel = (path: string) => relative(root, path).split(sep).join('/');
  const visit = async (
    dir: string,
    depth: number,
    onFile: (path: string) => Promise<void> | void,
  ) => {
    if (depth > MAX_DEPTH || found.length >= MAX_FILES) return;
    const resolved = await realpath(dir).catch(() => undefined);
    if (resolved === undefined || !within(realRoot, resolved)) return;
    let handle;
    try {
      handle = await opendir(dir);
    } catch {
      return;
    }
    try {
      for await (const entry of handle) {
        if (found.length >= MAX_FILES) break;
        // Private history, publication temporaries and the shared mount point.
        if (entry.name.startsWith('.')) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!SKIPPED_FOLDERS.has(rel(path))) await visit(path, depth + 1, onFile);
        } else if (entry.isFile()) await onFile(path);
      }
    } finally {
      await handle.close().catch(() => undefined);
    }
  };
  const overview = join(root, OVERVIEW_FILE_NAME);
  if ((await lstat(overview).catch(() => undefined))?.isFile())
    found.push({ path: OVERVIEW_FILE_NAME, files: [overview], kind: 'overview' });
  await visit(join(root, KNOWLEDGE_INSIGHTS_DIR), 0, (path) => {
    if (!/\.(md|markdown|txt)$/iu.test(path)) return;
    const relativePath = rel(path);
    found.push({
      path: relativePath,
      files: [path],
      kind: relativePath.startsWith(`${KNOWLEDGE_INSIGHTS_DIR}/decisions/`) ? 'decision' : 'wiki',
    });
  });
  await visit(join(root, 'sources'), 0, async (path) => {
    const relativePath = rel(path);
    if (TEXT_FILE.test(path)) {
      found.push({ path: relativePath, files: [path], kind: 'source' });
      return;
    }
    let extracted: string;
    try {
      extracted = knowledgeExtractionPath(root, relativePath);
    } catch {
      return;
    }
    // `.text` is written by extraction, but a link there must not pull outside files in.
    if (!(await lstat(extracted).catch(() => undefined))?.isFile()) return;
    const resolved = await realpath(extracted).catch(() => undefined);
    if (resolved !== undefined && within(realRoot, resolved))
      found.push({ path: relativePath, files: [path, extracted], kind: 'source' });
  });
  return found;
}

async function fingerprint(files: readonly string[]): Promise<string | undefined> {
  const parts: string[] = [];
  for (const file of files) {
    const info = await lstat(file).catch(() => undefined);
    if (!info?.isFile()) return undefined;
    parts.push(`${String(info.size)}:${String(info.mtimeMs)}`);
  }
  return parts.join('/');
}

async function readText(path: string): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return undefined;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return undefined;
    const buffer = Buffer.alloc(Math.min(info.size, MAX_FILE_BYTES));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    // Binary content that slipped through: nothing worth indexing.
    return text.includes('\0') ? undefined : text.slice(0, MAX_TEXT_CHARS);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * Splits text into passages of about {@link CHUNK_CHARS}, along headings and
 * paragraphs. Each passage carries its nearest heading, so a hit in a long page
 * still says which part it comes from.
 */
export function knowledgeChunks(
  text: string,
  fallbackTitle: string,
  kind: KnowledgeChunkKind,
): KnowledgeChunk[] {
  const body = kind === 'decision' ? text.replace(DECISION_HEADER, '') : text;
  const pageTitle = /^#\s+(.+)$/mu.exec(body)?.[1]?.trim() ?? fallbackTitle;
  const chunks: KnowledgeChunk[] = [];
  let heading = '';
  let current = '';
  const flush = () => {
    const trimmed = current.trim();
    if (trimmed && chunks.length < MAX_CHUNKS)
      chunks.push({
        title: heading && heading !== pageTitle ? `${pageTitle} › ${heading}` : pageTitle,
        kind,
        text: trimmed,
      });
    current = '';
  };
  for (const block of body.split(/\n\s*\n/u)) {
    // Only the block's first line can make it a section heading.
    const headingMatch = /^#{1,6}\s+(.+)$/u.exec(block.trimStart().split('\n', 1)[0]!);
    if (headingMatch) {
      flush();
      heading = headingMatch[1]!.trim();
    }
    for (let offset = 0; offset < block.length; offset += CHUNK_CHARS) {
      const piece = block.slice(offset, offset + CHUNK_CHARS);
      if (current.length + piece.length > CHUNK_CHARS) flush();
      current += `${piece}\n\n`;
    }
  }
  flush();
  return chunks;
}

/**
 * Keeps the index of one knowledge folder in step with its files: new and changed
 * files are read again, removed ones dropped. Runs before every search, so text
 * an agent, a publication or an import just wrote is found on the next call,
 * whichever path wrote it. Unchanged files cost one `lstat`.
 */
export class KnowledgeSearchIndex {
  private readonly running = new Map<string, Promise<void>>();

  constructor(
    private readonly store: Pick<EventStore, 'knowledgeSearch'>,
    private readonly dataRoot: string,
  ) {}

  private root(scope: string): string {
    return scope === SHARED_KNOWLEDGE_SCOPE
      ? sharedKnowledgeDir(this.dataRoot)
      : projectKnowledgeDir(this.dataRoot, scope);
  }

  /** Brings `scope` up to date; concurrent callers share one pass. */
  refresh(scope: string): Promise<void> {
    const running = this.running.get(scope);
    if (running) return running;
    const pass = this.reconcile(scope).finally(() => this.running.delete(scope));
    this.running.set(scope, pass);
    return pass;
  }

  private async reconcile(scope: string): Promise<void> {
    const index = this.store.knowledgeSearch;
    const known = await index.fingerprints(scope);
    const root = this.root(scope);
    const seen = new Set<string>();
    const found = await candidates(root);
    for (const candidate of found) {
      const print = await fingerprint(candidate.files);
      if (print === undefined) continue;
      seen.add(candidate.path);
      if (known.get(candidate.path) === print) continue;
      const text = await readText(candidate.files.at(-1)!);
      await index.replaceFile({
        scope,
        projectId: scope === SHARED_KNOWLEDGE_SCOPE ? null : scope,
        path: candidate.path,
        fingerprint: print,
        chunks:
          text === undefined
            ? []
            : knowledgeChunks(
                text,
                basename(candidate.path).replace(/\.[^.]+$/u, ''),
                candidate.kind,
              ),
      });
    }
    let gone = [...known.keys()].filter((path) => !seen.has(path));
    // At the cap, the folder walk decides which files fit: keep the rest instead of
    // churning, but never a file that is gone.
    if (found.length >= MAX_FILES) {
      const missing: string[] = [];
      for (const path of gone)
        if (!(await lstat(join(root, path)).catch(() => undefined))?.isFile()) missing.push(path);
      gone = missing;
    }
    if (gone.length) await index.removeFiles(scope, gone);
  }

  /**
   * Searches the knowledge of `projectIds` and, when asked, shared knowledge.
   * Superseded decisions never come back unless `decisions` is "all"; with
   * "current" only decisions whose status is current do.
   */
  async search(input: {
    projectIds: readonly string[];
    includeShared: boolean;
    query: string;
    limit: number;
    decisions?: 'all' | 'not_superseded' | 'current';
  }): Promise<KnowledgeSearchResult[]> {
    const scopes = [...input.projectIds, ...(input.includeShared ? [SHARED_KNOWLEDGE_SCOPE] : [])];
    for (const scope of scopes) await this.refresh(scope);
    const hits = await this.store.knowledgeSearch.search({
      scopes,
      query: input.query,
      // Filtered decisions must not leave the caller short of results.
      limit: Math.min(input.limit * 2, 50),
    });
    const statuses = new Map<string, Map<string, KnowledgeDecisionStatus>>();
    const statusOf = async (scope: string, path: string) => {
      let byPath = statuses.get(scope);
      if (byPath === undefined) {
        const summary = await projectDecisionSummaries(this.root(scope)).catch(() => undefined);
        byPath = new Map(summary?.decisions.map((decision) => [decision.path, decision.status]));
        statuses.set(scope, byPath);
      }
      // A decision the directory cannot read is not a binding current decision.
      return byPath.get(path) ?? 'unresolved';
    };
    const results: KnowledgeSearchResult[] = [];
    const mode = input.decisions ?? 'not_superseded';
    for (const hit of hits) {
      const status = hit.kind === 'decision' ? await statusOf(hit.scope, hit.path) : undefined;
      if (status === 'superseded' && mode !== 'all') continue;
      if (status !== undefined && status !== 'current' && mode === 'current') continue;
      results.push({
        projectId: hit.scope === SHARED_KNOWLEDGE_SCOPE ? null : hit.scope,
        path: hit.path,
        title: hit.title,
        kind: hit.kind,
        ...(status === undefined ? {} : { status }),
        excerpt: hit.excerpt,
      });
      if (results.length >= input.limit) break;
    }
    return results;
  }
}

/** The app link that opens a hit; agents cite it so the app can show the source. */
export function knowledgeLink(result: Pick<KnowledgeSearchResult, 'projectId' | 'path'>): string {
  // Parentheses too: a Markdown link ends at the first ")".
  const encode = (part: string) =>
    encodeURIComponent(part).replace(/[()]/gu, (c) => (c === '(' ? '%28' : '%29'));
  const path = result.path.split('/').map(encode).join('/');
  return `verity://knowledge/${result.projectId ?? SHARED_KNOWLEDGE_SCOPE}/${path}`;
}

/** Where an agent in a project sandbox reads the hit. */
export function knowledgeMountPath(
  result: Pick<KnowledgeSearchResult, 'projectId' | 'path'>,
): string {
  return result.projectId === null
    ? `/knowledge/shared/${result.path}`
    : `/knowledge/${result.path}`;
}

const indexes = new WeakMap<object, Map<string, KnowledgeSearchIndex>>();

/** One index per store and data root, so concurrent searches of a folder share its refresh. */
export function knowledgeSearchIndex(
  store: Pick<EventStore, 'knowledgeSearch'>,
  dataRoot: string,
): KnowledgeSearchIndex {
  let byRoot = indexes.get(store);
  if (!byRoot) {
    byRoot = new Map();
    indexes.set(store, byRoot);
  }
  let index = byRoot.get(dataRoot);
  if (!index) {
    index = new KnowledgeSearchIndex(store, dataRoot);
    byRoot.set(dataRoot, index);
  }
  return index;
}
