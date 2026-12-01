import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { conditionalJsonRoute } from './conditional-json.js';
import { liveResourceReader } from './server-live.js';

// The live observer re-read the session list, hundreds of kilobytes, every
// thirty seconds in full; most of the server's counted outbound bytes were
// these reads, which never left the process. The route already answers a
// matching tag with an empty 304: the reader has to ask with it.
it('revalidates a conditional route with the tag of the last answer', async () => {
  const app = Fastify();
  let sessions = [{ id: 'a' }];
  app.get('/sessions', conditionalJsonRoute, async () => sessions);
  await app.ready();
  try {
    const read = liveResourceReader(app, {}, {});
    const first = await read({ path: '/sessions' });
    expect(first).toMatchObject({ statusCode: 200, body: JSON.stringify(sessions) });
    expect(first.etag).toMatch(/^W\//u);
    expect(await read({ path: '/sessions' }, first.etag)).toEqual({
      statusCode: 304,
      body: '',
      etag: first.etag,
    });
    sessions = [{ id: 'a' }, { id: 'b' }];
    const changed = await read({ path: '/sessions' }, first.etag);
    expect(changed.statusCode).toBe(200);
    expect(changed.etag).not.toBe(first.etag);
  } finally {
    await app.close();
  }
});
