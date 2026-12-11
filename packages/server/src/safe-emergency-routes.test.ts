import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';

import { installSafeEmergencyRoutes, type SafeEmergencyClient } from './safe-emergency-routes.js';

const app = Fastify();
afterEach(() => app.close());

it('requires Manage, binds a stop to the authenticated person, and rejects an unsigned resume', async () => {
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', (request, _reply, done) => {
    request.localUserId = request.headers['x-test-user']?.toString() ?? null;
    done();
  });
  const permission = vi.fn(async (userId: string) => userId === 'manager');
  const emergency = vi.fn<SafeEmergencyClient>().mockResolvedValue({
    type: 'emergency-stop',
    state: { projectId: 'project', stopped: false, lastSequence: 0 },
  });
  installSafeEmergencyRoutes(app, {
    emergency,
    store: {
      getProject: vi.fn().mockResolvedValue({ id: 'project' }),
      hasProjectPermission: permission,
    },
  });
  const url = '/projects/project/safe-secrets/emergency-stop';
  expect(
    (await app.inject({ method: 'POST', url, headers: { 'x-test-user': 'reader' } })).statusCode,
  ).toBe(403);
  expect(emergency).not.toHaveBeenCalled();
  expect(
    (await app.inject({ method: 'POST', url, headers: { 'x-test-user': 'manager' } })).statusCode,
  ).toBe(200);
  expect(permission).toHaveBeenLastCalledWith('manager', 'project', 'manage');
  expect(emergency).toHaveBeenCalledWith({
    action: 'stop',
    projectId: 'project',
    personId: 'manager',
  });
  expect(
    (
      await app.inject({
        method: 'POST',
        url: `${url}/resume`,
        headers: { 'x-test-user': 'manager' },
        payload: {},
      })
    ).statusCode,
  ).toBe(400);
  expect(emergency).toHaveBeenCalledOnce();
});
