import Fastify from 'fastify';
import { sql } from 'kysely';
import { ProjectEgressStore } from '@verity/store';
import { createTestDb } from '@verity/store/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { createPostgresAuditLog } from './audit-log.js';
import { createAuditRecorder } from './audit-recorder.js';
import { registerAuditRoutes } from './audit-routes.js';
import { authorizePairedRoute } from './paired-route-policy.js';
import {
  createProjectEgressAuditWriter,
  registerProjectEgressActivity,
} from './project-egress-audit.js';

const admin = '00000000-0000-4000-8000-000000000001';
const target = { host: 'egress.example.com', protocol: 'tcp' as const, port: 443 };
const identity = { release: 'test', generation: null };
const app = Fastify();
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let store: ProjectEgressStore;
let host: ProjectEgressStore;
let requester = admin;
let now = 1_000;
type Activity = { events: { kind: string }[] };

beforeAll(async () => {
  ctx = await createTestDb();
  await sql`insert into users(id, role, status) values ('reader', 'member', 'active')`.execute(
    ctx.db,
  );
  await sql`insert into projects(id, owner, repo, container_name, kind, state, overview_visible)
    values ('a', 'owner', 'a', 'a', 'local', 'absent', true), ('b', 'owner', 'b', 'b', 'local', 'absent', true)`.execute(
    ctx.db,
  );
  await sql`insert into project_memberships(project_id, user_id, can_read, can_execute, can_manage)
    values ('a', 'reader', true, false, false)`.execute(ctx.db);
  store = new ProjectEgressStore(ctx.db, () => now);
  host = new ProjectEgressStore(ctx.db, () => now);
  const log = createPostgresAuditLog(ctx.db);
  store.setAuditWriter(createProjectEgressAuditWriter(log));
  app.addHook('preHandler', (request, _reply, done) => {
    request.localUserId = requester;
    done();
  });
  registerProjectEgressActivity(app, store, log);
  registerAuditRoutes(app, {
    log,
    recorder: createAuditRecorder(log, { server: async () => identity }),
    sessionName: async () => null,
    flushNetworkAudit: (projectId) => store.flushAuditOutbox(projectId),
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx?.close();
});

it('co-records each decision, retains host requests through polling retries, and isolates activity by project', async () => {
  const request = await host.requestFromSandbox('a', target);
  expect(await host.requestFromSandbox('a', target)).toEqual(request);
  if (!('id' in request)) throw new Error('expected a request');
  await store.decide('a', admin, request.id, request.revision, true, 'always');
  const policy = await store.read('a', admin);
  await store.revoke('a', admin, policy.grants[0]!.id, policy.revision);
  await host.requestFromSandbox('b', { ...target, host: 'other.example.com' });

  requester = 'reader';
  const page = await app.inject('/projects/a/egress/activity?limit=2');
  expect(page.statusCode).toBe(200);
  expect(page.headers['cache-control']).toBe('no-store');
  const first = page.json();
  expect(first.events).toHaveLength(2);
  expect(first.nextBefore).toEqual(expect.any(String));
  const next = await app.inject(`/projects/a/egress/activity?limit=2&before=${first.nextBefore}`);
  const events = [...first.events, ...next.json().events];
  expect(events).toHaveLength(4);
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'network.requested',
        initiator: { kind: 'system', trigger: 'sandbox_network' },
      }),
      expect.objectContaining({
        kind: 'network.allowed',
        initiator: { kind: 'user', isRequester: false },
        payload: { ...target, expiresAt: null, occurredAt: new Date(now).toISOString() },
      }),
      expect.objectContaining({ kind: 'network.revoked' }),
      expect.objectContaining({
        kind: 'network.lookup_blocked',
        payload: { host: target.host, occurredAt: new Date(now).toISOString() },
      }),
    ]),
  );
  expect((await app.inject('/projects/b/egress/activity')).statusCode).toBe(403);
  expect((await app.inject('/projects/a/egress/activity?projectId=b')).statusCode).toBe(400);
  const authority = {
    isActiveLocalUser: async () => true,
    isActiveAdministrator: async () => false,
    getSession: async () => undefined,
    hasProjectPermission: async (id: string, project: string, permission: string) =>
      id === 'reader' && project === 'a' && permission === 'read',
  };
  expect(
    await authorizePairedRoute(authority, 'reader', 'GET', '/projects/:id/egress/activity', {
      id: 'a',
    }),
  ).toBe('allow');
  expect(await authorizePairedRoute(authority, 'reader', 'GET', '/audit/events', {})).toBe(
    'forbidden',
  );

  requester = admin;
  const filtered = await app.inject('/audit/events?domain=network&projectId=b');
  expect(filtered.statusCode).toBe(200);
  expect(filtered.json().events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'network.requested',
        project: { id: 'b', label: 'owner/b' },
      }),
      expect.objectContaining({
        kind: 'network.lookup_blocked',
        project: { id: 'b', label: 'owner/b' },
      }),
    ]),
  );
  expect(filtered.json().events).toHaveLength(2);
  expect((await app.inject('/audit/events?domain=network&projectId=b')).json()).toEqual(
    filtered.json(),
  );
});

