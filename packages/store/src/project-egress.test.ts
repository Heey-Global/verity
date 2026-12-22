import { sql } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb } from './testing.js';
import {
  ProjectEgressStore,
  canonicalEgressTarget,
  egressGrantCovers,
  EGRESS_ONCE_MS,
  egressTargetKey,
  type EgressRequest,
} from './project-egress.js';
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let store: ProjectEgressStore;
let now = 1_000;
const admin = '00000000-0000-4000-8000-000000000001';
const target = { host: 'Downloads.Example.com.', protocol: 'tcp' as const, port: 443 };
beforeAll(async () => {
  ctx = await createTestDb();
  store = new ProjectEgressStore(ctx.db, () => now);
  await sql`insert into users(id, role, status) values ('member', 'member', 'active')`.execute(
    ctx.db,
  );
  await sql`insert into projects(id, owner, repo, container_name, kind, state, overview_visible)
    values ('a', 'owner', 'a', 'a', 'local', 'absent', true), ('b', 'owner', 'b', 'b', 'local', 'absent', true)`.execute(
    ctx.db,
  );
  await sql`insert into project_memberships(project_id, user_id, can_read, can_execute, can_manage)
    values ('a', 'member', true, true, false)`.execute(ctx.db);
});
afterAll(async () => {
  await ctx.close();
});
it('defaults network protection off and persists the global switch', async () => {
  await sql`insert into verity_settings (id) values ('global') on conflict (id) do nothing`.execute(
    ctx.db,
  );
  expect((await ctx.store.getVeritySettingsRaw())?.projectEgressEnabled).toBe(false);
  await ctx.store.updateVeritySettings({ projectEgressEnabled: true });
  expect((await ctx.store.getVeritySettingsRaw())?.projectEgressEnabled).toBe(true);
  await ctx.store.updateVeritySettings({ projectEgressEnabled: false });
  expect((await ctx.store.getVeritySettingsRaw())?.projectEgressEnabled).toBe(false);
});
it('canonicalizes exact targets and rejects URL or ambiguous syntax', () => {
  expect(canonicalEgressTarget(target).host).toBe('downloads.example.com');
  expect(canonicalEgressTarget({ ...target, host: '2001:4860:4860:0:0:0:0:8888' }).host).toBe(
    '2001:4860:4860::8888',
  );
  for (const host of [
    '127.1',
    '0x7f000001',
    '2130706433',
    'example.com/path',
    'a@b.com',
    '*.example.com',
    'example.com:443',
    'a.com?token=x',
    ' example.com',
    '[::1]',
    'fe80::1%eth0',
  ])
    expect(() => canonicalEgressTarget({ ...target, host })).toThrow();
});
it('reads the project grants for the host without borrowing any user authority', async () => {
  const policy = await store.readForAdmission('a');
  expect(await store.readForAdmission('a', policy.revision)).toEqual(policy);
  await expect(store.readForAdmission('a', policy.revision + 1)).rejects.toMatchObject({
    code: 'stale',
  });
  expect(() => store.readForAdmission('a', -1)).toThrow('invalid');
  // Grants are project settings: a member losing rights does not change what the host applies.
  await sql`update users set status = 'disabled' where id = 'member'`.execute(ctx.db);
  try {
    expect(await store.readForAdmission('a', policy.revision)).toEqual(policy);
  } finally {
    await sql`update users set status = 'active' where id = 'member'`.execute(ctx.db);
  }
  expect(await store.read('a', admin)).toEqual(policy);
});
it('serializes duplicate requests, rechecks authority and keeps project scope', async () => {
  const replies = await Promise.all([
    store.request('a', admin, target),
    store.request('a', 'member', target),
  ]);
  const request = replies[0] as EgressRequest;
  expect((replies[1] as EgressRequest).id).toBe(request.id);
  expect(Object.values((await store.read('a', admin)).requests)).toHaveLength(1);
  await expect(store.decide('a', 'member', request.id, 0, true)).rejects.toMatchObject({
    code: 'forbidden',
  });
  await expect(store.decide('b', admin, request.id, 0, true)).rejects.toMatchObject({
    code: 'missing',
  });
  await store.decide('a', admin, request.id, 0, true);
  const policy = await store.read('a', admin);
  expect(egressGrantCovers(policy, target, now)).toBe(true);
  expect(egressGrantCovers(policy, { ...target, port: 80 }, now)).toBe(false);
  expect(egressGrantCovers(policy, { ...target, protocol: 'udp' }, now)).toBe(false);
  expect(egressGrantCovers(await store.read('b', admin), target, now)).toBe(false);
  await expect(store.decide('a', admin, request.id, 0, true)).rejects.toMatchObject({
    code: 'stale',
  });
  now += 3_600_000;
  expect(egressGrantCovers(policy, target, now)).toBe(false);
  expect(((await store.request('a', 'member', target)) as EgressRequest).id).toBe(request.id);
});
it('rejects stale cards after revocation and requires explicit reopening after denial', async () => {
  const policy = await store.read('a', admin);
  const pending = await store.reopen('a', admin, target, policy.revision);
  const live = await store.setPermanent('a', admin, target, pending.revision);
  await store.revoke('a', admin, live.id, pending.revision + 1);
  await expect(store.decide('a', admin, pending.id, pending.revision, true)).rejects.toMatchObject({
    code: 'stale',
  });
  const retry = await store.reopen('a', admin, target, (await store.read('a', admin)).revision);
  await store.decide('a', admin, retry.id, retry.revision, false);
  expect(((await store.request('a', 'member', target)) as EgressRequest).status).toBe('denied');
  expect(((await store.request('a', 'member', target)) as EgressRequest).id).toBe(retry.id);
  const reopened = await store.reopen('a', admin, target, (await store.read('a', admin)).revision);
  expect(reopened.id).not.toBe(retry.id);
  now += 7 * 24 * 3_600_000;
  expect(await store.decide('a', admin, reopened.id, reopened.revision, false)).toMatchObject({
    status: 'denied',
    expiresAt: null,
  });
});
it('rejects disabled managers and persists across store recreation', async () => {
  const pending = await store.reopen('a', admin, target, (await store.read('a', admin)).revision);
  await sql`update users set status = 'disabled' where id = ${admin}`.execute(ctx.db);
  await expect(store.decide('a', admin, pending.id, pending.revision, true)).rejects.toMatchObject({
    code: 'forbidden',
  });
  await sql`update users set status = 'active' where id = ${admin}`.execute(ctx.db);
  const restored = new ProjectEgressStore(ctx.db, () => now);
  expect(Object.values((await restored.read('a', admin)).requests)[0]!.id).toBe(pending.id);
  await sql`update project_memberships set can_manage = false where project_id = 'a' and user_id = ${admin}`.execute(
    ctx.db,
  );
  await expect(
    restored.decide('a', admin, pending.id, pending.revision, true),
  ).rejects.toMatchObject({ code: 'forbidden' });
});

