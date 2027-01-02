import { constants } from 'node:fs';
import { lstat, open, readFile, realpath, stat } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { isPagePath, PAGE_RESPONSE_POLICY } from './page-policy.js';
import { PREVIEW_LOGO_FILE, PREVIEW_PAGE_CSP, previewErrorPage } from './preview-page.js';

const MIME: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
};

/** Read-only static server used only inside the hardened preview connector.
 * Every path is resolved beneath a canonical root and symlinks are rejected,
 * preventing a workspace symlink from exposing files outside the selected dir.
 * A path that names one HTML page serves that page alone: every other file beside
 * it answers as missing, and the page gets the policy it has inside Verity. */
export async function startStaticPreviewServer(
  workspaceInput: string,
  selectedPath: string,
): Promise<{
  origin: string;
  close(): Promise<void>;
}> {
  const workspace = await realpath(workspaceInput);
  assertPublicPath(selectedPath);
  const selected = resolve(workspace, selectedPath);
  if (!inside(workspace, selected)) throw new Error('static preview path escapes workspace');
  await rejectSymlinks(workspace, selected);
  const page = isPagePath(selectedPath) && (await stat(selected)).isFile();
  const root = await realpath(page ? dirname(selected) : selected);
  const onlyFile = page ? basename(selected) : undefined;
  // The selected directory may have been replaced after the component walk.
  // Canonicalize and re-check before retaining it as the server's trust root.
  if (!inside(workspace, root)) throw new Error('static preview root escaped workspace');
  if (!(await stat(root)).isDirectory()) throw new Error('static preview root is not a directory');
  const server = createServer((request, response) => {
    void serve(root, request.method ?? 'GET', request.url ?? '/', response, onlyFile).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolveReady, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveReady);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('static preview server did not bind');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => closeServer(server),
  };
}

async function serve(
  root: string,
  method: string,
  requestUrl: string,
  response: import('node:http').ServerResponse,
  onlyFile: string | undefined,
): Promise<void> {
  if (method !== 'GET' && method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(requestUrl, 'http://preview.invalid').pathname);
  } catch {
    response.writeHead(400).end();
    return;
  }
  // Error-page branding must remain available when the published file is missing.
  if (pathname === '/__verity/logo.png') {
    const logo = await readFile(PREVIEW_LOGO_FILE);
    response.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': String(logo.length),
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(method === 'HEAD' ? undefined : logo);
    return;
  }
  if (pathname.includes('\0') || pathname.split('/').includes('..')) {
    response.writeHead(403).end();
    return;
  }
  if (pathname.split('/').some((part) => part.startsWith('.') && part.length > 1)) {
    sendNotFound(response, method);
    return;
  }
  if (onlyFile !== undefined) {
    if (pathname !== '/' && pathname !== `/${onlyFile}`) return sendNotFound(response, method);
    pathname = `/${onlyFile}`;
  }
  let candidate = resolve(root, `.${pathname}`);
  if (!inside(root, candidate)) {
    response.writeHead(403).end();
    return;
  }
  try {
    await rejectSymlinks(root, candidate);
    let opened = await openPinnedInside(root, candidate);
    if (opened.info.isDirectory()) {
      await opened.handle.close();
      candidate = join(candidate, 'index.html');
      await rejectSymlinks(root, candidate);
      opened = await openPinnedInside(root, candidate);
    }
    if (!opened.info.isFile()) {
      await opened.handle.close();
      throw new Error('not a file');
    }
    response.writeHead(200, {
      'Content-Type': MIME[extname(candidate).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': String(opened.info.size),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(onlyFile === undefined ? {} : { 'Content-Security-Policy': PAGE_RESPONSE_POLICY }),
    });
    if (method === 'HEAD') {
      await opened.handle.close();
      response.end();
    } else {
      // The descriptor pins the inode that was validated through /proc/self/fd;
      // a concurrent rename/symlink replacement cannot redirect this read.
      const stream = opened.handle.createReadStream({ autoClose: true });
      stream.once('error', () => response.destroy());
      stream.pipe(response);
    }
  } catch {
    sendNotFound(response, method);
  }
}

function sendNotFound(response: ServerResponse, method: string): void {
  response.writeHead(404, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': PREVIEW_PAGE_CSP,
    'X-Frame-Options': 'DENY',
  });
  response.end(
    method === 'HEAD'
      ? undefined
      : previewErrorPage(
          'The file is missing or cannot be read. Check the folder selected for this link.',
        ),
  );
}

function assertPublicPath(value: string): void {
  const normalized = value.trim().replaceAll('\\', '/');
  if (
    !normalized ||
    normalized === '.' ||
    normalized.startsWith('/') ||
    normalized.split('/').some((part) => part.startsWith('.'))
  ) {
    throw new Error('static preview requires an explicit non-hidden publish directory');
  }
}

async function openPinnedInside(root: string, candidate: string) {
  const handle = await open(
    candidate,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const [actual, info] = await Promise.all([
      realpath(`/proc/self/fd/${String(handle.fd)}`),
      handle.stat(),
    ]);
    if (!inside(root, actual)) throw new Error('opened file escaped static root');
    return { handle, info };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function rejectSymlinks(root: string, candidate: string): Promise<void> {
  const rel = relative(root, candidate);
  let current = root;
  for (const part of rel.split(sep).filter(Boolean)) {
    current = join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw new Error('symlinks are forbidden');
  }
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !rel.startsWith(sep));
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolveClose, reject) =>
    server.close((error) => (error ? reject(error) : resolveClose())),
  );
}