it('records expiry only after its deadline and never duplicates expired or denied entries', async () => {
  const temporary = { ...target, host: 'temporary.example.com' };
  const request = await store.request('a', admin, temporary);
  if (!('id' in request)) throw new Error('expected a request');
  await store.decide('a', admin, request.id, request.revision, true);
  const expiry = now + 3_600_000;
  now = expiry;
  const denied = { ...target, host: 'denied.example.com' };
  const pending = await store.request('a', admin, denied);
  if (!('id' in pending)) throw new Error('expected a request');
  await store.decide('a', admin, pending.id, pending.revision, false);
  await store.request('a', admin, denied);
  const { events } = (await app.inject('/projects/a/egress/activity')).json<Activity>();
  expect(events.filter((event: { kind: string }) => event.kind === 'network.expired')).toEqual([
    expect.objectContaining({
      initiator: { kind: 'system', trigger: 'network_expiry' },
      payload: { ...temporary, expiresAt: expiry, occurredAt: new Date(expiry).toISOString() },
    }),
  ]);
  expect(events.filter((event: { kind: string }) => event.kind === 'network.denied')).toHaveLength(
    1,
  );
});

it('rolls back a policy mutation when its audit write fails', async () => {
  const failing = new ProjectEgressStore(ctx.db);
  failing.setAuditWriter(async () => {
    throw new Error('audit write failed');
  });
  const before = await store.read('a', admin);
  await expect(
    failing.request('a', admin, { ...target, host: 'failed.example.com' }),
  ).rejects.toThrow('audit write failed');
  expect(await store.read('a', admin)).toEqual(before);
});

it('records scoped expiry on confirmed retirement and skips it during later cleanup', async () => {
  const sessionId = 'audit-session';
  await ctx.store.createSession({
    sessionId,
    worktree: '/audit-test',
    model: 'm',
    projectId: 'a',
  });
  const scoped = { ...target, host: 'scoped.example.com' };
  const request = await host.requestFromSandbox('a', scoped, 'generation-one');
  if (!('id' in request)) throw new Error('expected a request');
  await store.decide('a', admin, request.id, request.revision, true, { sessionId });
  const path = '/audit/events?domain=network&projectId=a&q=scoped.example.com';
  const allowed = (await app.inject(path)).json().events;
  expect(allowed).toContainEqual(
    expect.objectContaining({
      kind: 'network.allowed',
      payload: {
        ...scoped,
        expiresAt: null,
        duration: 'for_now',
        occurredAt: new Date(now).toISOString(),
      },
    }),
  );
  expect(allowed).not.toContainEqual(expect.objectContaining({ kind: 'network.expired' }));
  now += 1;
  await store.expireSandbox('a', 'generation-one');
  await store.expireSandbox('a', 'generation-one');
  const expired = (await app.inject(path))
    .json<Activity>()
    .events.filter((event: { kind: string }) => event.kind === 'network.expired');
  expect(expired).toEqual([
    expect.objectContaining({
      kind: 'network.expired',
      payload: { ...scoped, expiresAt: now, occurredAt: new Date(now).toISOString() },
    }),
  ]);
});