it('recovers approval capacity after grant expiry', async () => {
  const seeded = {
    revision: 0,
    requests: {},
    grants: Array.from({ length: 1000 }, (_, i) => ({
      id: String(i),
      target,
      approvedBy: admin,
      approvedAt: 0,
      expiresAt: 1,
    })),
  };
  await sql`insert into project_egress_policy(project_id, state) values ('b', ${JSON.stringify(seeded)}::jsonb) on conflict(project_id) do update set state = excluded.state`.execute(
    ctx.db,
  );
  const grant = await store.setPermanent('b', admin, target, 0);
  expect((await store.read('b', admin)).grants).toEqual([grant]);
});

it('lets managers recover request capacity without deleting denials', async () => {
  const requests = Object.fromEntries(
    Array.from({ length: 1000 }, (_, i) => [
      String(i),
      {
        id: String(i),
        target: { ...target, host: `host${i}.example.com` },
        revision: 0,
        requestedBy: [admin],
        createdAt: now,
        expiresAt: now + 300000,
        status: i === 0 ? 'denied' : 'pending',
      },
    ]),
  );
  await sql`update project_egress_policy set state = ${JSON.stringify({ revision: 0, grants: [], requests })}::jsonb where project_id = 'b'`.execute(
    ctx.db,
  );
  await expect(store.request('b', admin, target)).rejects.toMatchObject({ code: 'capacity' });
  await expect(store.removeRequest('b', admin, '0', 0)).rejects.toMatchObject({
    code: 'forbidden',
  });
  await expect(store.removeRequest('b', 'member', '1', 0)).rejects.toMatchObject({
    code: 'forbidden',
  });
  await store.removeRequest('b', admin, '1', 0);
  expect(await store.request('b', admin, target)).toMatchObject({ status: 'pending' });
  expect((await store.read('b', admin)).requests['0']?.status).toBe('denied');
});
it('records a Sandbox request once per target, attributed to the Sandbox', async () => {
  const asked = { host: 'sandbox.example.com', protocol: 'tcp' as const, port: 443 };
  const first = (await store.requestFromSandbox('a', asked)) as EgressRequest;
  const again = (await store.requestFromSandbox('a', asked)) as EgressRequest;
  expect(again.id).toBe(first.id);
  expect(first.requestedBy).toEqual(['sandbox']);
  expect(first.status).toBe('pending');
  // Only a project manager decides it; the Sandbox path grants nothing itself.
  await expect(store.decide('a', 'member', first.id, first.revision, true)).rejects.toMatchObject({
    code: 'forbidden',
  });
  expect((await store.read('a', admin)).grants).toHaveLength(0);
});

