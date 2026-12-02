import Fastify from 'fastify';
import { expect, it } from 'vitest';
import type { EventStore, HttpMcpConnectionRecord } from '@verity/store';

import { registerHttpMcpConnectionRoutes } from './http-mcp-connections-route.js';

const connection = (
  id: string,
  ownerUserId: string,
  overrides: Partial<HttpMcpConnectionRecord> = {},
): HttpMcpConnectionRecord => ({
  id,
  ownerUserId,
  name: id,
  url: `https://${id}.example.test/mcp`,
  authorization: null,
  enabled: true,
  ...overrides,
});

// A member's project settings list the MCP servers their own turns can call.
// Listing the administrator's signed-in servers would promise tools that never
// run for the member, and would name connections that are not theirs.
it('lists only the project MCP servers the asking person’s turns can call', async () => {
  const connections = [
    connection('docs', 'admin'),
    connection('notion', 'admin', { authorization: 'Bearer admin-secret' }),
    connection('mine', 'lena', { authType: 'oauth', authorization: 'Bearer lena-secret' }),
    connection('paused', 'admin', { enabled: false }),
    connection('unbound', 'admin'),
  ];
  const store = {
    listHttpMcpConnections: async (owner?: string) =>
      connections.filter((entry) => owner === undefined || entry.ownerUserId === owner),
    listProjectMcpBindings: async () =>
      ['docs', 'notion', 'mine', 'paused'].map((connectionId) => ({
        projectId: 'p',
        connectionId,
        enabled: true,
      })),
  } as unknown as EventStore;
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  registerHttpMcpConnectionRoutes(app, store);
  try {
    const read = async (user: string) =>
      (
        await app.inject({
          method: 'GET',
          url: '/projects/p/mcp-servers',
          headers: { 'x-test-user': user },
        })
      ).json<{ servers: { id: string; name: string }[] }>().servers;
    expect(await read('lena')).toEqual([
      { id: 'docs', name: 'docs' },
      { id: 'mine', name: 'mine' },
    ]);
    expect((await read('admin')).map((server) => server.id)).toEqual(['docs', 'notion']);
  } finally {
    await app.close();
  }
});
