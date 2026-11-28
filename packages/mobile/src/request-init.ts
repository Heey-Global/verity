/** Local transport scheduling metadata; fetch implementations may ignore it. */
export type TransportLane = 'interactive' | 'background';
export interface TransportRequestInit extends RequestInit {
  transportLane?: TransportLane;
}

export function readTransportLane(path: string): TransportLane {
  const pathname = path.split('?')[0]!;
  // Conversation, model picking and the project page must not queue behind slow reads.
  return pathname === '/assistant/conversation' ||
    /^\/(?:sessions|projects(?:\/[^/]+)?|models)$/u.test(pathname) ||
    /^\/sessions\/[^/]+(?:\/(?:events|activity|history\/v1))?$/u.test(pathname)
    ? 'interactive'
    : 'background';
}

/**
 * Every string body the client sends is JSON. Left untyped, the native pinned
 * transport sends it with no content type, which the server refuses with 415
 * before the route runs, while fetch labels it text/plain, which the route's
 * schema then rejects. A call that forgot the header would fail only on some
 * transports, so the type is declared here once. An explicit content type
 * always wins.
 */
export function withJsonContentType<T extends RequestInit>(init: T): T {
  if (typeof init.body !== 'string') return init;
  const given = init.headers;
  // The client spreads headers as a plain record later, so a `Headers` or tuple
  // input is flattened here or its entries would be dropped; a plain record keeps
  // its own header names.
  const headers: Record<string, string> =
    given instanceof Headers || Array.isArray(given)
      ? Object.fromEntries(new Headers(given).entries())
      : { ...(given as Record<string, string> | undefined) };
  if (Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) return init;
  return { ...init, headers: { 'content-type': 'application/json', ...headers } };
}