it('keeps legacy unanswered requests after their old deadline without extending grants', async () => {
  const legacy = {
    id: 'legacy-pending',
    target,
    revision: 0,
    requestedBy: ['sandbox'],
    createdAt: 1,
    expiresAt: 300_001,
    status: 'pending',
  };
  const policy = { revision: 0, requests: { legacy }, grants: [] };
  await sql`update project_egress_policy set state = ${JSON.stringify(policy)}::jsonb where project_id = 'b'`.execute(
    ctx.db,
  );
  const restored = new ProjectEgressStore(ctx.db, () => now);
  expect((await restored.read('b', admin)).requests['legacy']).toMatchObject({
    id: legacy.id,
    status: 'pending',
    expiresAt: null,
  });
  await restored.decide('b', admin, legacy.id, 0, true);
  const decided = await restored.read('b', admin);
  expect(decided.grants).toHaveLength(1);
  expect(decided.grants[0]).toMatchObject({ approvedAt: now, expiresAt: now + 3_600_000 });
});

it('anchors temporary access to an existing session and removes it when the session is deleted', async () => {
  await sql`insert into projects(id, owner, repo, container_name, kind, state, overview_visible)
    values ('temporary-rules', 'owner', 'temp', 'temp', 'local', 'absent', true)`.execute(ctx.db);
  const sessionId = 'temporary-egress-session';
  await ctx.store.createSession({
    sessionId,
    worktree: '/temporary-egress',
    model: 'm',
    projectId: 'temporary-rules',
  });
  const temporary = { ...target, host: 'temporary.example.org' };
  const request = await store.requestFromSandbox('temporary-rules', temporary, 'generation-a');
  if ('covered' in request) throw new Error('unexpected coverage');
  await expect(
    store.decide('temporary-rules', admin, request.id, request.revision, true, {
      sessionId: 'unknown-session',
    }),
  ).rejects.toMatchObject({ code: 'stale' });
  await store.decide('temporary-rules', admin, request.id, request.revision, true, { sessionId });
  const policy = await store.read('temporary-rules', admin);
  expect(policy.grants).toContainEqual(
    expect.objectContaining({
      expiresAt: 0,
      lifetime: { sessionId, sandboxGeneration: 'generation-a' },
    }),
  );
  expect(egressGrantCovers(policy, temporary, now, 'generation-a')).toBe(true);
  expect(egressGrantCovers(policy, temporary, now, 'generation-b')).toBe(false);
  await ctx.store.deleteSession(sessionId);
  expect(
    egressGrantCovers(
      await store.read('temporary-rules', admin),
      temporary,
      Date.now(),
      'generation-a',
    ),
  ).toBe(false);
  const retry = await store.requestFromSandbox('temporary-rules', temporary, 'generation-a');
  expect(retry).toMatchObject({ status: 'pending', sandboxGeneration: 'generation-a' });
  expect(retry).not.toMatchObject({ id: request.id });
});

it('ends temporary access on retirement without changing an unrelated generation', async () => {
  const sessionId = 'retired-sandbox-session';
  await ctx.store.createSession({
    sessionId,
    worktree: '/retired-sandbox',
    model: 'm',
    projectId: 'temporary-rules',
  });
  const temporary = { ...target, host: 'generation.example.org' };
  const request = await store.requestFromSandbox('temporary-rules', temporary, 'generation-old');
  if ('covered' in request) throw new Error('unexpected coverage');
  await store.decide('temporary-rules', admin, request.id, request.revision, true, { sessionId });
  await store.expireSandbox('temporary-rules', 'other');
  expect(
    egressGrantCovers(await store.read('temporary-rules', admin), temporary, now, 'generation-old'),
  ).toBe(true);
  await store.expireSandbox('temporary-rules', 'generation-old');
  expect(
    egressGrantCovers(await store.read('temporary-rules', admin), temporary, now, 'generation-old'),
  ).toBe(false);
  const retry = await store.requestFromSandbox('temporary-rules', temporary, 'generation-new');
  expect(retry).toMatchObject({ status: 'pending', sandboxGeneration: 'generation-new' });
});

