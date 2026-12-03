import Fastify, { type FastifyInstance } from 'fastify';
import type { EventStore } from '@verity/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LocalPreviewManager } from './local-preview-manager.js';
import { registerLocalPreviewRoutes } from './local-preview-routes.js';
import { registerMessageSearchRoute } from './message-search-route.js';
import { pairedRoutePolicy } from './paired-route-policy.js';
import type { PreviewShareManager } from './preview-share-manager.js';
import { registerPreviewShareRoutes } from './preview-share-routes.js';
import { registerRepairRoutes } from './repair-routes.js';

/** Fastify with the signed-in person taken from a test header, as the paired-device
 *  gate would set it; route admission itself is paired-route-policy's job. */
function appAs(): FastifyInstance {
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    const user = request.headers['x-test-user'];
    request.localUserId = typeof user === 'string' ? user : null;
  });
  return app;
}

/** `admin` administers; `exe` may execute in p1; `reader` only reads p1. */
const access = {
  isActiveAdministrator: async (user: string) => user === 'admin',
  hasProjectPermission: async (user: string, projectId: string, permission: string) =>
    projectId === 'p1' &&
    (user === 'exe' ||
      (user === 'coder' && permission !== 'manage') ||
      (user === 'reader' && permission === 'read')),
};

describe('routes members use', () => {
  it('admits signed-in people to the routes whose handlers check them', () => {
    for (const [method, url] of [
      ['POST', '/devices/:id/push-token'],
      ['GET', '/preview-capabilities'],
      ['DELETE', '/local-shares/:shareId'],
      ['DELETE', '/public-shares/:shareId'],
      ['GET', '/search/messages'],
    ] as const)
      expect(pairedRoutePolicy(method, url), `${method} ${url}`).toEqual({ kind: 'active_user' });
    expect(pairedRoutePolicy('GET', '/sessions/:id/qa-approvals')).toEqual({
      kind: 'session',
      parameter: 'id',
      permission: 'read',
    });
  });
});

describe('stopping a preview share', () => {
  const localManager = {
    find: (id: string) => (id === 'local-1' ? { id, projectId: 'p1', sessionId: 's1' } : undefined),
    stop: vi.fn(async () => true),
  };
  const publicManager = { stop: vi.fn(async () => true) };
  beforeEach(() => {
    localManager.stop.mockClear();
    publicManager.stop.mockClear();
  });
  const eventStore = {
    ...access,
    getPublicPreviewShare: async (id: string) =>
      id === 'public-1' ? { id, projectId: 'p1' } : undefined,
  } as unknown as EventStore;
  const app = appAs();
  registerLocalPreviewRoutes(app, {
    eventStore,
    manager: localManager as unknown as LocalPreviewManager,
  });
  registerPreviewShareRoutes(app, {
    eventStore,
    manager: publicManager as unknown as PreviewShareManager,
  });
  const stop = (user: string, url: string) =>
    app.inject({ method: 'DELETE', url, headers: { 'x-test-user': user } });

  it.each(['/local-shares/local-1', '/public-shares/public-1'])(
    'lets whoever may execute in the share project stop %s, not a reader',
    async (url) => {
      // A reader who could stop a share could take down someone else's live link.
      expect((await stop('reader', url)).statusCode).toBe(403);
      expect((await stop('stranger', url)).statusCode).toBe(403);
      expect(localManager.stop).not.toHaveBeenCalled();
      expect(publicManager.stop).not.toHaveBeenCalled();
      expect((await stop('exe', url)).statusCode).toBe(204);
      expect((await stop('admin', url)).statusCode).toBe(204);
    },
  );

  it('answers an unknown share as not found before deciding anything', async () => {
    expect((await stop('reader', '/local-shares/missing')).statusCode).toBe(404);
    expect((await stop('reader', '/public-shares/missing')).statusCode).toBe(404);
  });
});

describe('searching messages', () => {
  const searchMessages = vi.fn<(input: { projectIds?: readonly string[] }) => Promise<never[]>>(
    async () => [],
  );
  const app = appAs();
  registerMessageSearchRoute(app, {
    eventStore: {
      searchMessages,
      isActiveAdministrator: access.isActiveAdministrator,
      listReadableProjectIds: async (user: string) => (user === 'reader' ? ['p1'] : []),
    },
  });

  it('limits a member to the projects they may read and leaves administrators unfiltered', async () => {
    await app.inject({ url: '/search/messages?q=offline', headers: { 'x-test-user': 'reader' } });
    await app.inject({ url: '/search/messages?q=offline', headers: { 'x-test-user': 'admin' } });
    // Without the filter a member's search would quote other projects' messages.
    expect(searchMessages.mock.calls[0]).toEqual([expect.objectContaining({ projectIds: ['p1'] })]);
    expect(searchMessages.mock.calls[1]?.[0]).not.toHaveProperty('projectIds');
  });
});

describe('QA approvals of a session', () => {
  const proposal = { id: 'q1', project_id: 'p1' };
  const store = {
    ...access,
    repairs: {
      projectQA: { roleForSession: async () => ({ project_id: 'p1' }) },
      qaProposals: async () => [proposal, { id: 'q2', project_id: 'p2' }],
    },
  } as unknown as EventStore;
  const app = appAs();
  registerRepairRoutes(app, store);
  const read = async (user: string) =>
    (
      await app.inject({ url: '/sessions/s1/qa-approvals', headers: { 'x-test-user': user } })
    ).json<unknown>();

  it('lists proposals to people with Code and an empty card to readers', async () => {
    expect(await read('coder')).toEqual({ proposals: [proposal] });
    expect(await read('admin')).toEqual({ proposals: [proposal] });
    // A refusal here would show up as an error in every session a reader opens.
    expect(await read('reader')).toEqual({ proposals: [] });
  });
});
