import Fastify, { type FastifyInstance } from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { pairedRoutePolicy } from './paired-route-policy.js';
import { registerProjectCollectionRoutes } from './project-collection-routes.js';
import { registerSessionOrderRoute } from './session-order-route.js';
import { registerViewStateRoutes } from './view-state-routes.js';

// Stars and order are each person's own (ADR 0023 §1): an administrator keeps
// the central order everyone starts from, a member arranges the overview for
// themselves. A member's change landing in the shared order would rearrange
// everyone else's overview.

/** Fastify with the signed-in person taken from a test header, as the gate would. */
function appAs(): FastifyInstance {
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    const user = request.headers['x-test-user'];
    request.localUserId = typeof user === 'string' ? user : null;
  });
  return app;
}

/** `admin` administers; `reader` only reads p1. */
const access = {
  isActiveAdministrator: async (user: string) => user === 'admin',
  hasProjectPermission: async (user: string, projectId: string) =>
    projectId === 'p1' && user === 'reader',
};

describe('who may change the overview', () => {
  it('lets a reader star sessions and order what they may read', () => {
    expect(pairedRoutePolicy('PATCH', '/sessions/:id/favorite')).toEqual({
      kind: 'session',
      parameter: 'id',
      permission: 'read',
    });
    for (const url of ['/projects/order', '/sessions/order'])
      expect(pairedRoutePolicy('PATCH', url), url).toEqual({ kind: 'active_user' });
  });
});

describe('ordering sessions', () => {
  const setup = () => {
    const app = appAs();
    const reorderSessions = vi.fn().mockResolvedValue(['a', 'b']);
    const setSessionOrder = vi.fn().mockResolvedValue(undefined);
    registerSessionOrderRoute(app, {
      store: { ...access, reorderSessions, viewState: { setSessionOrder } } as never,
    });
    const order = (user: string, projectId: string | null) =>
      app.inject({
        method: 'PATCH',
        url: '/sessions/order',
        headers: { 'x-test-user': user },
        payload: { projectId, ids: ['b', 'a'] },
      });
    return { order, reorderSessions, setSessionOrder };
  };

  it('keeps a member’s order for them alone', async () => {
    const { order, reorderSessions, setSessionOrder } = setup();
    const response = await order('reader', 'p1');
    expect(response.json()).toEqual({ ids: ['b', 'a'] });
    expect(setSessionOrder).toHaveBeenCalledWith('reader', 'p1', ['b', 'a']);
    expect(reorderSessions).not.toHaveBeenCalled();
  });

  it('sets the central order for an administrator', async () => {
    const { order, reorderSessions, setSessionOrder } = setup();
    expect((await order('admin', 'p1')).json()).toEqual({ ids: ['a', 'b'] });
    expect(reorderSessions).toHaveBeenCalledWith('p1', ['b', 'a']);
    expect(setSessionOrder).not.toHaveBeenCalled();
  });

  it('refuses a member a project they cannot read and sessions outside a project', async () => {
    const { order, setSessionOrder } = setup();
    expect((await order('reader', 'p2')).statusCode).toBe(404);
    expect((await order('reader', null)).statusCode).toBe(403);
    expect(setSessionOrder).not.toHaveBeenCalled();
  });
});

describe('ordering projects', () => {
  it('keeps a member’s order for them and sets the central one for an administrator', async () => {
    const app = appAs();
    const reorder = vi.fn().mockResolvedValue([{ id: 'central' }]);
    const reorderOwn = vi.fn().mockResolvedValue(undefined);
    const listOverview = vi.fn().mockResolvedValue([{ id: 'own' }]);
    registerProjectCollectionRoutes(app, {
      store: access,
      reorder,
      reorderOwn,
      listOverview,
    } as never);
    const order = (user: string) =>
      app.inject({
        method: 'PATCH',
        url: '/projects/order',
        headers: { 'x-test-user': user },
        payload: { ids: ['p2', 'p1'] },
      });
    expect((await order('reader')).json()).toEqual([{ id: 'own' }]);
    expect(reorderOwn).toHaveBeenCalledWith(['p2', 'p1'], 'reader');
    expect(reorder).not.toHaveBeenCalled();
    expect((await order('admin')).json()).toEqual([{ id: 'central' }]);
    expect(reorder).toHaveBeenCalledWith(['p2', 'p1'], 'admin');
    expect(reorderOwn).toHaveBeenCalledTimes(1);
  });
});

describe('starring a session', () => {
  it('stars it for the person asking only', async () => {
    const app = appAs();
    const setSessionFavorite = vi.fn(async (_user: string, id: string) => id === 's1');
    registerViewStateRoutes(app, { store: { viewState: { setSessionFavorite } } as never });
    const star = (id: string) =>
      app.inject({
        method: 'PATCH',
        url: `/sessions/${id}/favorite`,
        headers: { 'x-test-user': 'reader' },
        payload: { favorite: true },
      });
    expect((await star('s1')).json()).toEqual({ sessionId: 's1', favorite: true });
    expect(setSessionFavorite).toHaveBeenCalledWith('reader', 's1', true);
    expect((await star('missing')).statusCode).toBe(404);
  });
});
