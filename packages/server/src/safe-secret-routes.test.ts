import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { EventStore, createSecretCipher } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import {
  SafeApprovalRefusedError,
  SafeKeyringError,
  secretHttpSocketPath,
  startSecretHttpServer,
  type SecretHttpServer,
} from '@verity/vault';
import { createSafeKeyring } from '@verity/vault/testing';
import {
  verifySecretAuditChain,
  type SafeImportBinding,
  type SafeImportEnvelope,
} from '@verity/secret-contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DopplerSecretResolutionError } from './doppler-secret-resolver.js';
import { authorizePairedRoute } from './paired-route-policy.js';
import {
  createDefaultDopplerNames,
  installSafeSecrets,
  type SafeSecretRouteDeps,
} from './safe-secret-routes.js';
import { createSafeStorageClient, type SafeStorageClient } from './secret-access.js';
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
  for (const id of ['p1', 'p2'])
    await store.upsertProject({
      id,
      owner: 'acme',
      repo: id,
      containerName: `dev-acme-${id}`,
      state: 'active',
    });
  await addManagerMember();
  await ctx.db
    .insertInto('users')
    .values({ id: 'admin', role: 'administrator', status: 'active' })
    .execute();
});

async function addManagerMember() {
  await ctx.db
    .insertInto('users')
    .values({ id: 'manager', role: 'member', status: 'active' })
    .execute();
  await ctx.db
    .insertInto('project_memberships')
    .values({
      project_id: 'p1',
      user_id: 'manager',
      can_read: true,
      can_execute: true,
      can_code: true,
      can_manage: true,
    })
    .execute();
}

const envelope: SafeImportEnvelope = {
  version: 1,
  suite: 'X25519-HKDF-SHA256-AES256GCM',
  enc: 'A'.repeat(43) + '=',
  ciphertext: 'B'.repeat(24),
};

/**
 * Stands in for the Safe: records what it was asked to seal and returns ciphertext under
 * the owner key it was given, or a new one for the owner's first secret, as the Safe does.
 */
function fakeSafe(options: { refuse?: boolean } = {}) {
  const imports: { binding: SafeImportBinding; ownerKeyId: string | undefined }[] = [];
  const reseals: Parameters<SafeStorageClient['reseal']>[0][] = [];
  let keys = 0;
  const safe: SafeStorageClient = {
    importKey: async () => ({ keyId: 'imp_1', publicKey: 'C'.repeat(43) + '=' }),
    hybridImportKey: async () => ({
      key: { keyId: 'imp_2', publicKey: 'F'.repeat(1624) },
      proof: 'G'.repeat(43) + '=',
    }),
    importValue: async ({ binding, ownerKey }) => {
      if (options.refuse === true) throw new SafeKeyringError();
      imports.push({ binding, ownerKeyId: ownerKey?.keyId });
      const key = ownerKey ?? { keyId: `key-${(keys += 1)}`, wrapped: `wrapped-${keys}` };
      return {
        ownerKey: key,
        sealed: { keyId: key.keyId, nonce: 'D'.repeat(16), ciphertext: 'E'.repeat(24) },
      };
    },
    reseal: async (input) => {
      if (options.refuse === true) throw new SafeKeyringError();
      reseals.push(input);
      const key = input.nextOwnerKey ?? { keyId: `key-${(keys += 1)}`, wrapped: `wrapped-${keys}` };
      return {
        ownerKey: key,
        sealed: { keyId: key.keyId, nonce: 'F'.repeat(16), ciphertext: 'G'.repeat(24) },
      };
    },
  };
  return { safe, imports, reseals };
}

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
        isActiveAdministrator: async (id) => id === 'admin',
        hasProjectPermission: async (userId, _projectId, permission) =>
          userId === 'manager' ||
          (userId === 'reader' && permission === 'read') ||
          (userId === 'coder' && permission !== 'manage'),
        getSession: async () => undefined,
      },
      request.localUserId!,
      request.method,
      request.routeOptions.url!,
      request.params as Record<string, unknown>,
    );
    if (outcome !== 'allow') return reply.code(403).send();
  });
  installSafeSecrets(app, {
    store,
    safe: fakeSafe().safe,
    defaultDopplerNames: async () => [],
    audit: createPostgresSecretAuditLog(ctx.db),
    ...deps,
  });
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

/** A valid X25519 public key: the base point. */
const CHALLENGE = Buffer.concat([Buffer.from([9]), Buffer.alloc(31)]).toString('base64');

const add = (app: FastifyInstance, name: string, id = `s-${name.toLowerCase()}`) =>
  call(app, 'manager', 'POST', '/projects/p1/safe-secrets', {
    id,
    name,
    importKeyId: 'imp_1',
    envelope,
  });

