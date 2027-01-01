import Fastify from 'fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { EGRESS_ONCE_MS, EventStore } from '@verity/store';
import { createTestDb } from '@verity/store/testing';
import { evaluateProjectEgress } from './project-egress-policy.js';
import type { ProjectDestinationState } from './project-egress-lifecycle.js';
import { registerProjectEgressRoutes } from './project-egress-routes.js';
import type { ProjectEgressResume } from './project-egress-resume.js';
import { authorizePairedRoute } from './paired-route-policy.js';
const admin = '00000000-0000-4000-8000-000000000001';
let ctx: Awaited<ReturnType<typeof createTestDb>>;
const app = Fastify();
let userId: string | undefined = admin;
const destinations = vi.fn<
  (id: string, targets: { host: string }[]) => Promise<ProjectDestinationState[] | undefined>
>(async () => undefined);
const resume = vi.fn<ProjectEgressResume>(async () => true);
beforeAll(async () => {
  ctx = await createTestDb();
  await sql`insert into projects(id, owner, repo, container_name, kind, state, overview_visible)
    values ('a', 'o', 'r', 'a', 'local', 'absent', true)`.execute(ctx.db);
  app.addHook('preHandler', (request, _reply, done) => {
    request.localUserId = userId ?? null;
    done();
  });
  registerProjectEgressRoutes(
    app,
    new EventStore(ctx.db).projectEgress,
    () => Promise.resolve({ protection: 'off', sandboxProtection: 'protected' }),
    resume,
    undefined,
    destinations,
  );
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await ctx.close();
});
it('includes the server switch and running generation status on request', async () => {
  const ordinary = await app.inject({ method: 'GET', url: '/projects/a/egress' });
  expect(ordinary.json().policy).not.toHaveProperty('protection');
  // Newer apps offer "Allow once" only to a server that says it accepts it.
  expect(ordinary.json().policy.allowOnce).toBe(true);
  const settings = await app.inject({ method: 'GET', url: '/projects/a/egress?status=1' });
  expect(settings.json().policy).toMatchObject({
    protection: 'off',
    sandboxProtection: 'protected',
  });
});

it('registers management routes with explicit project rights', async () => {
  const permissions: string[] = [];
  const authority = {
    isActiveLocalUser: async () => true,
    isActiveAdministrator: async () => false,
    getSession: async () => undefined,
    hasProjectPermission: async (
      _user: string,
      _project: string,
      permission: 'read' | 'execute' | 'manage',
    ) => {
      permissions.push(permission);
      return true;
    },
  };
  for (const path of ['decisions', 'reopen', 'revoke', 'permanent', 'host-block', 'requests'])
    expect(
      await authorizePairedRoute(authority, admin, 'POST', '/projects/:id/egress/' + path, {
        id: 'a',
      }),
    ).toBe('allow');
  expect(permissions).toEqual(['manage', 'manage', 'manage', 'manage', 'manage', 'execute']);
});
it('rejects missing identity, private targets and client-supplied authority', async () => {
  userId = undefined;
  expect((await app.inject({ method: 'GET', url: '/projects/a/egress' })).statusCode).toBe(403);
  userId = admin;
  for (const payload of [
    { host: '127.0.0.1', protocol: 'tcp', port: 443 },
    { host: 'example.com', protocol: 'tcp', port: 443, approvedBy: admin },
  ])
    expect(
      (await app.inject({ method: 'POST', url: '/projects/a/egress/requests', payload }))
        .statusCode,
    ).toBe(400);
});
it('never turns broker or system hostnames into direct rules or cards', async () => {
  userId = admin;
  const before = (await app.inject({ method: 'GET', url: '/projects/a/egress' })).json<{
    policy: { requests: Record<string, unknown> };
  }>();
  for (const [path, payload] of [
    ['requests', { host: 'API.GitHub.com', protocol: 'tcp', port: 443 }],
    ['reopen', { target: { host: 'www.googleapis.com', protocol: 'tcp', port: 443 }, revision: 0 }],
    [
      'permanent',
      { target: { host: 'registry.npmjs.org', protocol: 'tcp', port: 443 }, revision: 0 },
    ],
  ] as const) {
    const response = await app.inject({
      method: 'POST',
      url: `/projects/a/egress/${path}`,
      payload,
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: 'broker_required' });
  }
  const after = (await app.inject({ method: 'GET', url: '/projects/a/egress' })).json<{
    policy: { requests: Record<string, unknown> };
  }>();
  expect(after.policy.requests).toEqual(before.policy.requests);
});
it('refuses to approve a stored request for a broker destination', async () => {
  userId = admin;
  // Simulate a request recorded before classification existed.
  const created = await new EventStore(ctx.db).projectEgress.request('a', admin, {
    host: 'uploads.github.com',
    protocol: 'tcp',
    port: 443,
  });
  if (!('id' in created)) throw new Error('Expected a stored request');
  const approve = await app.inject({
    method: 'POST',
    url: '/projects/a/egress/decisions',
    payload: { requestId: created.id, revision: created.revision, allow: true },
  });
  expect(approve.statusCode).toBe(403);
  expect(approve.json()).toMatchObject({ error: 'broker_required', route: 'forge' });
  const deny = await app.inject({
    method: 'POST',
    url: '/projects/a/egress/decisions',
    payload: { requestId: created.id, revision: created.revision, allow: false },
  });
  expect(deny.statusCode).toBe(200);
  const unknown = await app.inject({
    method: 'POST',
    url: '/projects/a/egress/decisions',
    payload: { requestId: '00000000-0000-4000-8000-0000000000ff', revision: 0, allow: true },
  });
  expect(unknown.statusCode).toBe(404);
});
it('creates and approves a draft rule without advertising enforcement or replay', async () => {
  const created = await app.inject({
    method: 'POST',
    url: '/projects/a/egress/requests',
    payload: { host: 'example.com', protocol: 'tcp', port: 443 },
  });
  expect(created.statusCode).toBe(200);
  const body = created.json<{ enforcement: string; request: { id: string; revision: number } }>();
  expect(body.enforcement).toBe('unavailable');
  const approved = await app.inject({
    method: 'POST',
    url: '/projects/a/egress/decisions',
    payload: { requestId: body.request.id, revision: body.request.revision, allow: true },
  });
  expect(approved.statusCode).toBe(200);
  expect(approved.json()).toMatchObject({
    enforcement: 'unavailable',
    request: { status: 'allowed' },
  });
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/projects/a/egress/decisions',
        payload: { requestId: body.request.id, revision: body.request.revision, allow: true },
      })
    ).statusCode,
  ).toBe(409);
});

