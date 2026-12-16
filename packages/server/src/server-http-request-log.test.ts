import Fastify from 'fastify';
import { Writable } from 'node:stream';
import { expect, it } from 'vitest';

import { registerRequestLogging } from './server-http.js';

interface Line {
  level: number;
  msg: string;
  route?: string;
  projectId?: string;
  res?: { statusCode: number };
}

// Observed: Fastify's two info lines per request, mostly app polls, filled the
// container log so fast that a failed rebuild had rotated out within seconds.
it('keeps failures at info and drops successful requests to debug', async () => {
  const lines: Line[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      for (const line of chunk.toString().split('\n').filter(Boolean))
        lines.push(JSON.parse(line) as Line);
      done();
    },
  });
  const app = Fastify({ logger: { level: 'info', stream }, disableRequestLogging: true });
  registerRequestLogging(app);
  app.get('/projects/:id', async () => ({ ok: true }));
  app.post('/projects/:id/fail', async (_request, reply) => reply.code(409).send({}));
  try {
    await app.inject({ method: 'GET', url: '/projects/p1' });
    await app.inject({ method: 'POST', url: '/projects/p2/fail' });
  } finally {
    await app.close();
  }
  const completed = lines.filter((line) => line.msg === 'request completed');
  expect(completed).toHaveLength(1);
  expect(completed[0]).toMatchObject({
    level: 30,
    route: '/projects/:id/fail',
    projectId: 'p2',
    res: { statusCode: 409 },
  });
  expect(lines.some((line) => line.msg === 'incoming request')).toBe(false);
});