async function auditChanges(projectId: string) {
  const events = await createPostgresSecretAuditLog(ctx.db).query({ projectId });
  expect(verifySecretAuditChain(events, secretAuditSha256Hex).ok).toBe(true);
  return events.map((event) => event.change);
}

describe('secrets stored in Verity', () => {
  it('binds a new value to the project, the name and version 1, and lists it without ciphertext', async () => {
    const { safe, imports } = fakeSafe();
    const app = await server({ safe });
    const created = await add(app, 'NEWSLETTER_TOKEN', 'secret-1');
    expect(created.statusCode).toBe(201);
    expect(imports).toEqual([
      {
        binding: {
          projectId: 'p1',
          secretId: 'secret-1',
          name: 'NEWSLETTER_TOKEN',
          owner: { kind: 'project', projectId: 'p1' },
          version: 1,
          importKeyId: 'imp_1',
        },
        ownerKeyId: undefined,
      },
    ]);
    const listed = await call(app, 'coder', 'GET', '/projects/p1/safe-secrets');
    expect(listed.statusCode).toBe(200);
    const [secret] = listed.json<{ secrets: Record<string, unknown>[] }>().secrets;
    expect(secret).toMatchObject({
      id: 'secret-1',
      name: 'NEWSLETTER_TOKEN',
      storage: 'builtin',
      usage: 'code',
      version: 1,
      reference: 'NEWSLETTER_TOKEN',
      createdBy: 'manager',
    });
    // Members see that a secret exists, never anything that belongs to its value.
    expect(Object.keys(secret!).sort()).toEqual(
      [
        'createdAt',
        'createdBy',
        'destinations',
        'id',
        'name',
        'owner',
        'ownedByYou',
        'reference',
        'sharedWith',
        'storage',
        'updatedAt',
        'updatedBy',
        'usage',
        'version',
      ].sort(),
    );
    expect(JSON.stringify(listed.json())).not.toMatch(/E{24}|wrapped|key-1/u);
    // The project's second secret is sealed under the data key the first one created.
    expect((await add(app, 'SOCIAL_TOKEN')).statusCode).toBe(201);
    expect(imports[1]?.ownerKeyId).toBe('key-1');
    expect(await auditChanges('p1')).toEqual([
      { secretId: 'secret-1', name: 'NEWSLETTER_TOKEN', version: 1, action: 'created' },
      { secretId: 's-social_token', name: 'SOCIAL_TOKEN', version: 1, action: 'created' },
    ]);
  });

  it('leaves reading to Code and every change to Manage', async () => {
    const app = await server();
    expect((await call(app, 'reader', 'GET', '/projects/p1/safe-secrets')).statusCode).toBe(403);
    expect(
      (await call(app, 'coder', 'GET', '/projects/p1/safe-secrets/import-key')).statusCode,
    ).toBe(403);
    expect(
      (
        await call(app, 'coder', 'POST', '/projects/p1/safe-secrets', {
          id: 'secret-1',
          name: 'TOKEN',
          importKeyId: 'imp_1',
          envelope,
        })
      ).statusCode,
    ).toBe(403);
    expect((await add(app, 'TOKEN', 'secret-1')).statusCode).toBe(201);
    expect(
      (
        await call(app, 'coder', 'PUT', '/projects/p1/safe-secrets/secret-1/value', {
          version: 2,
          importKeyId: 'imp_1',
          envelope,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await call(app, 'coder', 'DELETE', '/projects/p1/safe-secrets/secret-1', { version: 1 }))
        .statusCode,
    ).toBe(403);
    const key = await call(app, 'manager', 'GET', '/projects/p1/safe-secrets/import-key');
    expect(key.json()).toEqual({ keyId: 'imp_1', publicKey: 'C'.repeat(43) + '=' });
  });

  it('refuses a name the project already has, built in or in its default Doppler config', async () => {
    const app = await server({ defaultDopplerNames: async () => ['EXPO_TOKEN'] });
    expect((await add(app, 'TOKEN')).statusCode).toBe(201);
    const again = await add(app, 'TOKEN', 'secret-2');
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'secret_name_taken' });
    const doppler = await add(app, 'EXPO_TOKEN');
    expect(doppler.statusCode).toBe(409);
    expect(doppler.json()).toMatchObject({ code: 'secret_name_in_doppler' });
    // Another project's secret has the ID: the app saves again, and learns nothing more.
    const elsewhere = await call(app, 'admin', 'POST', '/projects/p2/safe-secrets', {
      id: 'secret-p2',
      name: 'ELSEWHERE',
      importKeyId: 'imp_1',
      envelope,
    });
    expect(elsewhere.statusCode).toBe(201);
    const clash = await add(app, 'FRESH', 'secret-p2');
    expect(clash.statusCode).toBe(409);
    expect(clash.json()).toEqual({ code: 'secret_id_taken', error: 'Save the secret again.' });
    // The name check never decides for the agent's reference form: lower case is invalid.
    expect((await add(app, 'expo_token')).statusCode).toBe(400);
  });

  it('replaces a value as the next version under the stored data key', async () => {
    const { safe, imports } = fakeSafe();
    const app = await server({ safe });
    await add(app, 'TOKEN', 'secret-1');
    const replace = (version: number) =>
      call(app, 'manager', 'PUT', '/projects/p1/safe-secrets/secret-1/value', {
        version,
        importKeyId: 'imp_1',
        envelope,
      });
    // Not the next version: the app encrypted for a state that is no longer current.
    expect((await replace(3)).statusCode).toBe(409);
    const replaced = await replace(2);
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json()).toMatchObject({ version: 2 });
    expect(imports.at(-1)).toEqual({
      binding: expect.objectContaining({ secretId: 'secret-1', version: 2, name: 'TOKEN' }),
      ownerKeyId: 'key-1',
    });
    expect((await replace(2)).json()).toMatchObject({ code: 'secret_changed' });
    expect(
      (
        await call(app, 'manager', 'PUT', '/projects/p2/safe-secrets/secret-1/value', {
          version: 3,
          importKeyId: 'imp_1',
          envelope,
        })
      ).statusCode,
    ).toBe(404);
    expect((await auditChanges('p1')).map((change) => change?.action)).toEqual([
      'created',
      'replaced',
    ]);
  });

  it("leaves an Only me secret's value to its owner", async () => {
    await store.safeSecrets.create({
      id: 'secret-1',
      projectId: 'p1',
      name: 'PERSONAL_TOKEN',
      usage: 'owner',
      owner: { kind: 'person', personId: 'manager' },
      createdBy: 'manager',
      ownerKey: { keyId: 'key-manager', wrapped: 'wrapped-manager' },
      sealed: { keyId: 'key-manager', nonce: 'D'.repeat(16), ciphertext: 'E'.repeat(24) },
    });
    const { safe, imports } = fakeSafe();
    const app = await server({ safe });
    const replace = (user: string) =>
      call(app, user, 'PUT', '/projects/p1/safe-secrets/secret-1/value', {
        version: 2,
        importKeyId: 'imp_1',
        envelope,
      });
    const other = await replace('admin');
    expect(other.statusCode).toBe(403);
    expect(other.json()).toMatchObject({ code: 'secret_owner_only' });
    expect(imports).toEqual([]);
    expect((await replace('manager')).statusCode).toBe(200);
    expect(imports[0]?.binding.owner).toEqual({ kind: 'person', personId: 'manager' });
  });

  it('creates an Only me secret under the key of the member who chose the rule', async () => {
    const { safe, imports } = fakeSafe();
    const app = await server({ safe });
    const response = await call(app, 'manager', 'POST', '/projects/p1/safe-secrets', {
      id: 'secret-1',
      name: 'TOKEN',
      usage: 'owner',
      importKeyId: 'imp_1',
      envelope,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ usage: 'owner', version: 1 });
    const owner = { kind: 'person', personId: 'manager' };
    expect(imports[0]?.binding.owner).toEqual(owner);
    expect(await store.safeSecrets.get('p1', 'secret-1')).toMatchObject({ owner });
    const removed = await call(app, 'admin', 'DELETE', '/projects/p1/safe-secrets/secret-1', {
      version: 1,
    });
    expect(removed.statusCode).toBe(204);
  });

  it.each(['create', 'replace'])(
    'refuses to %s when Manage is lost during import',
    async (action) => {
      const { safe } = fakeSafe();
      let revoke = false;
      const app = await server({
        safe: {
          ...safe,
          importValue: async (input) => {
            if (revoke)
              await store.projectTeam.setMemberRights('p1', 'manager', {
                canExecute: true,
                canCode: true,
                canManage: false,
              });
            return safe.importValue(input);
          },
        },
      });
      if (action === 'replace') expect((await add(app, 'TOKEN', 'secret-1')).statusCode).toBe(201);
      revoke = true;
      const changed =
        action === 'create'
          ? await call(app, 'manager', 'POST', '/projects/p1/safe-secrets', {
              id: 'secret-1',
              name: 'TOKEN',
              usage: 'everyone',
              importKeyId: 'imp_1',
              envelope,
            })
          : await call(app, 'manager', 'PUT', '/projects/p1/safe-secrets/secret-1/value', {
              version: 2,
              importKeyId: 'imp_1',
              envelope,
            });
      expect(changed.statusCode).toBe(403);
      expect(changed.json()).toMatchObject({ code: 'secret_manage_required' });
      const row = await store.safeSecrets.get('p1', 'secret-1');
      if (action === 'create') expect(row).toBeUndefined();
      else expect(row).toMatchObject({ version: 1, usage: 'code' });
    },
  );

  it('refuses to commit a rule change when Manage is lost during resealing', async () => {
    const { safe } = fakeSafe();
    const app = await server({
      safe: {
        ...safe,
        reseal: async (input) => {
          await store.projectTeam.setMemberRights('p1', 'manager', {
            canExecute: true,
            canCode: true,
            canManage: false,
          });
          return safe.reseal(input);
        },
      },
    });
    expect((await add(app, 'TOKEN', 'secret-1')).statusCode).toBe(201);
    const changed = await call(app, 'manager', 'PUT', '/projects/p1/safe-secrets/secret-1/usage', {
      version: 1,
      usage: 'everyone',
    });
    expect(changed.statusCode).toBe(403);
    expect(changed.json()).toMatchObject({ code: 'secret_manage_required' });
    expect(await store.safeSecrets.get('p1', 'secret-1')).toMatchObject({
      usage: 'code',
      version: 1,
    });
    expect(await createPostgresSecretAuditLog(ctx.db).query({ projectId: 'p1' })).toHaveLength(1);
  });

  it('reseals every changed rule at the next version and records both rules', async () => {
    const { safe, reseals } = fakeSafe();
    const app = await server({ safe });
    await add(app, 'TOKEN', 'secret-1');
    const change = (user: string, version: number, usage: string) =>
      call(app, user, 'PUT', '/projects/p1/safe-secrets/secret-1/usage', { version, usage });

    expect((await change('coder', 1, 'everyone')).statusCode).toBe(403);
    expect((await change('manager', 2, 'everyone')).statusCode).toBe(409);
    expect((await change('manager', 1, 'code')).json()).toMatchObject({ version: 1 });
    expect(reseals).toHaveLength(0);

    expect((await change('manager', 1, 'everyone')).json()).toMatchObject({
      version: 2,
      usage: 'everyone',
    });
    const projectOwner = { kind: 'project', projectId: 'p1' };
    const personOwner = { kind: 'person', personId: 'manager' };
    expect((await change('manager', 2, 'owner')).json()).toMatchObject({
      version: 3,
      usage: 'owner',
    });
    expect((await change('admin', 3, 'code')).statusCode).toBe(403);
    expect((await change('manager', 3, 'code')).json()).toMatchObject({
      version: 4,
      usage: 'code',
    });
    expect(reseals).toMatchObject([
      { secret: { version: 1, owner: projectOwner, keyId: 'key-1' }, nextOwner: projectOwner },
      { secret: { version: 2, owner: projectOwner, keyId: 'key-1' }, nextOwner: personOwner },
      { secret: { version: 3, owner: personOwner, keyId: 'key-2' }, nextOwner: projectOwner },
    ]);
    expect(await auditChanges('p1')).toMatchObject([
      { action: 'created', version: 1 },
      { action: 'rule_changed', version: 2, previousUsage: 'code', usage: 'everyone' },
      { action: 'rule_changed', version: 3, previousUsage: 'everyone', usage: 'owner' },
      { action: 'rule_changed', version: 4, previousUsage: 'owner', usage: 'code' },
    ]);
  });

  it('lists an "Only me" secret to its owner and to managers, never to other members', async () => {
    const app = await server();
    const created = await call(app, 'manager', 'POST', '/projects/p1/safe-secrets', {
      id: 'mine',
      name: 'MY_TOKEN',
      usage: 'owner',
      importKeyId: 'imp_1',
      envelope,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ owner: 'person', ownedByYou: true });
    const listed = await call(app, 'manager', 'GET', '/projects/p1/safe-secrets');
    expect(listed.json()).toMatchObject({
      viewerId: 'manager',
      secrets: [{ id: 'mine', owner: 'person', ownedByYou: true }],
    });
    // A member with Code but without Manage does not learn the name.
    const coder = await call(app, 'coder', 'GET', '/projects/p1/safe-secrets');
    expect(coder.json()).toEqual({ viewerId: 'coder', secrets: [] });
    // An administrator may delete it, so it is listed, but not as theirs.
    const admin = await call(app, 'admin', 'GET', '/projects/p1/safe-secrets');
    expect(admin.json().secrets).toEqual([
      expect.objectContaining({ id: 'mine', ownedByYou: false }),
    ]);
  });

  it('deletes only the version the person saw, and records it', async () => {
    const app = await server();
    await add(app, 'TOKEN', 'secret-1');
    const remove = (projectId: string, version: number) =>
      call(app, 'manager', 'DELETE', `/projects/${projectId}/safe-secrets/secret-1`, { version });
    expect((await remove('p2', 1)).statusCode).toBe(404);
    expect((await remove('p1', 2)).json()).toMatchObject({ code: 'secret_changed' });
    expect((await remove('p1', 1)).statusCode).toBe(204);
    expect((await call(app, 'manager', 'GET', '/projects/p1/safe-secrets')).json()).toEqual({
      viewerId: 'manager',
      secrets: [],
    });
    expect((await auditChanges('p1')).at(-1)).toEqual({
      secretId: 'secret-1',
      name: 'TOKEN',
      version: 1,
      action: 'deleted',
    });
  });

  // A trap deleted like any secret would leave the project without one and still count
  // as set up, so Verity would not set up another (ADR 0038).
  it('marks the trap for people and keeps it until it is turned off', async () => {
    const app = await server();
    await add(app, 'GITHUB_ADMIN_TOKEN', 'trap');
    await ctx.db.transaction().execute((tx) => store.safeDecoys.recordCreated(tx, 'p1', 'trap'));
    const listed = await call(app, 'manager', 'GET', '/projects/p1/safe-secrets');
    expect(listed.json()).toMatchObject({ secrets: [{ id: 'trap', decoy: true }] });
    // Only those who turn it off learn which secret it is.
    const coder = await call(app, 'coder', 'GET', '/projects/p1/safe-secrets');
    expect(coder.json<{ secrets: object[] }>().secrets[0]).not.toHaveProperty('decoy');
    const removed = await call(app, 'manager', 'DELETE', '/projects/p1/safe-secrets/trap', {
      version: 1,
    });
    expect(removed.json()).toMatchObject({ code: 'secret_is_trap' });
    expect(await store.safeSecrets.get('p1', 'trap')).toBeDefined();
  });

  // Otherwise a deleted secret keeps working through a live placeholder until its next
  // renewal, up to five minutes later (ADR 0036).
  it('ends the live placeholders of a deleted secret at once, and only after it is gone', async () => {
    const refresh = vi.fn(async () => undefined);
    const app = await server({ placeholderLeases: { refresh } });
    await add(app, 'TOKEN', 'secret-1');
    const remove = (version: number) =>
      call(app, 'manager', 'DELETE', '/projects/p1/safe-secrets/secret-1', { version });
    expect((await remove(2)).statusCode).toBe(409);
    expect(refresh).not.toHaveBeenCalled();
    expect((await remove(1)).statusCode).toBe(204);
    expect(refresh).toHaveBeenCalledExactlyOnceWith('builtin:secret-1');
  });

  it('stores nothing when the Safe refuses the value', async () => {
    const app = await server({ safe: fakeSafe({ refuse: true }).safe });
    const response = await add(app, 'TOKEN');
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'safe_import_refused' });
    expect(await store.safeSecrets.list('p1')).toEqual([]);
    expect(await store.safeSecrets.ownerKey({ kind: 'project', projectId: 'p1' })).toBeUndefined();
    expect(await auditChanges('p1')).toEqual([]);
  });

  // Two first secrets at once each get a new data key from the Safe; the one that loses
  // is imported again under the key that was stored, instead of failing.
  it('imports again under the data key a concurrent first secret stored', async () => {
    const { safe, imports } = fakeSafe();
    let other: Promise<unknown> | undefined;
    const racing: SafeStorageClient = {
      ...safe,
      importValue: async (input) => {
        const result = await safe.importValue(input);
        if (other === undefined) {
          other = store.safeSecrets.create({
            id: 'secret-0',
            projectId: 'p1',
            name: 'OTHER',
            usage: 'code',
            owner: { kind: 'project', projectId: 'p1' },
            createdBy: 'manager',
            ownerKey: { keyId: 'key-stored', wrapped: 'wrapped-stored' },
            sealed: { keyId: 'key-stored', nonce: 'D'.repeat(16), ciphertext: 'F'.repeat(24) },
          });
          await other;
        }
        return result;
      },
    };
    const app = await server({ safe: racing });
    const response = await add(app, 'TOKEN', 'secret-1');
    expect(response.statusCode).toBe(201);
    expect(imports.map((entry) => entry.ownerKeyId)).toEqual([undefined, 'key-stored']);
    expect((await store.safeSecrets.get('p1', 'secret-1'))?.keyId).toBe('key-stored');
  });
});

