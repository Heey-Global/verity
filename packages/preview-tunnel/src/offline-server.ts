import { createServer, type IncomingHttpHeaders } from 'node:http';
import { offlinePage, PREVIEW_PAGE_CSP, startingPage } from './preview-page.js';

const WAKE_TIMEOUT_MS = 5_000;

/**
 * A tab left open keeps asking for its dev server, over HTTP or by reconnecting a WebSocket.
 * Nobody is looking at it, so this is no visit.
 */
export function isLeftOpenTab(headers: IncomingHttpHeaders): boolean {
  return headers.upgrade !== undefined || (headers.accept ?? '').includes('vite-ping');
}

/** Only Verity decides whether this visit may start the preview. */
async function requestStart(wake: { url: string; token: string }): Promise<boolean> {
  try {
    const response = await fetch(wake.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${wake.token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(WAKE_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    return ((await response.json()) as { starting?: unknown }).starting === true;
  } catch {
    return false;
  }
}

/**
 * Stands in for a preview that is not running. Requests arrive here only after the edge
 * checked the PIN, so with `wake` a visit may ask Verity to start the preview; without it
 * the connector never contacts anything.
 */
export async function startOfflinePreviewServer(wake?: { url: string; token: string }): Promise<{
  origin: string;
  close: () => Promise<void>;
}> {
  const server = createServer((request, response) => {
    void (async () => {
      const starting =
        wake !== undefined && !isLeftOpenTab(request.headers) && (await requestStart(wake));
      const method = request.method ?? 'GET';
      // A URL with a query may carry a credential and is not reloaded by itself.
      const reload = ['GET', 'HEAD'].includes(method) && !(request.url ?? '/').includes('?');
      response.writeHead(503, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': PREVIEW_PAGE_CSP,
        'retry-after': starting ? '2' : '5',
      });
      response.end(method === 'HEAD' ? undefined : starting ? startingPage(reload) : offlinePage());
    })().catch(() => response.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('offline preview listener is unavailable');
  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