it('approves a pending request without an expiry when explicitly requested', async () => {
  const store = new EventStore(ctx.db).projectEgress;
  const target = { host: 'always.example.com', protocol: 'tcp' as const, port: 443 };
  const request = await store.request('a', admin, target);
  if ('covered' in request) throw new Error('unexpected coverage');
  const response = await app.inject({
    method: 'POST',
    url: '/projects/a/egress/decisions',
    payload: { requestId: request.id, revision: request.revision, allow: true, duration: 'always' },
  });
  expect(response.statusCode).toBe(200);
  expect((await store.read('a', admin)).grants).toContainEqual(
    expect.objectContaining({ target, expiresAt: null }),
  );
});

it('approves a pending request once for five minutes', async () => {
  const store = new EventStore(ctx.db).projectEgress;
  const target = { host: 'once.example.com', protocol: 'tcp' as const, port: 443 };
  const request = await store.request('a', admin, target);
  if ('covered' in request) throw new Error('unexpected coverage');
  const before = Date.now();
  const response = await app.inject({
    method: 'POST',
    url: '/projects/a/egress/decisions',
    payload: { requestId: request.id, revision: request.revision, allow: true, duration: 'once' },
  });
  expect(response.statusCode).toBe(200);
  const grant = (await store.read('a', admin)).grants.find((g) => g.target.host === target.host);
  expect(grant?.expiresAt).toBeGreaterThanOrEqual(before + EGRESS_ONCE_MS);
  expect(grant?.expiresAt).toBeLessThanOrEqual(Date.now() + EGRESS_ONCE_MS);
  // A one-time answer is never bound to a session.
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/projects/a/egress/decisions',
        payload: {
          requestId: request.id,
          revision: request.revision,
          allow: true,
          duration: 'once',
          sessionId: 's1',
        },
      })
    ).statusCode,
  ).toBe(400);
});

it('supports permanent grants created directly in settings and revocation', async () => {
  const read = await app.inject({ method: 'GET', url: '/projects/a/egress' });
  const revision = read.json<{ policy: { revision: number } }>().policy.revision;
  const permanent = await app.inject({
    method: 'POST',
    url: '/projects/a/egress/permanent',
    payload: { target: { host: 'example.org', protocol: 'tcp', port: 443 }, revision },
  });
  expect(permanent.statusCode).toBe(200);
  const grant = permanent.json<{ grant: { id: string; expiresAt: number | null } }>().grant;
  expect(grant.expiresAt).toBeNull();
  const revoked = await app.inject({
    method: 'POST',
    url: '/projects/a/egress/revoke',
    payload: { grantId: grant.id, revision: revision + 1 },
  });
  expect(revoked.statusCode).toBe(200);
});

it('retains denial through the real JSONB persistence roundtrip', async () => {
  const store = new EventStore(ctx.db).projectEgress;
  const target = { host: 'denied.example.com', protocol: 'tcp' as const, port: 443 };
  const request = await store.request('a', admin, target);
  if ('covered' in request) throw new Error('unexpected coverage');
  await store.decide('a', admin, request.id, request.revision, false);
  const policy = await store.read('a', admin);
  expect(
    evaluateProjectEgress(
      {
        projectId: 'a',
        policyProjectId: 'a',
        identityCurrent: true,
        sponsorAuthorized: true,
        route: 'direct',
      },
      policy,
      target,
      Date.now(),
    ).decision,
  ).toBe('deny');
});