it('serializes protection activation with replacement and refuses a stale value fingerprint', async () => {
  const { safe } = fakeSafe();
  const originalImport = safe.importValue.bind(safe);
  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((complete) => {
      resolve = complete;
    });
    return { promise, resolve };
  }
  const started = deferred();
  const finish = deferred();
  const reachedProtection = deferred();
  let waitingForConcurrentActivation = false;
  safe.importValue = async (input) => {
    if (input.binding.version === 2) {
      started.resolve();
      await finish.promise;
    }
    return originalImport(input);
  };
  const protection = vi.fn<NonNullable<SafeStorageClient['protection']>>(async () => ({
    type: 'secret-protection',
    protection: 'none',
  }));
  safe.protection = protection;
  const app = await server({ safe });
  app.addHook('preHandler', (request, _reply, done) => {
    if (
      waitingForConcurrentActivation &&
      request.method === 'PUT' &&
      request.url.endsWith('/protection')
    )
      reachedProtection.resolve();
    done();
  });
  try {
    expect((await add(app, 'TOKEN')).statusCode).toBe(201);
    const url = '/projects/p1/safe-secrets/s-token';
    expect((await call(app, 'coder', 'GET', `${url}/protection`)).statusCode).toBe(403);
    const status = await call(app, 'manager', 'GET', `${url}/protection`);
    expect(status.statusCode).toBe(200);
    expect(status.headers['cache-control']).toBe('no-store');
    const { current } = status.json<{ current: { version: number; valueSha256: string } }>();
    expect(current).toMatchObject({ version: 1 });
    protection.mockClear();

    const approval = {
      statement: {
        v: 1,
        kind: 'protection',
        projectId: 'p1',
        secretId: 's-token',
        protection: 'device',
        safe: 'a'.repeat(64),
        approvalId: 'A'.repeat(22),
        deviceKeyId: 'b'.repeat(64),
        issuedAt: '2026-12-11T08:00:00Z',
        expiresAt: '2026-12-11T08:02:00Z',
        current,
      },
      signature: 'A'.repeat(86),
    };
    // Canaries wait for their stop handling in the app; device protection is offered.
    const unavailable = await call(app, 'manager', 'PUT', `${url}/protection`, {
      approval: { ...approval, statement: { ...approval.statement, protection: 'canary' } },
    });
    expect(unavailable.statusCode).toBe(409);
    expect(unavailable.json()).toMatchObject({ code: 'safe_protection_activation_unavailable' });
    expect(protection).not.toHaveBeenCalled();
    const replace = call(app, 'manager', 'PUT', `${url}/value`, {
      version: 2,
      importKeyId: 'imp_1',
      envelope,
    });
    await started.promise;
    waitingForConcurrentActivation = true;
    const activate = call(app, 'manager', 'PUT', `${url}/protection`, { approval });
    await reachedProtection.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    finish.resolve();
    expect((await replace).statusCode).toBe(200);
    const response = await activate;
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'secret_changed' });
    expect(protection).not.toHaveBeenCalled();
    const updated = await call(app, 'manager', 'GET', `${url}/protection`);
    const fresh = updated.json<{ current: { version: number; valueSha256: string } }>().current;
    const downgrade = {
      ...approval,
      statement: {
        ...approval.statement,
        protection: 'none',
        current: fresh,
        revision: 'A'.repeat(22),
      },
    };
    const removed = await call(app, 'manager', 'PUT', `${url}/protection`, { approval: downgrade });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toEqual({ protection: 'none', current: fresh });
    expect(protection).toHaveBeenLastCalledWith({
      projectId: 'p1',
      secretId: 's-token',
      approval: downgrade,
      current: expect.objectContaining({
        storage: 'builtin',
        secret: expect.objectContaining({ version: 2 }),
      }),
    });
  } finally {
    finish.resolve();
    await app.close();
  }
});

