import { expect, it } from 'vitest';
import { VerityClient } from './api.js';

function respond(data: unknown, status: number): typeof fetch {
  return () =>
    Promise.resolve(
      new Response(JSON.stringify(data), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
}

// A deletion the server accepted but is still finishing is a success: treating
// it as an error showed "Could not delete session" for a session that vanished.
it('resolves an accepted (202) deletion the server is still finishing', async () => {
  const fetch = respond({ sessionId: 's1', cleanup: 'pending', deletion: 'pending' }, 202);
  const client = new VerityClient({ baseUrl: 'http://host', fetch });
  await expect(client.deleteSession('s1')).resolves.toEqual({
    sessionId: 's1',
    cleanup: 'pending',
    deletion: 'pending',
  });
});
