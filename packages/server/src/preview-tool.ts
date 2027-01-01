// The agent tool that puts what an agent built in front of the user (docs/PREVIEWS.md).
// It only records what to show: opening, starting and sharing stay the user's own acts.
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, posix, resolve } from 'node:path';
import { isPagePath } from '@verity/preview-tunnel';
import type { EventStore, SessionPreviewRecord } from '@verity/store';
import { z } from 'zod';
import type { ManagedDevServerManager } from './managed-dev-server-manager.js';
import { readWorktreeFile } from './worktree-file.js';

/** One self-contained page; images and fonts are embedded in it. */
export const MAX_PAGE_BYTES = 5 * 1024 * 1024;
const START_PAGE_TIMEOUT_MS = 5_000;

const startPage = z
  .string()
  .trim()
  .max(500)
  .regex(/^\/(?![/\\])[^\s\\]*$/u, 'startPage is a path on the server, such as / or /docs');

export const showPreviewRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    file: z.string().trim().min(1).max(1_000).optional(),
    folder: z.string().trim().min(1).max(1_000).optional(),
    server: z.string().trim().min(1).max(60).optional(),
    startPage: startPage.optional(),
    api: z.boolean().optional(),
    helper: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const issue = (message: string) => context.addIssue({ code: 'custom', message });
    const sources = [value.file, value.folder, value.server].filter((part) => part !== undefined);
    if (sources.length !== 1) issue('name exactly one of file, folder and server');
    if (value.server === undefined && (value.startPage ?? value.api ?? value.helper) !== undefined)
      issue('startPage, api and helper belong to a server');
  });

export const SHOW_PREVIEW_TOOL = 'verity_show_preview';
export const SHOW_PREVIEW_DESCRIPTION =
  'Show the user something you built as a card in the chat that opens with one tap. Call it at the end of your work whenever there is something to look at, and again under the same name after you changed it. Use the simplest source that works: file for one self-contained HTML page (inline scripts and styles, embedded images and fonts, no network access), folder for a finished website with an index.html, server for anything that needs a running process. For a server, first set it up and start it with verity dev-server, then pass its name as server and the page to open as startPage (default /). For an API set api: true and point startPage at a page that lets the user send requests, such as its generated docs; build a small one if there is none. For a website with an API show only the website, let it forward requests to the API instead of calling another address from the browser, and report the API once with helper: true so Verity knows nobody needs to open it. Do not show databases or background workers. name is what the user reads, such as Shop. Paths are relative to the session worktree, without hidden folders. Opening, starting and sharing stay with the user: never tell them an address or a port.';

export class PreviewToolError extends Error {}