describe('the Safe behind the routes', () => {
  let root: string | undefined;
  let safeServer: SecretHttpServer | undefined;
  afterEach(async () => {
    await safeServer?.close();
    safeServer = undefined;
    if (root !== undefined) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  // A gateway whose master key is missing or damaged still serves Doppler; it must not
  // look like a Safe that refused the value.
  it('reports a Safe without its master key as unavailable', async () => {
    root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'vss-'));
    const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
    safeServer = await startSecretHttpServer({
      socketPath,
      resolveSecret: async () => Buffer.from('unused'),
    });
    const app = await server({ safe: createSafeStorageClient(socketPath) });
    const key = await call(app, 'manager', 'GET', '/projects/p1/safe-secrets/import-key');
    expect(key.statusCode).toBe(503);
    expect(key.json()).toMatchObject({ code: 'safe_unavailable' });
    // The app reads 404 as "no hybrid key" and asks for the X25519 key, which says why.
    const hybrid = await call(
      app,
      'manager',
      'POST',
      '/projects/p1/safe-secrets/import-key/hybrid',
      {
        challenge: CHALLENGE,
      },
    );
    expect(hybrid.statusCode).toBe(404);
    expect(hybrid.json()).toMatchObject({ code: 'safe_hybrid_key_unavailable' });
    const created = await add(app, 'TOKEN');
    expect(created.statusCode).toBe(503);
    expect(await store.safeSecrets.list('p1')).toEqual([]);
  });

  it('forwards the hybrid key and the proof only the Safe can give (ADR 0037)', async () => {
    root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'vss-'));
    const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
    const keyring = createSafeKeyring(new Uint8Array(32).fill(3));
    safeServer = await startSecretHttpServer({
      socketPath,
      resolveSecret: async () => Buffer.from('unused'),
      keyring,
    });
    const app = await server({ safe: createSafeStorageClient(socketPath) });
    const url = '/projects/p1/safe-secrets/import-key/hybrid';
    const answer = await call(app, 'manager', 'POST', url, { challenge: CHALLENGE });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual({
      key: keyring.hybridImportKey,
      proof: keyring.proveHybridImportKey(CHALLENGE),
    });
    expect((await call(app, 'coder', 'POST', url, { challenge: CHALLENGE })).statusCode).toBe(403);
    // A low-order challenge would make the proof computable by anyone.
    const zero = await call(app, 'manager', 'POST', url, {
      challenge: Buffer.alloc(32).toString('base64'),
    });
    expect(zero.statusCode).toBe(400);
    expect((await call(app, 'manager', 'POST', url, { challenge: 'AAAA' })).statusCode).toBe(400);
  });

  it('reports a Server without an agent gateway as unavailable', async () => {
    const app = await server({ safe: createSafeStorageClient(undefined) });
    expect(
      (await call(app, 'manager', 'GET', '/projects/p1/safe-secrets/import-key')).statusCode,
    ).toBe(503);
  });
});

