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
 * transports, so the type is declared here once. Callers pass plain-object
 * headers; an explicit content type always wins.
 */
export function withJsonContentType<T extends RequestInit>(init: T): T {
  const headers = (init.headers as Record<string, string> | undefined) ?? {};
  if (
    typeof init.body !== 'string' ||
    Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')
  )
    return init;
  return { ...init, headers: { 'content-type': 'application/json', ...headers } };
}
