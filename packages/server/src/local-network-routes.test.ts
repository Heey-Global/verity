import Fastify from 'fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { EventStore } from '@verity/store';
import { createTestDb } from '@verity/store/testing';
import { registerProjectEgressRoutes } from './project-egress-routes.js';

const admin = '00000000-0000-4000-8000-000000000001';
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let store: EventStore['projectEgress'];
const order: string[] = [];
const guard = {
  // Project b stands for one the guard does not cover, such as Verity Control.
  status: vi.fn((id: string) =>
    Promise.resolve<'enforced' | 'open' | undefined>(id === 'b' ? undefined : 'enforced'),
  ),
  refresh: vi.fn(() => Promise.resolve(void order.push('rules'))),
  problem: () => 'firewall_rules' as const,
};
const resume = vi.fn(() => {
  order.push('resume');
  return Promise.resolve(true);
});
const build = async (guarded: boolean) => {
  const app = Fastify();
  app.addHook('preHandler', (request, _reply, done) => {
    request.localUserId = admin;
    done();
  });
  registerProjectEgressRoutes(app, store, undefined, resume, guarded ? guard : undefined);
  await app.ready();
  return app;
};
let app: Awaited<ReturnType<typeof build>>;
const nas = { host: '100.101.20.7', protocol: 'tcp', port: 445 };
const revision = async () => (await store.read('a', admin)).revision;

beforeAll(async () => {
  ctx = await createTestDb();
  await sql`insert into projects(id, owner, repo, container_name, kind, state, overview_visible)
    values ('a', 'o', 'r', 'a', 'local', 'absent', true), ('b', 'o', 's', 'b', 'local', 'absent', true)`.execute(
    ctx.db,
  );
  store = new EventStore(ctx.db).projectEgress;
  app = await build(true);
});
afterAll(async () => {
  await app.close();
  await ctx.close();
});

it('enforces an approved local device before the waiting session continues', async () => {
  const request = await store.requestFromSandbox('a', { ...nas, protocol: 'tcp' });
  if (!('id' in request)) throw new Error('expected a request');
  order.length = 0;
  const response = await app.inject({
    method: 'POST',
    url: '/projects/a/egress/decisions',
    payload: {
      requestId: request.id,
      revision: await revision(),
      allow: true,
      duration: 'always',
      resumeSessionId: 's1',
    },
  });
  expect(response.statusCode).toBe(200);
  expect(order).toEqual(['rules', 'resume']);
  const policies = await store.policies(['a', 'b', 'elsewhere']);
  expect(policies.get('a')?.grants).toMatchObject([{ target: nas, expiresAt: null }]);
  expect(policies.get('b')?.grants).toEqual([]);
  // Unknown projects belong to another installation, whose networks stay untouched.
  expect(policies.has('elsewhere')).toBe(false);
});

it('accepts a device in advance and applies removing and blocking at once', async () => {
  const post = async (path: string, payload: object) => {
    guard.refresh.mockClear();
    const response = await app.inject({
      method: 'POST',
      url: `/projects/a/egress/${path}`,
      payload: { ...payload, revision: await revision() },
    });
    expect(response.statusCode).toBe(200);
    expect(guard.refresh).toHaveBeenCalledTimes(1);
    return response.json<{ grant?: { id: string } }>();
  };
  const { grant } = await post('permanent', {
    target: { host: '192.168.1.40', protocol: 'tcp', port: 5432 },
  });
  await post('revoke', { grantId: grant?.id });
  await post('host-block', { host: nas.host, blocked: true });
});

// A leftover duplicate would keep the device open after its rule was removed in the app.
it('keeps one rule per device and answers its waiting card', async () => {
  const printer = { host: '192.168.1.77', protocol: 'tcp' as const, port: 9100 };
  await store.requestFromSandbox('b', printer);
  const set = async () =>
    store.setPermanent('b', admin, printer, (await store.read('b', admin)).revision);
  const first = await set();
  expect((await set()).id).toBe(first.id);
  const policy = await store.read('b', admin);
  expect(policy.grants.filter((grant) => grant.revokedAt === undefined)).toHaveLength(1);
  expect(Object.values(policy.requests).map((request) => request.status)).toEqual(['allowed']);
});

it('never accepts metadata, loopback or VPN service addresses', async () => {
  for (const host of ['169.254.169.254', '127.0.0.1', '::1', 'fe80::1', '100.100.100.100'])
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/projects/a/egress/permanent',
          payload: { target: { host, protocol: 'tcp', port: 80 }, revision: await revision() },
        })
      ).statusCode,
    ).toBe(400);
});

it('says whether the block is in place, and stays silent on a server without one', async () => {
  const read = async (from: typeof app) =>
    (await from.inject({ method: 'GET', url: '/projects/a/egress' })).json<{
      policy: { localNetwork?: string };
    }>().policy.localNetwork;
  expect(await read(app)).toBe('enforced');
  guard.status.mockResolvedValueOnce('open');
  const open = await app.inject({ method: 'GET', url: '/projects/a/egress' });
  expect(open.json().policy).toMatchObject({
    localNetwork: 'open',
    localNetworkProblem: 'firewall_rules',
  });
  const uncovered = await app.inject({ method: 'GET', url: '/projects/b/egress' });
  expect(uncovered.statusCode).toBe(200);
  expect(uncovered.json().policy).not.toHaveProperty('localNetwork');
  const plain = await build(false);
  expect(await read(plain)).toBeUndefined();
  expect(
    (
      await plain.inject({
        method: 'POST',
        url: '/projects/a/egress/permanent',
        payload: { target: nas, revision: await revision() },
      })
    ).statusCode,
  ).toBe(400);
  await plain.close();
});
