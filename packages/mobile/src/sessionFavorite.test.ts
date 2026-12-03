import { describe, expect, it } from 'vitest';

import { VerityClient } from './api.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function sequence(...responses: Response[]) {
  const urls: string[] = [];
  const fetch = ((input: string | URL | Request) => {
    urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const next = responses.shift();
    if (!next) throw new Error('no response left');
    return Promise.resolve(next);
  }) as typeof globalThis.fetch;
  return { client: new VerityClient({ baseUrl: 'http://host', fetch }), urls };
}

describe('VerityClient.setSessionFavorite on an older server', () => {
  // A server from before personal stars has no favorite route; without the
  // fallback nobody could star a session there.
  it('stars through the session PATCH when the route is missing', async () => {
    const { client, urls } = sequence(
      // Fastify's own answer for a route it does not have.
      json(
        {
          message: 'Route PATCH:/sessions/s1/favorite not found',
          error: 'Not Found',
          statusCode: 404,
        },
        404,
      ),
      json({ sessionId: 's1', favorite: true }),
    );
    expect(await client.setSessionFavorite('s1', true)).toEqual({
      sessionId: 's1',
      favorite: true,
    });
    expect(urls).toEqual(['http://host/sessions/s1/favorite', 'http://host/sessions/s1']);
  });

  it('stars through the session PATCH when an older gate refuses the route', async () => {
    const { client, urls } = sequence(
      json({ error: 'administrator required' }, 403),
      json({ sessionId: 's1', favorite: false }),
    );
    expect(await client.setSessionFavorite('s1', false)).toEqual({
      sessionId: 's1',
      favorite: false,
    });
    expect(urls).toEqual(['http://host/sessions/s1/favorite', 'http://host/sessions/s1']);
  });

  it('does not retry a session the server says is missing', async () => {
    const { client, urls } = sequence(json({ error: 'session s9 not found' }, 404));
    await expect(client.setSessionFavorite('s9', true)).rejects.toMatchObject({ status: 404 });
    expect(urls).toEqual(['http://host/sessions/s9/favorite']);
  });
});