describe('createDefaultDopplerNames', () => {
  const binding = {
    id: 'b1',
    connectionId: 'c1',
    dopplerProject: 'portal',
    dopplerConfig: 'prd',
    isDefault: true,
  };

  it("lists the default binding's names with the person's own access and wipes the token", async () => {
    const tokens: Uint8Array[] = [];
    const names = createDefaultDopplerNames({
      getProjectBindings: async () => [{ ...binding, id: 'b0', isDefault: false }, binding],
      credentialFor: async (userId, projectId, connectionId, scope) => {
        expect([userId, projectId, connectionId, scope]).toEqual([
          'lena',
          'p1',
          'c1',
          { dopplerProject: 'portal', dopplerConfig: 'prd' },
        ]);
        const token = Buffer.from('dp.st.token');
        tokens.push(token);
        return token;
      },
      listNames: async () => ['EXPO_TOKEN'],
    });
    expect(await names('p1', 'lena')).toEqual(['EXPO_TOKEN']);
    expect(tokens[0]?.every((byte) => byte === 0)).toBe(true);
  });

  it('has nothing to check without a default binding, and cannot check without access', async () => {
    const without = createDefaultDopplerNames({
      getProjectBindings: async () => [],
      credentialFor: async () => {
        throw new Error('not asked');
      },
      listNames: async () => [],
    });
    expect(await without('p1', 'lena')).toEqual([]);
    const noAccess = createDefaultDopplerNames({
      getProjectBindings: async () => [binding],
      credentialFor: async () => {
        throw new DopplerSecretResolutionError('connect Doppler', 'Doppler connection');
      },
      listNames: async () => [],
    });
    expect(await noAccess('p1', 'lena')).toBeUndefined();
    // A token that reads the project but not this config fails only when listing.
    const token = Buffer.from('dp.st.token');
    const refused = createDefaultDopplerNames({
      getProjectBindings: async () => [binding],
      credentialFor: async () => token,
      listNames: async () => {
        throw new DopplerSecretResolutionError('refused');
      },
    });
    expect(await refused('p1', 'lena')).toBeUndefined();
    expect(token.every((byte) => byte === 0)).toBe(true);
    // Anything but Doppler's own refusal is a fault, not missing access.
    const broken = createDefaultDopplerNames({
      getProjectBindings: async () => {
        throw new Error('database unavailable');
      },
      credentialFor: async () => token,
      listNames: async () => [],
    });
    await expect(broken('p1', 'lena')).rejects.toThrow('database unavailable');
    const faulty = createDefaultDopplerNames({
      getProjectBindings: async () => [binding],
      credentialFor: async () => Buffer.from('dp.st.token'),
      listNames: async () => {
        throw new TypeError('lister bug');
      },
    });
    await expect(faulty('p1', 'lena')).rejects.toThrow('lister bug');
  });
});