it('never lets a full audit outbox keep a temporary rule alive', async () => {
  // Session deletion and moves expire temporary rules inside their own transaction. A
  // capacity refusal there would block the deletion or leave the session's rule in force.
  const queued = Array.from({ length: 10_001 }, (_, index) => ({
    kind: 'requested',
    userId: null,
    recordedAt: index,
    target: { host: 'queued.example.com', protocol: 'tcp', port: 443 },
  }));
  const temporary = {
    id: '44444444-4444-4444-8444-444444444444',
    target: { host: 'temporary.example.com', protocol: 'tcp', port: 443 },
    approvedBy: admin,
    approvedAt: 1,
    expiresAt: 0,
    lifetime: { sessionId: 'owning-session', sandboxGeneration: 'g1' },
  };
  const state = { revision: 0, requests: {}, grants: [temporary], auditOutbox: queued };
  await sql`insert into project_egress_policy(project_id, state) values ('b', ${JSON.stringify(state)}::jsonb)
    on conflict (project_id) do update set state = excluded.state`.execute(ctx.db);
  await ctx.db.transaction().execute((tx) => store.expireSession(tx, 'b', 'unrelated-session'));
  await ctx.db.transaction().execute((tx) => store.expireSession(tx, 'b', 'owning-session'));
  const after = await store.readForAdmission('b');
  expect(after.grants).toContainEqual(
    expect.objectContaining({ id: temporary.id, expiredAt: expect.any(Number) }),
  );
  await expect(store.request('b', admin, target)).rejects.toMatchObject({ code: 'capacity' });
});

it('keeps a card a person filed when the sandbox later asks for the same destination', async () => {
  // Replacing it would change its id under a reviewer and drop who asked for it.
  const filed = await store.request('a', admin, { ...target, host: 'filed.example.org' });
  if ('covered' in filed) throw new Error('unexpected coverage');
  const asked = await store.requestFromSandbox(
    'a',
    { ...target, host: 'filed.example.org' },
    'generation-a',
  );
  expect(asked).toMatchObject({
    id: filed.id,
    sandboxGeneration: 'generation-a',
    requestedBy: [admin, 'sandbox'],
  });
});

// "Allow once" admits the target only while the waiting step connects; afterwards the
// next lookup must raise a new card instead of meeting the old allowed request.
it('lets a one-time approval lapse after five minutes and then asks again', async () => {
  await sql`insert into projects(id, owner, repo, container_name, kind, state, overview_visible)
    values ('once-rules', 'owner', 'once', 'once', 'local', 'absent', true)`.execute(ctx.db);
  const once = { ...target, host: 'once.example.org' };
  const request = await store.requestFromSandbox('once-rules', once, 'generation-a');
  if ('covered' in request) throw new Error('expected a request');
  await store.decide('once-rules', admin, request.id, request.revision, true, 'once');
  const policy = await store.read('once-rules', admin);
  expect(policy.grants[0]?.expiresAt).toBe(now + EGRESS_ONCE_MS);
  expect(policy.requests[Object.keys(policy.requests)[0]!]).toMatchObject({
    status: 'allowed',
    expiresAt: now + EGRESS_ONCE_MS,
  });
  expect(await store.requestFromSandbox('once-rules', once, 'generation-a')).toEqual({
    covered: true,
  });
  now += EGRESS_ONCE_MS;
  const again = await store.requestFromSandbox('once-rules', once, 'generation-a');
  expect(again).toMatchObject({ status: 'pending' });
  expect('id' in again && again.id).not.toBe(request.id);
});

// Requests decided before "Allow once" can still carry their old pending deadline; only
// the explicit marker makes a lapsed approval ask again.
it('does not take an older allowed request with a deadline for a one-time answer', async () => {
  await sql`insert into projects(id, owner, repo, container_name, kind, state, overview_visible)
    values ('legacy-allowed', 'owner', 'la', 'la', 'local', 'absent', true)`.execute(ctx.db);
  const legacy = {
    id: 'legacy-allowed-request',
    target: { ...target, host: 'legacy-allowed.example.org' },
    revision: 0,
    requestedBy: ['sandbox'],
    createdAt: 1,
    expiresAt: 300_001,
    status: 'allowed',
    decidedBy: admin,
    decidedAt: 2,
  };
  const policy = {
    revision: 0,
    requests: { [egressTargetKey(legacy.target)]: legacy },
    grants: [],
  };
  await sql`insert into project_egress_policy (project_id, state)
    values ('legacy-allowed', ${JSON.stringify(policy)}::jsonb)
    on conflict (project_id) do update set state = excluded.state`.execute(ctx.db);
  const again = await store.requestFromSandbox('legacy-allowed', legacy.target, 'generation-a');
  expect('id' in again && again.id).toBe(legacy.id);
});
