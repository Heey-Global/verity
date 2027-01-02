import type { IncomingHttpHeaders } from 'node:http';

/**
 * What a single HTML page an agent built may do, in Verity and behind a link: run its
 * own inline script and show embedded data, and nothing that reaches the network.
 */
export const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** With an opaque origin, so a page never shares storage or cookies with its host. */
export const PAGE_RESPONSE_POLICY = `${PAGE_POLICY}; sandbox allow-scripts`;

/** Whether a preview path names a single page rather than a folder. */
export function isPagePath(path: string): boolean {
  return /[^/]\.html?$/iu.test(path);
}

/**
 * A tab left open keeps asking for its dev server, over HTTP or by reconnecting a WebSocket.
 * Nobody is looking at it, so this is no visit.
 */
export function isLeftOpenTab(headers: IncomingHttpHeaders): boolean {
  return headers.upgrade !== undefined || (headers.accept ?? '').includes('vite-ping');
}