// ADR 0038: a protected value is replaced only with a statement signed on a device. The
// Safe commits it before the Server stores it; a failure in between must not leave the
// secret unusable, so the Server finishes the change with the same statement.
it('replaces a protected value only when signed, and finishes one the Server did not store', async () => {
  const { safe } = fakeSafe();
  const original = safe.importValue.bind(safe);
  const signed: unknown[] = [];
  safe.importValue = async (input) => {
    if (input.binding.version > 1 && input.approval === undefined)
      throw new SafeApprovalRefusedError('approval-required');
    signed.push(input.approval);
    return original(input);
  };
  const app = await server({ safe });
  try {
    expect((await add(app, 'TOKEN')).statusCode).toBe(201);
    const url = '/projects/p1/safe-secrets/s-token';
    const unsigned = await call(app, 'manager', 'PUT', `${url}/value`, {
      version: 2,
      importKeyId: 'imp_1',
      envelope,
    });
    expect(unsigned.statusCode).toBe(409);
    expect(unsigned.json()).toMatchObject({ code: 'secret_value_approval_required' });

    const approval = {
      statement: {
        v: 1,
        kind: 'value',
        projectId: 'p1',
        secretId: 's-token',
        version: 2,
        bindingSha256: 'c'.repeat(64),
        envelopeSha256: 'd'.repeat(64),
        safe: 'a'.repeat(64),
        approvalId: 'A'.repeat(22),
        deviceKeyId: 'b'.repeat(64),
        issuedAt: '2026-12-11T08:00:00Z',
        expiresAt: '2026-12-11T08:04:00Z',
      },
      signature: 'A'.repeat(86),
    };
    // A statement for another secret never takes the one pending slot.
    const elsewhere = await call(app, 'manager', 'PUT', `${url}/value`, {
      version: 2,
      importKeyId: 'imp_1',
      envelope,
      approval: { ...approval, statement: { ...approval.statement, secretId: 's-other' } },
    });
    expect(elsewhere.statusCode).toBe(400);
    expect(await store.safeSecrets.pendingImport('p1', 's-token')).toBeUndefined();

    // The Safe commits; storing the value then fails.
    const replace = vi
      .spyOn(Object.getPrototypeOf(store.safeSecrets) as typeof store.safeSecrets, 'replace')
      .mockRejectedValueOnce(new Error('database unavailable'));
    const interrupted = await call(app, 'manager', 'PUT', `${url}/value`, {
      version: 2,
      importKeyId: 'imp_1',
      envelope,
      approval,
    });
    expect(interrupted.statusCode).toBe(500);
    expect(await store.safeSecrets.pendingImport('p1', 's-token')).toMatchObject({
      version: 2,
      approval,
      updatedBy: 'manager',
    });
    replace.mockRestore();

    // While the Safe is busy, a fresh attempt must not replace the import it committed.
    let busy = true;
    const committed = safe.importValue.bind(safe);
    safe.importValue = async (input) => {
      if (busy) throw new SafeApprovalRefusedError('busy');
      return committed(input);
    };
    const retried = await call(app, 'manager', 'PUT', `${url}/value`, {
      version: 2,
      importKeyId: 'imp_1',
      envelope,
      approval: {
        ...approval,
        statement: { ...approval.statement, approvalId: `${'B'.repeat(21)}A` },
      },
    });
    expect(retried.statusCode).toBe(409);
    expect(retried.json()).toMatchObject({ code: 'secret_change_pending' });
    expect(await store.safeSecrets.pendingImport('p1', 's-token')).toMatchObject({ approval });
    // Nor does any other change of the secret run while that import waits.
    const removal = await call(app, 'manager', 'DELETE', url, { version: 1 });
    expect(removal.json()).toMatchObject({ code: 'secret_change_pending' });
    busy = false;

    // The next access to the secret finishes it with the same statement.
    await call(app, 'manager', 'GET', `${url}/protection`);
    expect((await store.safeSecrets.get('p1', 's-token'))?.version).toBe(2);
    expect(await store.safeSecrets.pendingImport('p1', 's-token')).toBeUndefined();
    expect(signed.slice(-2)).toEqual([approval, approval]);
  } finally {
    await app.close();
  }
});

