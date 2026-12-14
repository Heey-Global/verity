import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { EventStore, createSecretCipher } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { verifySecretAuditChain } from '@verity/secret-contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { authorizePairedRoute } from './paired-route-policy.js';
import { installSafeSecrets } from './safe-secret-routes.js';
import { installSecretDestinations } from './secret-destination-routes.js';
import { createPostgresSecretAuditLog, secretAuditSha256Hex } from './secret-audit-log.js';

let ctx: TestDb;
let store: EventStore;
beforeAll(async () => {
  ctx = await createTestDb();
  store = new EventStore(ctx.db, createSecretCipher('ef'.repeat(32)));
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  await store.upsertProject({
    id: 'p1',
    owner: 'acme',
    repo: 'p1',
    containerName: 'dev-acme-p1',
    state: 'active',
  });
  await ctx.db
    .insertInto('users')
    .values([
      { id: 'manager', role: 'member', status: 'active' },
      { id: 'coder', role: 'member', status: 'active' },
    ])
    .execute();
  await ctx.db
    .insertInto('project_memberships')
    .values([
      {
        project_id: 'p1',
        user_id: 'manager',
        can_read: true,
        can_execute: true,
        can_code: true,
        can_manage: true,
      },
      {
        project_id: 'p1',
        user_id: 'coder',
        can_read: true,
        can_execute: true,
        can_code: true,
        can_manage: false,
      },
    ])
    .execute();
  await store.safeSecrets.create({
    id: 'secret-1',
    projectId: 'p1',
    name: 'STRIPE_SECRET_KEY',
    usage: 'code',
    owner: { kind: 'project', projectId: 'p1' },
    createdBy: 'manager',
    ownerKey: { keyId: 'key-p1', wrapped: 'wrapped-p1' },
    sealed: { keyId: 'key-p1', nonce: 'AAAAAAAAAAAAAAAA', ciphertext: `${'a'.repeat(24)}==` },
  });
});

/** The routes behind the real route policy, as the Server mounts them. */
async function server(
  options: { policy?: boolean; refresh?: (secretKey: string) => Promise<void> } = {},
): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(rateLimit, { max: 100, timeWindow: 60_000 });
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  if (options.policy !== false)
    app.addHook('preHandler', async (request, reply) => {
      const outcome = await authorizePairedRoute(
        {
          isActiveLocalUser: async () => true,
          isActiveAdministrator: async () => false,
          hasProjectPermission: async (userId, _projectId, permission) =>
            userId === 'manager' || (userId === 'coder' && permission !== 'manage'),
          getSession: async () => undefined,
        },
        request.localUserId!,
        request.method,
        request.routeOptions.url!,
        request.params as Record<string, unknown>,
      );
      if (outcome !== 'allow') return reply.code(403).send();
    });
  const audit = createPostgresSecretAuditLog(ctx.db);
  installSafeSecrets(app, {
    store,
    audit,
    defaultDopplerNames: async () => [],
    safe: {} as never,
  });
  installSecretDestinations(app, {
    store,
    ...(options.refresh === undefined ? {} : { placeholderLeases: { refresh: options.refresh } }),
  });
  return app;
}

const call = (
  app: FastifyInstance,
  user: string,
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  payload?: object,
) =>
  app.inject({
    method,
    url,
    headers: { 'x-test-user': user },
    ...(payload === undefined ? {} : { payload }),
  });
const url = '/projects/p1/safe-secrets/secret-1/destinations';

describe('secret destinations (ADR 0036)', () => {
  it('lets a manager add and remove destinations, listed with the secret and audited', async () => {
    const app = await server();
    const added = await call(app, 'manager', 'POST', url, { destination: ' API.Stripe.com ' });
    expect(added.statusCode).toBe(200);
    expect(added.json()).toEqual({ destinations: ['api.stripe.com'] });
    const listed = await call(app, 'coder', 'GET', '/projects/p1/safe-secrets');
    expect(
      listed.json<{ secrets: { destinations: string[] }[] }>().secrets[0]?.destinations,
    ).toEqual(['api.stripe.com']);
    const removed = await call(app, 'manager', 'DELETE', `${url}/api.stripe.com`);
    expect(removed.json()).toEqual({ destinations: [] });

    const events = await createPostgresSecretAuditLog(ctx.db).query({ projectId: 'p1' });
    expect(verifySecretAuditChain(events, secretAuditSha256Hex).ok).toBe(true);
    expect(events.map((event) => event.change)).toEqual([
      {
        action: 'destination_added',
        reference: 'STRIPE_SECRET_KEY',
        secretId: 'secret-1',
        destination: 'api.stripe.com',
      },
      {
        action: 'destination_removed',
        reference: 'STRIPE_SECRET_KEY',
        secretId: 'secret-1',
        destination: 'api.stripe.com',
      },
    ]);
  });

  // Without this, a removed host stays reachable through a live placeholder until its next
  // renewal, up to five minutes later (ADR 0036: "revokes ... at once").
  it('renews the secret’s live placeholders as soon as a destination is removed', async () => {
    const refresh = vi.fn(async () => undefined);
    const app = await server({ refresh });
    await call(app, 'manager', 'POST', url, { destination: 'api.stripe.com' });
    expect(refresh).not.toHaveBeenCalled();
    await call(app, 'manager', 'DELETE', `${url}/api.stripe.com`);
    expect(refresh).toHaveBeenCalledExactlyOnceWith('builtin:secret-1');
  });

  it('refuses members without Manage at the route and again in the store', async () => {
    expect(
      (await call(await server(), 'coder', 'POST', url, { destination: 'a.example.com' }))
        .statusCode,
    ).toBe(403);
    // Without the route policy the store's own check still holds.
    const open = await call(await server({ policy: false }), 'coder', 'POST', url, {
      destination: 'a.example.com',
    });
    expect(open.statusCode).toBe(403);
    expect(open.json()).toMatchObject({ code: 'secret_manage_required' });
    expect(await store.secretDestinations.ofBuiltin(['secret-1'])).toEqual(new Map());
  });

  it('refuses destinations that would widen where the value can go', async () => {
    const app = await server();
    for (const destination of [
      '*.com',
      '10.0.0.1',
      'https://api.stripe.com',
      'api.stripe.com:443',
    ]) {
      const response = await call(app, 'manager', 'POST', url, { destination });
      expect(response.statusCode, destination).toBe(400);
      expect(response.json()).toMatchObject({ code: 'invalid_destination' });
    }
  });

  it('does not reach a secret of another project', async () => {
    const response = await call(
      await server(),
      'manager',
      'POST',
      '/projects/p1/safe-secrets/other/destinations',
      {
        destination: 'a.example.com',
      },
    );
    expect(response.statusCode).toBe(404);
  });
});