/** References a self-contained page cannot load, so it would open with holes in it. */
export function externalPageResources(html: string): string[] {
  const found = new Set<string>();
  const tags =
    /<(script|img|link|source|video|audio|iframe|embed|object)\b[^>]*?\s(?:src|href|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/giu;
  for (const [tag, name, double, single, bare] of html.matchAll(tags)) {
    const target = (double ?? single ?? bare ?? '').trim();
    if (!target || /^(?:data:|blob:|#|about:)/iu.test(target)) continue;
    // Only a stylesheet, script or icon is loaded; `rel=canonical` is not.
    if (/^link$/iu.test(name!) && !/\brel\s*=\s*["']?[^"'>]*(?:stylesheet|preload)/iu.test(tag))
      continue;
    found.add(target.slice(0, 120));
  }
  for (const [, target] of html.matchAll(/@import\s+(?:url\()?["']?([^"')\s;]+)/giu))
    if (!/^data:/iu.test(target!)) found.add(target!.slice(0, 120));
  return [...found];
}

function visiblePath(value: string, label: string): string {
  const path = posix.normalize(value.replaceAll('\\', '/')).replace(/\/$/u, '');
  if (isAbsolute(path) || path === '..' || path.startsWith('../'))
    throw new PreviewToolError(`${label} must be relative to the session worktree and stay in it`);
  if (path !== '.' && path.split('/').some((part) => part.startsWith('.')))
    throw new PreviewToolError(
      `${label} must not be inside a hidden folder; copy the result somewhere visible`,
    );
  return path;
}

async function checkPage(worktree: string, file: string): Promise<string> {
  const path = visiblePath(file, 'file');
  if (!isPagePath(path)) throw new PreviewToolError('file must be an .html page');
  const bytes = await readWorktreeFile(worktree, path, {
    label: 'file',
    maxBytes: MAX_PAGE_BYTES,
    tooLarge: 'file is larger than 5 MiB; show its folder instead',
  });
  const missing = externalPageResources(bytes.toString('utf8'));
  if (missing.length > 0)
    throw new PreviewToolError(
      `the page loads ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', …' : ''}, which a single page cannot. ` +
        'Embed it in the page, or show the folder instead.',
    );
  return path;
}

async function checkFolder(worktree: string, folder: string): Promise<string> {
  const path = visiblePath(folder, 'folder');
  const root = await realpath(worktree);
  let current = root;
  for (const part of path === '.' ? [] : path.split('/')) {
    current = join(current, part);
    const entry = await lstat(current).catch(() => undefined);
    if (!entry?.isDirectory()) throw new PreviewToolError(`folder ${path} does not exist`);
  }
  const index = await lstat(resolve(current, 'index.html')).catch(() => undefined);
  if (!index?.isFile()) throw new PreviewToolError(`folder ${path} has no index.html to open`);
  return path;
}

/** Best effort: a server nobody approved yet has no address to ask. */
async function checkStartPage(url: string | null | undefined, page: string): Promise<void> {
  if (!url) return;
  // The edge listens in this process; the host in the address is the user's view of it.
  const target = new URL(page, `http://127.0.0.1:${new URL(url).port}`);
  const response = await fetch(target, {
    redirect: 'manual',
    signal: AbortSignal.timeout(START_PAGE_TIMEOUT_MS),
  }).catch(() => undefined);
  await response?.body?.cancel();
  if (response && (response.status === 404 || response.status >= 500))
    throw new PreviewToolError(
      `the start page ${page} answers with ${String(response.status)}; fix it or name another startPage`,
    );
}

export interface ShowPreviewDeps {
  eventStore: Pick<EventStore, 'getSession' | 'sessionPreviews'>;
  managedDevServerManager?: Pick<ManagedDevServerManager, 'status'> | undefined;
}

export async function showSessionPreview(
  deps: ShowPreviewDeps,
  sessionId: string,
  request: unknown,
): Promise<Record<string, unknown>> {
  const input = showPreviewRequestSchema.parse(request);
  const session = await deps.eventStore.getSession(sessionId);
  if (!session?.worktree) throw new PreviewToolError('session not found');
  const entry: Omit<SessionPreviewRecord, 'id' | 'updatedAt'> = {
    sessionId,
    name: input.name,
    kind: 'page',
    path: null,
    serverId: null,
    startPage: input.startPage ?? '/',
  };
  if (input.file !== undefined) entry.path = await checkPage(session.worktree, input.file);
  else if (input.folder !== undefined) {
    entry.kind = 'folder';
    entry.path = await checkFolder(session.worktree, input.folder);
  } else {
    if (!deps.managedDevServerManager)
      throw new PreviewToolError('servers are unavailable here; show a file or folder');
    const server = await deps.managedDevServerManager.status(sessionId, input.server!);
    entry.kind = input.helper ? 'helper' : input.api ? 'api' : 'website';
    entry.serverId = server.id;
    if (!input.helper) await checkStartPage(server.instance?.url, entry.startPage);
  }
  const shown = await deps.eventStore.sessionPreviews.show(entry);
  if (shown.kind === 'helper')
    return { helper: true, note: `Noted: nobody needs to open ${shown.name}.` };
  return {
    shown: true,
    // The chat draws its card from this result.
    preview: { id: shown.id, name: shown.name, kind: shown.kind },
    note: 'The user sees a card and opens it with one tap. Do not repeat an address or explain how to open it.',
  };
}
