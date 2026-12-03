import { z } from 'zod';

import { VerityApiError } from './api-error.js';
import type { TransportRequestInit } from './api.js';

// A star is the person's own (ADR 0023 §1): it needs only read access and
// changes nobody else's Favorites.

const sessionFavoriteSchema = z.object({
  sessionId: z.string().min(1),
  favorite: z.boolean(),
});
export type SessionFavorite = z.infer<typeof sessionFavoriteSchema>;

export function sessionFavoriteClient(
  request: (path: string, init: TransportRequestInit) => Promise<Response>,
) {
  const patch = (path: string, body: Record<string, boolean>) =>
    request(path, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  /** Mark or unmark a session as a favorite; stored server-side so it syncs
   * across the person's devices. */
  return async (id: string, favorite: boolean): Promise<SessionFavorite> => {
    const session = `/sessions/${encodeURIComponent(id)}`;
    let res: Response;
    try {
      res = await patch(`${session}/favorite`, { favorite });
    } catch (err) {
      // An older server has no such route: its router answers "Not Found" (a
      // missing session is named), or its gate refuses a member the unknown
      // route as an administrator's. Its session PATCH stars instead: shared, as
      // every star was there. A refusal on a newer server is refused again.
      const older =
        err instanceof VerityApiError &&
        ((err.status === 404 && err.message === 'Not Found') || err.status === 403);
      if (!older) throw err;
      res = await patch(session, { favorite });
    }
    return sessionFavoriteSchema.parse(await res.json());
  };
}
