import { registerProjectQARoutes } from './project-qa-routes.js';
import { readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import { createIsolatedTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  approvedManagedRunAuthority,
  managedDevServerDeliverySnapshot,
  managedPreviewInstance,
  managedRunProviderCurrent,
} from './managed-dev-server-secrets.js';
import { createEmbeddedBrokeredHttp } from './embedded-brokered-http.js';
import { createSecretDestinationPolicy } from './secret-destination-policy.js';
import { createBrokeredHttpGrantStore } from './brokered-http-grants.js';
import { brokeredDopplerBindingId } from './brokered-doppler-binding.js';
import { referencedSnapshot } from './brokered-http-tool.js';
import { builtinSecretSources } from './project-secret-sources.js';
import { authorizePairedRoute } from './paired-route-policy.js';
import { registerProjectTeamRoutes } from './project-team-routes.js';
import { recordSafeSecretChange } from './safe-secret-routes.js';
import { createPostgresSecretAuditLog } from './secret-audit-log.js';
import type { TeamAvailability } from './uplink-feature-state.js';

const ADMIN = '00000000-0000-4000-8000-000000000001';
let ctx: TestDb;
beforeAll(async () => {
  ctx = await createIsolatedTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.db
    .insertInto('users')
    .values([
      { id: ADMIN, role: 'administrator', status: 'active' },
      { id: 'reader', role: 'member', status: 'active' },
    ])
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
  await ctx.store.upsertProject({
    id: 'p1',
    owner: 'acme',
    repo: 'app',
    containerName: 'verity-acme--app',
    state: 'active',
  });
  await ctx.db
    .insertInto('project_memberships')
    .values({
      project_id: 'p1',
      user_id: 'reader',
      can_read: true,
      can_execute: false,
      can_manage: false,
    })
    .execute();
});

function server(
  onMemberRemoved = vi.fn(async () => undefined),
  teamSharing?: () => TeamAvailability,
  auditOffer = vi.fn(async () => undefined),
  deleteMemberSecrets?: Parameters<typeof registerProjectTeamRoutes>[1]['deleteMemberSecrets'],
) {
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  // The real route policy against the real memberships.
  app.addHook('preHandler', async (request, reply) => {
    const outcome = await authorizePairedRoute(
      ctx.store,
      request.localUserId!,
      request.method,
      request.routeOptions.url!,
      request.params as Record<string, unknown>,
    );
    if (outcome !== 'allow') return reply.code(outcome === 'not_found' ? 404 : 403).send();
  });
  registerProjectTeamRoutes(app, {
    store: ctx.store,
    projectName: async () => 'app',
    onMemberRemoved,
    auditOffer,
    ...(deleteMemberSecrets === undefined ? {} : { deleteMemberSecrets }),
    ...(teamSharing === undefined ? {} : { teamSharing }),
    linkIdentity: () => ({
      serverId: 'srv_EREREREREREREREREREREQ',
      identityKey: 'MCowBQYDK2VwAyEAERERERERERERERERERERERERERERERERERERERE',
      uplinkOrigin: 'https://uplink.verity.build',
      installationId: '0b7f6e5d-4c3b-4a29-8817-161514131211',
      installationHandle: 'EREREREREREREREREREREQ',
    }),
  });
  return { app, onMemberRemoved };
}

const as = (
  app: FastifyInstance,
  user: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
) => app.inject({ method, url, headers: { 'x-test-user': user }, ...(payload ? { payload } : {}) });

describe('project team routes', () => {
  it('co-commits membership removal, personal secret deletion and its audit event', async () => {
    const owner = { kind: 'person' as const, personId: 'reader' };
    const ownerKey = { keyId: 'person-key', wrapped: 'wrapped-person-key' };
    const secret = {
      id: 'secret-1',
      projectId: 'p1',
      name: 'TOKEN',
      usage: 'owner' as const,
      owner,
      createdBy: 'reader',
      ownerKey,
      sealed: { keyId: ownerKey.keyId, nonce: 'D'.repeat(16), ciphertext: 'E'.repeat(24) },
    };
    await ctx.store.safeSecrets.create(secret);
    await expect(
      ctx.db.deleteFrom('safe_owner_keys').where('key_id', '=', ownerKey.keyId).execute(),
    ).rejects.toThrow();

    const audit = createPostgresSecretAuditLog(ctx.db);
    let auditUnavailable = true;
    const { app, onMemberRemoved } = server(
      undefined,
      undefined,
      undefined,
      (tx, projectId, userId, actorId) =>
        ctx.store.safeSecrets.deleteOwnedByPerson(
          tx,
          projectId,
          userId,
          recordSafeSecretChange(
            {
              append: (record, transaction) =>
                auditUnavailable
                  ? Promise.reject(new Error('audit unavailable'))
                  : audit.append(record, transaction),
            },
            actorId,
            { action: 'deleted' },
          ),
        ),
    );
    const remove = () => as(app, ADMIN, 'DELETE', '/projects/p1/members/reader');
    expect((await remove()).statusCode).toBe(500);
    expect(await ctx.store.hasProjectPermission('reader', 'p1', 'read')).toBe(true);
    expect(await ctx.store.safeSecrets.get('p1', secret.id)).toMatchObject({ owner });
    expect(onMemberRemoved).not.toHaveBeenCalled();

    auditUnavailable = false;
    expect((await remove()).statusCode).toBe(204);
    expect(await ctx.store.hasProjectPermission('reader', 'p1', 'read')).toBe(false);
    expect(await ctx.store.safeSecrets.get('p1', secret.id)).toBeUndefined();
    expect(await ctx.store.safeSecrets.hiddenPrivateNames('p1', null)).toEqual([secret.name]);
    expect(await audit.query({ projectId: 'p1' })).toMatchObject([
      { change: { secretId: secret.id, name: secret.name, version: 1, action: 'deleted' } },
    ]);
    expect(await audit.verifyChain('p1')).toMatchObject({ ok: true });
    await expect(ctx.store.safeSecrets.create(secret)).rejects.toThrow('Only a project member');
    await expect(
      ctx.db.deleteFrom('users').where('id', '=', owner.personId).execute(),
    ).rejects.toThrow();
  });

  it('rejects a stale QA decision after Code is revoked without closing the project', async () => {
    const { app } = server();
    const changed = vi.fn();
    registerProjectQARoutes(app, ctx.store, changed);
    const setCode = async (canCode: boolean) => {
      const result = await as(app, ADMIN, 'PATCH', '/projects/p1/members/reader', {
        canExecute: true,
        canCode,
        canManage: false,
      });
      expect(result.statusCode).toBe(200);
      expect(await ctx.store.hasProjectPermission('reader', 'p1', 'code')).toBe(canCode);
      expect(await ctx.store.hasProjectPermission('reader', 'p1', 'execute')).toBe(true);
    };
    try {
      await ctx.store.repairs.configureQA(true, ADMIN);
      await ctx.store.repairs.configure('p1', ADMIN, 'automatic');
      await ctx.store.repairs.observe('p1', 'pr:88', 'sha', '{}');
      const [issue] = await ctx.store.repairs.projectQA.issues('p1');
      await ctx.store.repairs.projectQA.stop(
        'p1',
        issue!.id,
        'beyond-mandate',
        'Needs a migration',
      );
      await setCode(true);
      const read = async () => {
        const response = await as(app, 'reader', 'GET', '/projects/p1/qa');
        expect(response.statusCode).toBe(200);
        return response.json<{ issues: Array<{ id: string; roundsAllowed: number }> }>().issues[0]!;
      };
      const card = await read();
      expect(card).toMatchObject({ id: issue!.id, state: 'needs_you' });
      const decide = (user: string) =>
        as(app, user, 'POST', `/projects/p1/qa/issues/${card.id}/decision`, {
          decision: 'another_round',
        });
      await setCode(false);
      expect((await decide('reader')).statusCode).toBe(403);
      expect(changed).not.toHaveBeenCalled();
      expect(await read()).toMatchObject({ state: 'needs_you', roundsAllowed: card.roundsAllowed });
      expect((await decide(ADMIN)).statusCode).toBe(200);
      expect(await read()).toMatchObject({ state: 'open', roundsAllowed: card.roundsAllowed + 1 });
    } finally {
      await app.close();
    }
  });

  it('revokes each standing approval when its required right is lost', async () => {
    const { app } = server();
    const setRights = async (canCode: boolean, canExecute = true) => {
      const response = await as(app, ADMIN, 'PATCH', '/projects/p1/members/reader', {
        canExecute,
        canCode,
        canManage: false,
      });
      expect(response.statusCode).toBe(200);
    };
    await setRights(true);
    const ownerKey = { keyId: 'project-key', wrapped: 'wrapped-key' };
    const rows = [];
    for (const [name, usage] of [
      ['CODE_TOKEN', 'code'],
      ['TEAM_TOKEN', 'everyone'],
    ] as const) {
      rows.push(
        await ctx.store.safeSecrets.create({
          id: name,
          projectId: 'p1',
          name,
          usage,
          owner: { kind: 'project', projectId: 'p1' },
          createdBy: ADMIN,
          ownerKey,
          sealed: { keyId: ownerKey.keyId, nonce: 'D'.repeat(16), ciphertext: 'E'.repeat(24) },
        }),
      );
    }
    const personalKey = { keyId: 'personal-key', wrapped: 'wrapped-personal-key' };
    rows.push(
      await ctx.store.safeSecrets.create({
        id: 'PERSONAL_TOKEN',
        projectId: 'p1',
        name: 'PERSONAL_TOKEN',
        usage: 'owner',
        owner: { kind: 'person', personId: 'reader' },
        createdBy: 'reader',
        ownerKey: personalKey,
        sealed: { keyId: personalKey.keyId, nonce: 'D'.repeat(16), ciphertext: 'E'.repeat(24) },
      }),
    );
    const grants = createBrokeredHttpGrantStore(ctx.db, { requireCurrentDopplerBinding: true });
    const connectionId = await ctx.store.dopplerConnections.add({
      label: 'Platform',
      token: 'synthetic-test-token',
      workplace: { slug: null, name: null },
    });
    const doppler = await ctx.store.projectDopplerBindings.add('p1', {
      connectionId,
      dopplerProject: 'app',
      dopplerConfig: 'prd',
    });
    const sources = [...builtinSecretSources(rows), doppler];
    const inputs = [
      ['CODE_TOKEN'],
      ['TEAM_TOKEN'],
      ['CODE_TOKEN', 'TEAM_TOKEN'],
      ['PERSONAL_TOKEN'],
      ['TEAM_TOKEN', 'app/prd/PROVIDER_TOKEN'],
    ].map((names) => {
      const approvedBinding = referencedSnapshot(sources, names);
      return {
        projectId: 'p1',
        sessionId: 's1',
        userId: 'reader',
        bindingId: brokeredDopplerBindingId(approvedBinding),
        approvedBinding,
        secretAlias: names.join(','),
        toolName: 'verity_http_request' as const,
        target: 'example.com',
        scope: 'project' as const,
        channel: 'acp' as const,
      };
    });
    const managed = ctx.store.managedDevServers;
    const servers: { id: string; seen: Parameters<typeof managed.approve>[1] }[] = [];
    const { authorizeBuiltinSecrets } = createEmbeddedBrokeredHttp(
      ctx.db,
      ctx.store,
      async () => {
        throw new Error('Doppler should not be read');
      },
      async () => 'reader',
      {},
    );
    for (const config of [
      ...rows.map(({ name }) => ({ name, secretBindings: [{ env: 'TOKEN', secretAlias: name }] })),
      {
        name: 'mixed',
        secretBindings: [
          { env: 'TOKEN', secretAlias: 'TEAM_TOKEN' },
          { env: 'OTHER', secretAlias: 'app/prd/PROVIDER_TOKEN' },
        ],
      },
    ]) {
      const server = await managed.create({
        projectId: 'p1',
        command: 'node server.mjs',
        ...config,
      });
      const seen = {
        // The authority the start and the share checks compare against: these secrets have
        // no destinations, so it names them as plaintext.
        providerAuthority: (
          await managedDevServerDeliverySnapshot(
            createSecretDestinationPolicy(ctx.store),
            sources,
            config.secretBindings,
          )
        ).authority,
        command: server.command,
        workdir: server.workdir,
        secretBindings: config.secretBindings,
        approvedBy: 'reader',
        requiredSecretPermission: await authorizeBuiltinSecrets('p1', config.secretBindings, () =>
          Promise.resolve('reader'),
        ),
      };
      expect(await managed.approve(server.id, seen)).toMatchObject({ approved: true });
      servers.push({ id: server.id, seen });
    }
    const managedApprovals = () =>
      Promise.all(servers.map(async ({ id }) => (await managed.get(id))?.approved));
    for (const input of inputs) {
      await grants.grant(input);
      expect(await grants.check(input)).toBe(true);
    }
    await ctx.store.createSession({
      sessionId: 'running',
      projectId: 'p1',
      model: 'm',
      worktree: '/clone/running',
    });
    const runningServer = servers[0]!;
    const instance = await managed.ensureInstance({
      serverId: runningServer.id,
      sessionId: 'running',
      sandboxPorts: [41000],
    });
    const running = {
      ...instance,
      lastRunUserId: 'reader',
      lastRunProviderAuthority: runningServer.seen.providerAuthority!,
      lastRunSecretBindings: runningServer.seen.secretBindings!,
    };
    await expect(
      approvedManagedRunAuthority(ctx.store, running, false, null, 'code'),
    ).resolves.toBeUndefined();
    await expect(
      approvedManagedRunAuthority(ctx.store, running, false, 'reader', 'code'),
    ).resolves.toBe(running.lastRunProviderAuthority);
    expect(await managedRunProviderCurrent(ctx.store, running)).toBe(true);
    const personalServer = servers[2]!;
    const personalRun = await managed.ensureInstance({
      serverId: personalServer.id,
      sessionId: 'running',
      sandboxPorts: [41001],
    });
    await managed.updateInstance(personalRun.id, {
      state: 'running',
      lastRunUserId: 'reader',
      lastRunProviderAuthority: personalServer.seen.providerAuthority!,
      lastRunSecretBindings: personalServer.seen.secretBindings!,
    });
    const target = { sessionId: 'running', managedInstanceId: personalRun.id };
    await expect(
      managedPreviewInstance(ctx.store, { ...target, requestedBy: ADMIN }),
    ).rejects.toThrow('You cannot publish a preview that uses these secrets');
    await expect(
      managedPreviewInstance(ctx.store, { ...target, requestedBy: 'reader' }),
    ).resolves.toMatchObject({ id: personalRun.id });

    await setRights(false);
    await expect(grants.grant(inputs[0]!)).rejects.toThrow('Secret access changed');
    await expect(grants.grant(inputs[4]!)).rejects.toThrow('Secret access changed');
    await expect(managed.approve(servers[0]!.id, servers[0]!.seen)).resolves.toBeUndefined();
    await expect(
      authorizeBuiltinSecrets('p1', servers[3]!.seen.secretBindings!, () =>
        Promise.resolve('reader'),
      ),
    ).rejects.toThrow('needs Code');
    await managed.approve(runningServer.id, {
      ...runningServer.seen,
      approvedBy: ADMIN,
      requiredSecretPermission: undefined,
    });
    expect(await managedRunProviderCurrent(ctx.store, running)).toBe(false);
    await setRights(true);
    expect(await managedRunProviderCurrent(ctx.store, running)).toBe(false);
    await setRights(false);
    await managed.approve(runningServer.id, {
      ...runningServer.seen,
      approvedBy: 'reader',
      requiredSecretPermission: undefined,
    });
    await setRights(true);
    expect(await Promise.all(inputs.map((input) => grants.check(input)))).toEqual([
      false,
      true,
      false,
      true,
      false,
    ]);
    expect(await managedApprovals()).toEqual([false, true, true, false]);
    await setRights(false, false);
    await expect(grants.grant(inputs[1]!)).rejects.toThrow('Secret access changed');
    await expect(grants.grant(inputs[3]!)).rejects.toThrow('Secret access changed');
    await setRights(true);
    expect(await Promise.all(inputs.map((input) => grants.check(input)))).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(await managedApprovals()).toEqual([false, false, false, false]);
    await grants.grant(inputs[0]!);
    // Previous versions could lose Code without touching the grant.
    await ctx.db
      .updateTable('project_memberships')
      .set({ can_code: false })
      .where('project_id', '=', 'p1')
      .where('user_id', '=', 'reader')
      .execute();
    expect(await grants.check(inputs[0]!)).toBe(true);
    await setRights(true);
    expect(await grants.check(inputs[0]!)).toBe(false);
  });

  // Only someone who manages the project may see or change its team; a person
  // who may only read it must not invite anyone or change rights.
  it('lets only a manager invite, list and change the team', async () => {
    const { app } = server();
    const created = await as(app, ADMIN, 'POST', '/projects/p1/invitations', {
      inviteeName: 'Lena',
      canExecute: true,
      inviterName: 'Holger',
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      invitation: { inviteeName: 'Lena', canExecute: true, state: 'creating' },
      linkFields: null,
    });
    expect(created.body).not.toMatch(/secret/i);

    const team = await as(app, ADMIN, 'GET', '/projects/p1/team');
    expect(team.json<{ members: { userId: string }[] }>().members.map((m) => m.userId)).toEqual([
      ADMIN,
      'reader',
    ]);
    expect(team.json<{ invitations: unknown[] }>().invitations).toHaveLength(1);

    for (const [method, url, payload] of [
      ['GET', '/projects/p1/team', undefined],
      ['POST', '/projects/p1/invitations', { inviteeName: 'Max', canExecute: false }],
      ['PATCH', '/projects/p1/members/reader', { canExecute: true, canManage: true }],
      ['DELETE', '/projects/p1/members/reader', undefined],
    ] as const)
      expect((await as(app, 'reader', method, url, payload)).statusCode).toBe(403);
  });

  it('changes and removes a member, revokes an invitation, and never touches the creator', async () => {
    const { app, onMemberRemoved } = server();
    const raised = await as(app, ADMIN, 'PATCH', '/projects/p1/members/reader', {
      canExecute: true,
      canManage: false,
    });
    expect(raised.json()).toMatchObject({ member: { canExecute: true, canManage: false } });
    expect(onMemberRemoved).not.toHaveBeenCalled();
    // Down to reading ends what they had running, as removal does.
    await as(app, ADMIN, 'PATCH', '/projects/p1/members/reader', {
      canExecute: false,
      canManage: false,
    });
    expect(onMemberRemoved).toHaveBeenCalledTimes(1);
    expect(
      (
        await as(app, ADMIN, 'PATCH', `/projects/p1/members/${ADMIN}`, {
          canExecute: false,
          canManage: false,
        })
      ).statusCode,
    ).toBe(409);
    expect((await as(app, ADMIN, 'DELETE', '/projects/p1/members/reader')).statusCode).toBe(204);
    expect(onMemberRemoved).toHaveBeenCalledWith('p1', 'reader');
    // A retry still ends access, in case the first attempt failed after removing them.
    expect((await as(app, ADMIN, 'DELETE', '/projects/p1/members/reader')).statusCode).toBe(404);
    expect(onMemberRemoved).toHaveBeenCalledTimes(3);

    const created = await as(app, ADMIN, 'POST', '/projects/p1/invitations', {
      inviteeName: 'Lena',
      canExecute: false,
    });
    const id = created.json<{ invitation: { id: string } }>().invitation.id;
    expect((await as(app, ADMIN, 'DELETE', `/projects/p1/invitations/${id}`)).statusCode).toBe(204);
    expect((await as(app, ADMIN, 'DELETE', `/projects/p1/invitations/${id}`)).statusCode).toBe(404);
  });
  // The app shows Code from these answers; an inconsistent body is a client
  // fault, answered as one rather than as a conflict with the team's state.
  it('reports and changes Code, and refuses it without Edit', async () => {
    const { app } = server();
    const coded = await as(app, ADMIN, 'PATCH', '/projects/p1/members/reader', {
      canExecute: true,
      canCode: true,
      canManage: false,
    });
    expect(coded.json()).toMatchObject({ member: { canExecute: true, canCode: true } });
    const team = await as(app, ADMIN, 'GET', '/projects/p1/team');
    expect(team.json()).toMatchObject({
      members: [
        { userId: ADMIN, canCode: true },
        { userId: 'reader', canCode: true },
      ],
    });
    const refused = await as(app, ADMIN, 'PATCH', '/projects/p1/members/reader', {
      canExecute: false,
      canCode: true,
      canManage: false,
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ code: 'invalid_rights' });
    const invited = await as(app, ADMIN, 'POST', '/projects/p1/invitations', {
      inviteeName: 'Kim',
      canExecute: true,
      canCode: true,
    });
    expect(invited.json()).toMatchObject({ invitation: { canExecute: true, canCode: true } });
    expect(
      (
        await as(app, ADMIN, 'POST', '/projects/p1/invitations', {
          inviteeName: 'Kim',
          canExecute: false,
          canCode: true,
        })
      ).statusCode,
    ).toBe(400);
  });

  // The inviter's app completes the link with the pin and its server address;
  // everything else has to match the contract's link envelope exactly.
  it('hands the inviter every link field Core holds, but no pin or address', async () => {
    const { app } = server();
    const created = await as(app, ADMIN, 'POST', '/projects/p1/invitations', {
      inviteeName: 'Lena',
      canExecute: true,
    });
    const { id } = created.json<{ invitation: { id: string } }>().invitation;
    await ctx.store.projectTeam.markInvitationCreated(
      id,
      'MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM',
      new Date(Date.now() + 3_600_000),
    );
    const read = await as(app, ADMIN, 'GET', `/projects/p1/invitations/${id}`);
    const fields = read.json<{ linkFields: Record<string, unknown> }>().linkFields;
    const envelope = (
      JSON.parse(
        readFileSync(
          new URL('../../../scripts/team-control-contract/wire-fixtures.json', import.meta.url),
          'utf8',
        ),
      ) as { schema: string; valid: boolean; value: Record<string, unknown> }[]
    ).find((fixture) => fixture.schema === 'invitationLink' && fixture.valid)!.value;
    expect(Object.keys(fields).sort()).toEqual(
      Object.keys(envelope)
        .filter((key) => key !== 'tlsPin' && key !== 'coreOrigin')
        .sort(),
    );
    expect(fields).toMatchObject({ purpose: 'team-member', display: { projectName: 'app' } });

    // Another manager sees the invitation, but not its secret: the link speaks
    // in the inviter's name, and only the inviter sends it.
    await ctx.db
      .updateTable('project_memberships')
      .set({ can_execute: true, can_manage: true })
      .where('user_id', '=', 'reader')
      .execute();
    const other = await as(app, 'reader', 'GET', `/projects/p1/invitations/${id}`);
    expect(other.statusCode).toBe(200);
    expect(other.json<{ linkFields: unknown }>().linkFields).toBeNull();
  });

  // Without team-sharing from Uplink the link never comes; the app showed
  // "Preparing the link…" until the invitation expired.
  it('refuses an invitation Uplink cannot register, and tells the app why', async () => {
    let availability: TeamAvailability = 'not_entitled';
    const { app } = server(undefined, () => availability);
    for (const reason of ['not_entitled', 'not_negotiated', 'unavailable'] as const) {
      availability = reason;
      const refused = await as(app, ADMIN, 'POST', '/projects/p1/invitations', {
        inviteeName: 'Neil',
        canExecute: true,
        inviterName: 'Holger',
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ code: 'team_sharing_unavailable', reason });
    }
    expect(await ctx.store.projectTeam.listInvitations('p1')).toEqual([]);
    // Nothing of the refused request is kept, not even the inviter's name.
    expect((await ctx.store.userProfiles.read(ADMIN))?.displayName ?? null).toBeNull();
    availability = 'not_entitled';
    expect((await as(app, ADMIN, 'GET', '/projects/p1/team')).json()).toMatchObject({
      teamSharing: 'not_entitled',
    });

    // Offline is temporary: the invitation is created and waits for its link.
    availability = 'uplink_offline';
    const created = await as(app, ADMIN, 'POST', '/projects/p1/invitations', {
      inviteeName: 'Neil',
      canExecute: true,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ teamSharing: 'uplink_offline', linkFields: null });
    const { id } = created.json<{ invitation: { id: string } }>().invitation;
    // Entitlement can end after the invitation was made; its page must say so.
    availability = 'not_entitled';
    const read = await as(app, ADMIN, 'GET', `/projects/p1/invitations/${id}`);
    expect(read.json()).toMatchObject({ teamSharing: 'not_entitled', linkFields: null });
    expect((await as(app, ADMIN, 'DELETE', `/projects/p1/invitations/${id}`)).statusCode).toBe(204);
  });
});

// ADR 0023 §3a: the administrator's offer is the audited act; the invitation
// then names whoever redeemed it.
it('audits a managed AI account given with an invitation, and refuses one already held', async () => {
  const auditOffer = vi.fn(async () => undefined);
  const { app } = server(undefined, undefined, auditOffer);
  const accounts = ctx.store.userProviderConnections;
  const free = await accounts.addManaged(ADMIN, 'claude', { credential: 'm' });
  const held = await accounts.addManaged(ADMIN, 'codex', { credential: 'n' });
  await accounts.assign(held, 'reader', { promotePrevious: () => true, newDefault: 'ifNone' });

  const refused = await as(app, ADMIN, 'POST', '/projects/p1/invitations', {
    inviteeName: 'Lena',
    canExecute: true,
    managedConnectionId: held,
  });
  expect(refused.statusCode).toBe(400);
  expect(auditOffer).not.toHaveBeenCalled();

  const created = await as(app, ADMIN, 'POST', '/projects/p1/invitations', {
    inviteeName: 'Lena',
    canExecute: true,
    managedConnectionId: free,
  });
  expect(created.statusCode).toBe(201);
  expect(auditOffer).toHaveBeenCalledWith({
    connectionId: free,
    provider: 'claude',
    invitationId: created.json<{ invitation: { id: string } }>().invitation.id,
    projectId: 'p1',
    initiator: { kind: 'user', userId: ADMIN },
  });
});