it('blocks all ports for a host, then unblocks without restoring its grants', async () => {
  const store = new EventStore(ctx.db).projectEgress;
  const host = 'blockable.example.com';
  const ssh = { host, protocol: 'tcp' as const, port: 22 };
  const https = { ...ssh, port: 443 };
  const before = await store.read('a', admin);
  await store.setPermanent('a', admin, ssh, before.revision);
  await store.setPermanent('a', admin, https, before.revision + 1);
  const post = (blocked: boolean, revision: number) =>
    app.inject({
      method: 'POST',
      url: '/projects/a/egress/host-block',
      payload: { host, blocked, revision },
    });

  expect((await post(true, before.revision)).statusCode).toBe(409);
  expect((await post(true, before.revision + 2)).statusCode).toBe(200);
  const blocked = await store.readForAdmission('a');
  expect(blocked.blockedHosts?.[host]?.blockedBy).toBe(admin);
  expect(blocked.grants.filter((grant) => grant.target.host === host)).toEqual([
    expect.objectContaining({ target: ssh, revokedAt: expect.any(Number) }),
    expect.objectContaining({ target: https, revokedAt: expect.any(Number) }),
  ]);
  await expect(store.request('a', admin, ssh)).rejects.toMatchObject({ code: 'forbidden' });
  expect((await post(false, blocked.revision)).statusCode).toBe(200);
  expect(
    (await store.readForAdmission('a')).grants.some((grant) => grant.target.host === host),
  ).toBe(false);
  await expect(store.request('a', admin, ssh)).resolves.toMatchObject({ status: 'pending' });
});

it('continues the deciding session only after an approval, and keeps the decision if that fails', async () => {
  const store = new EventStore(ctx.db).projectEgress;
  const decide = async (host: string, allow: boolean) => {
    const request = await store.request('a', admin, { host, protocol: 'tcp', port: 443 });
    if ('covered' in request) throw new Error('unexpected coverage');
    const response = await app.inject({
      method: 'POST',
      url: '/projects/a/egress/decisions',
      payload: {
        requestId: request.id,
        revision: request.revision,
        allow,
        ...(allow ? { duration: 'always' } : {}),
        resumeSessionId: 'session-a',
      },
    });
    expect(response.statusCode).toBe(200);
    return response.json<{ resumed: boolean }>().resumed;
  };
  resume.mockClear();
  expect(await decide('resume.example.com', true)).toBe(true);
  expect(resume).toHaveBeenCalledWith({
    projectId: 'a',
    sessionId: 'session-a',
    userId: admin,
    request: expect.objectContaining({ status: 'allowed' }),
  });
  // A denial must not wake the agent: it would retry a destination nobody approved.
  resume.mockClear();
  expect(await decide('denied-resume.example.com', false)).toBe(false);
  expect(resume).not.toHaveBeenCalled();
  resume.mockRejectedValueOnce(new Error('conductor unavailable'));
  expect(await decide('kept.example.com', true)).toBe(false);
  expect((await store.read('a', admin)).grants).toContainEqual(
    expect.objectContaining({ target: expect.objectContaining({ host: 'kept.example.com' }) }),
  );
});

it('marks saved rules the running sandbox does not have', async () => {
  const store = new EventStore(ctx.db).projectEgress;
  const hosts = ['open.example.com', 'closed.example.com', 'new.example.com'];
  for (const host of hosts)
    await store.setPermanent(
      'a',
      admin,
      { host, protocol: 'tcp', port: 443 },
      (await store.read('a', admin)).revision,
    );
  destinations.mockImplementation(async (_id, targets) =>
    targets.map(({ host }) =>
      host === 'closed.example.com'
        ? 'dns_failed'
        : host === 'new.example.com'
          ? 'pending'
          : 'active',
    ),
  );
  const read = async (url: string) => {
    const { policy } = (await app.inject({ method: 'GET', url })).json<{
      policy: { grants: { target: { host: string }; inactive?: string }[] };
    }>();
    return Object.fromEntries(
      policy.grants
        .filter((grant) => hosts.includes(grant.target.host))
        .map((grant) => [grant.target.host, grant.inactive]),
    );
  };
  // A rule saved a moment ago is still being applied, so it carries no warning yet.
  expect(await read('/projects/a/egress?status=1')).toEqual({
    'open.example.com': undefined,
    'closed.example.com': 'dns_failed',
    'new.example.com': undefined,
  });
  // A host that cannot tell leaves the rules as saved.
  destinations.mockRejectedValue(new Error('unreachable'));
  expect((await read('/projects/a/egress?status=1'))['closed.example.com']).toBeUndefined();
  destinations.mockClear();
  await read('/projects/a/egress');
  expect(destinations).not.toHaveBeenCalled();
});
