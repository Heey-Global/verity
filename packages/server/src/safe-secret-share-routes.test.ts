import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { EventStore, createSecretCipher } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { verifySecretAuditChain, type SafeImportEnvelope } from '@verity/secret-contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { brokeredDopplerBindingId } from './brokered-doppler-binding.js';
import { createBrokeredHttpGrantStore } from './brokered-http-grants.js';
import { referencedSnapshot } from './brokered-http-tool.js';
import { managedDevServerProviderSnapshot } from './managed-dev-server-secrets.js';
import { authorizePairedRoute } from './paired-route-policy.js';
import { createBuiltinSecretReader, listProjectSecretSources } from './project-secret-sources.js';
import { installSafeSecrets, type SafeSecretRouteDeps } from './safe-secret-routes.js';
import { installSafeSecretShares, memberSecretCleanup } from './safe-secret-share-routes.js';
import type { SafeStorageClient } from './secret-access.js';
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

/** Who holds which rights; the route policy and the store's own check both read it. */
const RIGHTS: Record<string, Record<string, 'execute' | 'code' | 'manage'>> = {
  manager: { p1: 'manage', p2: 'manage' },
  home: { p1: 'manage' },
  target: { p2: 'manage' },
  user2: { p2: 'execute' },
  other: { p3: 'manage' },
};
const LEVELS = ['read', 'execute', 'code', 'manage'];

beforeEach(async () => {
  await truncateAll(ctx.db);
  for (const id of ['p1', 'p2', 'p3'])
    await store.upsertProject({
      id,
      owner: 'acme',
      repo: id,
      containerName: `dev-acme-${id}`,
      state: 'active',
    });
  for (const [userId, projects] of Object.entries(RIGHTS)) {
    await ctx.db
      .insertInto('users')
      .values({ id: userId, role: 'member', status: 'active' })
      .execute();
    for (const [projectId, level] of Object.entries(projects))
      await ctx.db
        .insertInto('project_memberships')
        .values({
          project_id: projectId,
          user_id: userId,
          can_read: true,
          can_execute: true,
          can_code: level !== 'execute',
          can_manage: level === 'manage',
        })
        .execute();
  }
});

const envelope: SafeImportEnvelope = {
  version: 1,
  suite: 'X25519-HKDF-SHA256-AES256GCM',
  enc: 'A'.repeat(43) + '=',
  ciphertext: 'B'.repeat(24),
};

const safe: SafeStorageClient = {
  importKey: async () => ({ keyId: 'imp_1', publicKey: 'C'.repeat(43) + '=' }),
  hybridImportKey: async () => ({
    key: { keyId: 'imp_2', publicKey: 'F'.repeat(1624) },
    proof: 'G'.repeat(43) + '=',
  }),
  importValue: async ({ binding, ownerKey }) => {
    const key = ownerKey ?? { keyId: `key-${binding.secretId}`, wrapped: 'wrapped' };
    return {
      ownerKey: key,
      sealed: { keyId: key.keyId, nonce: 'D'.repeat(16), ciphertext: 'E'.repeat(24) },
    };
  },
  reseal: async ({ nextOwnerKey }) => {
    const key = nextOwnerKey ?? { keyId: 'key-next', wrapped: 'wrapped-next' };
    return {
      ownerKey: key,
      sealed: { keyId: key.keyId, nonce: 'F'.repeat(16), ciphertext: 'G'.repeat(24) },
    };
  },
};

async function server(deps: Partial<SafeSecretRouteDeps> = {}): Promise<FastifyInstance> {
  const app = Fastify();
  // As in the Server: every route sits behind the rate limiter.
  await app.register(rateLimit, { max: 100, timeWindow: 60_000 });
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  app.addHook('preHandler', async (request, reply) => {
    const outcome = await authorizePairedRoute(
      {
        isActiveLocalUser: async () => true,
        isActiveAdministrator: async () => false,
        hasProjectPermission: async (userId, projectId, permission) => {
          const level = RIGHTS[userId]?.[projectId];
          return level !== undefined && LEVELS.indexOf(level) >= LEVELS.indexOf(permission);
        },
        getSession: async () => undefined,
      },
      request.localUserId!,
      request.method,
      request.routeOptions.url!,
      request.params as Record<string, unknown>,
    );
    if (outcome !== 'allow') return reply.code(403).send();
  });
  const routeCtx = {
    store,
    safe,
    defaultDopplerNames: async () => [],
    audit: createPostgresSecretAuditLog(ctx.db),
    ...deps,
  };
  installSafeSecrets(app, routeCtx);
  installSafeSecretShares(app, routeCtx);
  return app;
}