// ADR 0038: device protection is switched on with a statement for the value the Safe holds.
it('switches device protection on through the Safe', async () => {
  const { safe } = fakeSafe();
  const protection = vi.fn<NonNullable<SafeStorageClient['protection']>>(async (input) => ({
    type: 'secret-protection',
    protection: input.approval === undefined ? 'none' : 'device',
    ...(input.approval === undefined
      ? {}
      : {
          revision: 'A'.repeat(22),
          version: input.current!.secret.version,
          valueSha256: (input.approval.statement as { current: { valueSha256: string } }).current
            .valueSha256,
        }),
  }));
  safe.protection = protection;
  const app = await server({ safe });
  try {
    expect((await add(app, 'TOKEN')).statusCode).toBe(201);
    const url = '/projects/p1/safe-secrets/s-token';
    const { current } = (await call(app, 'manager', 'GET', `${url}/protection`)).json<{
      current: { version: number; valueSha256: string };
    }>();
    const approval = {
      statement: {
        v: 1,
        kind: 'protection',
        projectId: 'p1',
        secretId: 's-token',
        protection: 'device',
        safe: 'a'.repeat(64),
        approvalId: 'A'.repeat(22),
        deviceKeyId: 'b'.repeat(64),
        issuedAt: '2026-12-11T08:00:00Z',
        expiresAt: '2026-12-11T08:04:00Z',
        current,
      },
      signature: 'A'.repeat(86),
    };
    const on = await call(app, 'manager', 'PUT', `${url}/protection`, { approval });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toMatchObject({ protection: 'device', current });
    expect(protection).toHaveBeenLastCalledWith(expect.objectContaining({ approval }));
  } finally {
    await app.close();
  }
});
