import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';

import {
  registerKnowledgeFileRoutes,
  type KnowledgeFileRouteDeps,
} from './knowledge-file-routes.js';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** The project knowledge routes with the signed-in person from a test header, as
 *  the paired-device gate sets it; `manager` may change p1's knowledge. */
function knowledgeApp(mayEditProject?: KnowledgeFileRouteDeps['mayEditProject']) {
  app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    const user = request.headers['x-test-user'];
    request.localUserId = typeof user === 'string' ? user : null;
  });
  const unused = () => Promise.reject(new Error('not used here'));
  registerKnowledgeFileRoutes(app, {
    resolveProjectRoot: async () => '/knowledge/p1',
    content: async () => ({ content: '# Page', version: 'v', editable: true }),
    list: unused,
    download: unused,
    write: unused,
    remove: unused,
    ...(mayEditProject ? { mayEditProject } : {}),
  } as unknown as KnowledgeFileRouteDeps);
  return app;
}

const readPage = (server: FastifyInstance, user: string) =>
  server.inject({
    url: '/projects/p1/knowledge/files/content?path=insights/page.md',
    headers: { 'x-test-user': user },
  });

it('offers the editor only to people the write route admits', async () => {
  const mayEditProject = vi.fn(
    async (request: { localUserId: string | null }, project: string) =>
      request.localUserId === 'manager' && project === 'p1',
  );
  const server = knowledgeApp(mayEditProject);
  // The page itself stays readable; only the editor would end in "forbidden".
  expect((await readPage(server, 'reader')).json()).toMatchObject({
    content: '# Page',
    editable: false,
  });
  expect((await readPage(server, 'manager')).json()).toMatchObject({ editable: true });
  expect(mayEditProject).toHaveBeenCalledWith(expect.anything(), 'p1');
});

it('leaves pages editable where no right is wired', async () => {
  expect((await readPage(knowledgeApp(), 'reader')).json()).toMatchObject({ editable: true });
});