const call = (
  app: FastifyInstance,
  user: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
) =>
  app.inject({
    method,
    url,
    headers: { 'x-test-user': user },
    ...(payload === undefined ? {} : { payload }),
  });

const add = (
  app: FastifyInstance,
  name: string,
  options: { project?: string; usage?: string; user?: string } = {},
) =>
  call(
    app,
    options.user ?? 'manager',
    'POST',
    `/projects/${options.project ?? 'p1'}/safe-secrets`,
    {
      id: `s-${name.toLowerCase()}-${options.project ?? 'p1'}`,
      name,
      importKeyId: 'imp_1',
      envelope,
      ...(options.usage === undefined ? {} : { usage: options.usage }),
    },
  );

const share = (app: FastifyInstance, user: string, secretId: string, target = 'p2') =>
  call(app, user, 'PUT', `/projects/p1/safe-secrets/${secretId}/shares/${target}`);

async function auditChanges(projectId: string) {
  const events = await createPostgresSecretAuditLog(ctx.db).query({ projectId });
  expect(verifySecretAuditChain(events, secretAuditSha256Hex).ok).toBe(true);
  return events.map((event) => event.change);
}

describe('use in other projects', () => {
  it('needs Manage in both projects and records the share in both chains', async () => {
    const app = await server();
    expect((await add(app, 'API_TOKEN')).statusCode).toBe(201);
    // Manage in the secret's project alone is not enough.
    const refused = await share(app, 'home', 's-api_token-p1');
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ code: 'secret_manage_required' });
    // Neither is Manage in the target alone; the route policy refuses before the store.
    expect((await share(app, 'target', 's-api_token-p1')).statusCode).toBe(403);

    const shared = await share(app, 'manager', 's-api_token-p1');
    expect(shared.statusCode).toBe(200);
    expect(shared.json()).toEqual({ sharedWith: ['p2'] });
    // Sharing again changes nothing and records nothing.
    expect((await share(app, 'manager', 's-api_token-p1')).json()).toEqual({ sharedWith: ['p2'] });

    const home = await call(app, 'manager', 'GET', '/projects/p1/safe-secrets');
    expect(home.json().secrets).toEqual([
      expect.objectContaining({ id: 's-api_token-p1', sharedWith: ['p2'] }),
    ]);
    const target = await call(app, 'user2', 'GET', '/projects/p2/safe-secrets');
    expect(target.statusCode).toBe(403);
    const listed = await call(app, 'target', 'GET', '/projects/p2/safe-secrets');
    expect(listed.json().secrets).toEqual([
      expect.objectContaining({ id: 's-api_token-p1', name: 'API_TOKEN', sharedFrom: 'p1' }),
    ]);
    expect(listed.json().secrets[0]).not.toHaveProperty('sharedWith');

    const recorded = { secretId: 's-api_token-p1', name: 'API_TOKEN', version: 1 };
    expect(await auditChanges('p1')).toEqual([
      { ...recorded, action: 'created' },
      { ...recorded, action: 'shared', sharedProjectId: 'p2' },
    ]);
    expect(await auditChanges('p2')).toEqual([
      { ...recorded, action: 'shared', sharedProjectId: 'p1' },
    ]);
  });

  it('keeps built-in names unique in the target, own, shared and in its default Doppler config', async () => {
    let dopplerNames: string[] = [];
    const app = await server({ defaultDopplerNames: async () => dopplerNames });
    expect((await add(app, 'API_TOKEN')).statusCode).toBe(201);
    expect((await add(app, 'API_TOKEN', { project: 'p2' })).statusCode).toBe(201);
    // A manager of the secret's project learns nothing about a target they do not manage.
    let probed = false;
    const probe = await server({
      defaultDopplerNames: async () => {
        probed = true;
        return ['API_TOKEN'];
      },
    });
    for (const target of ['p2', 'missing']) {
      const response = await share(probe, 'home', 's-api_token-p1', target);
      expect(response.statusCode).toBe(403);
    }
    expect(probed).toBe(false);
    const taken = await share(app, 'manager', 's-api_token-p1');
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toMatchObject({ code: 'secret_name_taken' });

    expect((await add(app, 'MAIL_TOKEN')).statusCode).toBe(201);
    dopplerNames = ['MAIL_TOKEN'];
    const inDoppler = await share(app, 'manager', 's-mail_token-p1');
    expect(inDoppler.statusCode).toBe(409);
    expect(inDoppler.json()).toMatchObject({ code: 'secret_name_in_doppler' });
    dopplerNames = [];
    expect((await share(app, 'manager', 's-mail_token-p1')).statusCode).toBe(200);
    // A name shared into the target cannot be added there again.
    const clash = await add(app, 'MAIL_TOKEN', { project: 'p2' });
    expect(clash.statusCode).toBe(409);
    expect(clash.json()).toMatchObject({ code: 'secret_name_taken' });
  });

  it('refuses to switch a shared secret to "Only me" until its shares end', async () => {
    const app = await server();
    expect((await add(app, 'API_TOKEN')).statusCode).toBe(201);
    expect((await share(app, 'manager', 's-api_token-p1')).statusCode).toBe(200);
    const usage = () =>
      call(app, 'manager', 'PUT', '/projects/p1/safe-secrets/s-api_token-p1/usage', {
        version: 1,
        usage: 'owner',
      });
    const refused = await usage();
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'secret_shared' });
    expect(await store.safeSecrets.get('p1', 's-api_token-p1')).toMatchObject({ usage: 'code' });
  });

  it('lets only the owner share an "Only me" secret', async () => {
    const app = await server();
    expect((await add(app, 'MY_TOKEN', { usage: 'owner', user: 'home' })).statusCode).toBe(201);
    await ctx.db
      .insertInto('project_memberships')
      .values({
        project_id: 'p2',
        user_id: 'home',
        can_read: true,
        can_execute: true,
        can_code: true,
        can_manage: true,
      })
      .execute();
    const other = await share(app, 'manager', 's-my_token-p1');
    expect(other.statusCode).toBe(403);
    expect(other.json()).toMatchObject({ code: 'secret_owner_only' });
    RIGHTS.home!.p2 = 'manage';
    try {
      expect((await share(app, 'home', 's-my_token-p1')).statusCode).toBe(200);
    } finally {
      delete RIGHTS.home!.p2;
    }
  });

  it('resolves in the target under the rights there and ends its approvals with the share', async () => {
    const app = await server();
    expect((await add(app, 'API_TOKEN', { usage: 'everyone' })).statusCode).toBe(201);
    expect((await share(app, 'manager', 's-api_token-p1')).statusCode).toBe(200);
    const sources = await listProjectSecretSources(store, 'p2');
    expect(sources).toEqual([
      expect.objectContaining({ secretId: 's-api_token-p1', usable: true }),
    ]);

    // The value is read in the target as the secret it was stored as, in its own project,
    // which is what the Safe binds the ciphertext to.
    const read = createBuiltinSecretReader(store, async (person) =>
      'userId' in person ? person.userId : null,
    );
    const binding = { projectId: 'p2', secretId: 's-api_token-p1', name: 'API_TOKEN', version: 1 };
    await expect(read({ ...binding, person: { userId: 'user2' } })).resolves.toMatchObject({
      secret: {
        id: 's-api_token-p1',
        projectId: 'p1',
        owner: { kind: 'project', projectId: 'p1' },
      },
    });
    // Rights in the secret's own project do not count where it is used.
    await expect(read({ ...binding, person: { userId: 'home' } })).rejects.toThrow(
      /unavailable to this person/u,
    );
    await expect(
      read({ ...binding, projectId: 'p3', person: { userId: 'other' } }),
    ).rejects.toThrow(/deleted/u);

    // user2 has Execute only in p2, which the "everyone" rule allows there.
    const approvedBinding = referencedSnapshot(sources, ['API_TOKEN']);
    const grant = {
      projectId: 'p2',
      sessionId: 's2',
      userId: 'user2',
      bindingId: brokeredDopplerBindingId(approvedBinding),
      approvedBinding,
      secretAlias: 'API_TOKEN',
      toolName: 'verity_http_request' as const,
      target: 'example.com',
      scope: 'project' as const,
      channel: 'acp' as const,
    };
    const grants = createBrokeredHttpGrantStore(ctx.db);
    await grants.grant(grant);
    expect(await grants.check(grant)).toBe(true);
    const secretBindings = [{ env: 'TOKEN', secretAlias: 'API_TOKEN' }];
    const managed = await store.managedDevServers.create({
      projectId: 'p2',
      name: 'api',
      command: 'node server.mjs',
      secretBindings,
    });
    await store.managedDevServers.approve(managed.id, {
      providerAuthority: managedDevServerProviderSnapshot(sources, secretBindings).authority,
      command: managed.command,
      workdir: managed.workdir,
      secretBindings,
      approvedBy: 'target',
    });
    expect((await store.managedDevServers.get(managed.id))?.approved).toBe(true);

    // A share ended without reaching these approvals, as a concurrent grant could do,
    // still does not revive them when the secret is shared again.
    await ctx.db.deleteFrom('safe_secret_shares').execute();
    expect((await share(app, 'manager', 's-api_token-p1')).statusCode).toBe(200);
    expect(await grants.check(grant)).toBe(false);
    expect((await store.managedDevServers.get(managed.id))?.approved).toBe(false);
    await grants.grant(grant);
    await store.managedDevServers.approve(managed.id, {
      providerAuthority: managedDevServerProviderSnapshot(sources, secretBindings).authority,
      command: managed.command,
      workdir: managed.workdir,
      secretBindings,
      approvedBy: 'target',
    });
    expect(await grants.check(grant)).toBe(true);

    // The target's managers end the share from their side.
    const ended = await call(
      app,
      'target',
      'DELETE',
      '/projects/p2/shared-safe-secrets/s-api_token-p1',
    );
    expect(ended.statusCode).toBe(204);
    expect(await listProjectSecretSources(store, 'p2')).toEqual([]);
    expect(await grants.check(grant)).toBe(false);
    expect((await store.managedDevServers.get(managed.id))?.approved).toBe(false);
    // Sharing again does not revive what was approved before.
    expect((await share(app, 'manager', 's-api_token-p1')).statusCode).toBe(200);
    expect(await grants.check(grant)).toBe(false);
    expect((await store.managedDevServers.get(managed.id))?.approved).toBe(false);

    expect((await auditChanges('p2')).map((change) => change?.action)).toEqual([
      'shared',
      'shared',
      'unshared',
      'shared',
    ]);
    // A manager of an unrelated project cannot end it from either path.
    for (const url of [
      '/projects/p3/safe-secrets/s-api_token-p1/shares/p2',
      '/projects/p3/shared-safe-secrets/s-api_token-p1',
    ])
      expect((await call(app, 'other', 'DELETE', url)).statusCode).toBe(404);
    expect(await listProjectSecretSources(store, 'p2')).toHaveLength(1);
    // A share that does not exist is a 404 too.
    expect(
      (await call(app, 'home', 'DELETE', '/projects/p1/safe-secrets/s-api_token-p1/shares/p3'))
        .statusCode,
    ).toBe(404);
    expect(
      (await call(app, 'home', 'DELETE', '/projects/p1/safe-secrets/s-api_token-p1/shares/p2'))
        .statusCode,
    ).toBe(204);
  });

  it('ends a departing member\'s "Only me" shares into the project they leave', async () => {
    const app = await server();
    // "home" owns a personal secret in p1 and shares it into p2, where they also work.
    RIGHTS.home!.p2 = 'manage';
    try {
      await ctx.db
        .insertInto('project_memberships')
        .values({
          project_id: 'p2',
          user_id: 'home',
          can_read: true,
          can_execute: true,
          can_code: true,
          can_manage: true,
        })
        .execute();
      expect((await add(app, 'MY_TOKEN', { usage: 'owner', user: 'home' })).statusCode).toBe(201);
      expect((await share(app, 'home', 's-my_token-p1')).statusCode).toBe(200);
    } finally {
      delete RIGHTS.home!.p2;
    }
    const sources = await listProjectSecretSources(store, 'p2');
    const approvedBinding = referencedSnapshot(sources, ['MY_TOKEN']);
    const grant = {
      projectId: 'p2',
      sessionId: 's2',
      userId: 'home',
      bindingId: brokeredDopplerBindingId(approvedBinding),
      approvedBinding,
      secretAlias: 'MY_TOKEN',
      toolName: 'verity_http_request' as const,
      target: 'example.com',
      scope: 'project' as const,
      channel: 'acp' as const,
    };
    const grants = createBrokeredHttpGrantStore(ctx.db);
    await grants.grant(grant);
    expect(await grants.check(grant)).toBe(true);

    const cleanup = memberSecretCleanup(store, createPostgresSecretAuditLog(ctx.db));
    await ctx.db.transaction().execute((tx) => cleanup(tx, 'p2', 'home', 'target'));
    expect(await listProjectSecretSources(store, 'p2')).toEqual([]);
    expect(await grants.check(grant)).toBe(false);
    // The secret stays in its own project; both chains record the end and verify.
    expect(await store.safeSecrets.get('p1', 's-my_token-p1')).toBeDefined();
    const ended = { secretId: 's-my_token-p1', name: 'MY_TOKEN', version: 1, action: 'unshared' };
    expect((await auditChanges('p1')).at(-1)).toEqual({ ...ended, sharedProjectId: 'p2' });
    expect((await auditChanges('p2')).at(-1)).toEqual({ ...ended, sharedProjectId: 'p1' });
  });
});
