import { sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { EventStore } from './store.js';
import { migrationProvider } from './migrations.js';

import {
  DuplicateSafeSecretError,
  SafeOwnerKeyChangedError,
  SafeSecretChangedError,
  SafeSecretIdTakenError,
  SAFE_SECRET_SHARE_LIMIT,
  SafeSecretProjectGoneError,
  SafeSecretShareRefusedError,
  SafeSecretStore,
} from './safe-secrets.js';
import { createRawDb, createTestDb, truncateAll, type TestDb } from './testing.js';

let ctx: TestDb;
let secrets: SafeSecretStore;
beforeAll(async () => {
  ctx = await createTestDb();
  secrets = new SafeSecretStore(ctx.db);
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.db
    .insertInto('users')
    .values({ id: 'lena', role: 'member', status: 'active' })
    .execute();
  for (const id of ['p1', 'p2'])
    await ctx.store.upsertProject({
      id,
      owner: 'acme',
      repo: id,
      containerName: `dev-acme-${id}`,
      state: 'active',
    });
});

const projectKey = { keyId: 'key-p1', wrapped: 'wrapped-p1' };
const sealed = (keyId = 'key-p1', marker = 'a') => ({
  keyId,
  nonce: 'AAAAAAAAAAAAAAAA',
  ciphertext: `${marker.repeat(24)}==`,
});
function newSecret(overrides: Partial<Parameters<SafeSecretStore['create']>[0]> = {}) {
  return {
    id: 'secret-1',
    projectId: 'p1',
    name: 'NEWSLETTER_TOKEN',
    usage: 'code' as const,
    owner: { kind: 'project' as const, projectId: 'p1' },
    createdBy: 'lena',
    ownerKey: projectKey,
    sealed: sealed(),
    ...overrides,
  };
}

describe('SafeSecretStore', () => {
  it('removes project-owned secrets and their key when the entire project is deleted', async () => {
    await secrets.create(newSecret());
    await ctx.db.deleteFrom('projects').where('id', '=', 'p1').execute();
    expect(await secrets.list('p1')).toEqual([]);
    expect(await secrets.ownerKey({ kind: 'project', projectId: 'p1' })).toBeUndefined();
  });

  it('stores a secret with its owner key and lists it by name', async () => {
    const created = await secrets.create(newSecret());
    expect(created).toMatchObject({
      id: 'secret-1',
      projectId: 'p1',
      name: 'NEWSLETTER_TOKEN',
      usage: 'code',
      owner: { kind: 'project', projectId: 'p1' },
      version: 1,
      keyId: 'key-p1',
      updatedBy: 'lena',
    });
    await secrets.create(newSecret({ id: 'secret-0', name: 'A_TOKEN' }));
    expect((await secrets.list('p1')).map((secret) => secret.name)).toEqual([
      'A_TOKEN',
      'NEWSLETTER_TOKEN',
    ]);
    expect(await secrets.list('p2')).toEqual([]);
    expect(await secrets.ownerKey({ kind: 'project', projectId: 'p1' })).toEqual(projectKey);
    expect((await secrets.getByName('p1', 'NEWSLETTER_TOKEN'))?.id).toBe('secret-1');
    expect(await secrets.get('p2', 'secret-1')).toBeUndefined();
  });

  it('refuses a second secret of the same name in a project, not in another', async () => {
    await secrets.create(newSecret());
    await expect(secrets.create(newSecret({ id: 'secret-2' }))).rejects.toBeInstanceOf(
      DuplicateSafeSecretError,
    );
    await secrets.create(
      newSecret({
        id: 'secret-2',
        projectId: 'p2',
        owner: { kind: 'project', projectId: 'p2' },
        ownerKey: { keyId: 'key-p2', wrapped: 'wrapped-p2' },
        sealed: sealed('key-p2'),
      }),
    );
    // The ID is the app's choice and global; a clash is not a name taken in the project.
    await expect(
      secrets.create(
        newSecret({
          id: 'secret-2',
          name: 'FRESH',
        }),
      ),
    ).rejects.toBeInstanceOf(SafeSecretIdTakenError);
  });

  // Two first imports for one owner each get a new data key from the Safe. Keeping both
  // would leave one owner with two keys; the loser imports again under the stored key.
  it('keeps one data key per owner and refuses a value sealed under another', async () => {
    await secrets.create(newSecret());
    await expect(
      secrets.create(
        newSecret({
          id: 'secret-2',
          name: 'OTHER',
          ownerKey: { keyId: 'key-p1b', wrapped: 'wrapped-p1b' },
          sealed: sealed('key-p1b'),
        }),
      ),
    ).rejects.toBeInstanceOf(SafeOwnerKeyChangedError);
    // The stored key with a different wrapping is not the stored key either.
    await expect(
      secrets.create(
        newSecret({ id: 'secret-2', name: 'OTHER', ownerKey: { ...projectKey, wrapped: 'x' } }),
      ),
    ).rejects.toBeInstanceOf(SafeOwnerKeyChangedError);
    await expect(
      secrets.create(newSecret({ id: 'secret-2', name: 'OTHER', sealed: sealed('key-other') })),
    ).rejects.toBeInstanceOf(SafeOwnerKeyChangedError);
    expect((await secrets.list('p1')).map((secret) => secret.id)).toEqual(['secret-1']);
  });

  it('lets only one of two concurrent first imports keep its key', async () => {
    const results = await Promise.allSettled(
      ['a', 'b'].map((suffix) =>
        secrets.create(
          newSecret({
            id: `secret-${suffix}`,
            name: `TOKEN_${suffix.toUpperCase()}`,
            ownerKey: { keyId: `key-${suffix}`, wrapped: `wrapped-${suffix}` },
            sealed: sealed(`key-${suffix}`),
          }),
        ),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((result) => result.status === 'rejected');
    expect(refused?.reason).toBeInstanceOf(SafeOwnerKeyChangedError);
  });

  it('replaces a value only at the version the caller read, under the stored key', async () => {
    await secrets.create(newSecret());
    const replaced = await secrets.replace({
      projectId: 'p1',
      id: 'secret-1',
      expectedVersion: 1,
      updatedBy: 'lena',
      sealed: sealed('key-p1', 'b'),
    });
    expect(replaced).toMatchObject({ version: 2, ciphertext: sealed('key-p1', 'b').ciphertext });
    await expect(
      secrets.replace({
        projectId: 'p1',
        id: 'secret-1',
        expectedVersion: 1,
        updatedBy: 'lena',
        sealed: sealed('key-p1', 'c'),
      }),
    ).rejects.toBeInstanceOf(SafeSecretChangedError);
    await expect(
      secrets.replace({
        projectId: 'p1',
        id: 'secret-1',
        expectedVersion: 2,
        updatedBy: 'lena',
        sealed: sealed('key-other', 'c'),
      }),
    ).rejects.toBeInstanceOf(SafeOwnerKeyChangedError);
    // Another project's secret is not reachable under this project.
    await expect(
      secrets.replace({
        projectId: 'p2',
        id: 'secret-1',
        expectedVersion: 2,
        updatedBy: 'lena',
        sealed: sealed('key-p1', 'c'),
      }),
    ).rejects.toBeInstanceOf(SafeSecretChangedError);
  });

  // ADR 0038: the Safe may commit a protected secret's new value before the Server stores
  // it. The import is kept until then, so a later attempt can replay it unchanged.
  it('keeps a pending import until a new version is stored', async () => {
    await secrets.create(newSecret());
    const pending = { version: 2, envelope: 'sealed-for-safe' };
    expect(await secrets.setPendingImport('p1', 'secret-1', 2, pending)).toBe(false);
    expect(await secrets.setPendingImport('p1', 'secret-1', 1, pending)).toBe(true);
    // It may be the only copy of a value the Safe committed: never replaced by another.
    expect(await secrets.setPendingImport('p1', 'secret-1', 1, { version: 2 })).toBe(false);
    expect(await secrets.pendingImport('p1', 'secret-1')).toEqual(pending);
    expect(await secrets.withPendingImports()).toEqual([{ projectId: 'p1', id: 'secret-1' }]);
    await secrets.clearPendingImport('p1', 'secret-1', 2);
    expect(await secrets.pendingImport('p1', 'secret-1')).toEqual(pending);
    await secrets.replace({
      projectId: 'p1',
      id: 'secret-1',
      expectedVersion: 1,
      updatedBy: 'lena',
      sealed: sealed('key-p1', 'b'),
    });
    expect(await secrets.pendingImport('p1', 'secret-1')).toBeUndefined();
    expect(await secrets.withPendingImports()).toEqual([]);
    await secrets.setPendingImport('p1', 'secret-1', 2, pending);
    await secrets.clearPendingImport('p1', 'secret-1', 2);
    expect(await secrets.pendingImport('p1', 'secret-1')).toBeUndefined();
  });

  it('deletes a secret only in its own project and at the version read', async () => {
    await secrets.create(newSecret());
    await expect(
      secrets.delete({ projectId: 'p2', id: 'secret-1', expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(SafeSecretChangedError);
    await expect(
      secrets.delete({ projectId: 'p1', id: 'secret-1', expectedVersion: 2 }),
    ).rejects.toBeInstanceOf(SafeSecretChangedError);
    const deleted = await secrets.delete({ projectId: 'p1', id: 'secret-1', expectedVersion: 1 });
    expect(deleted.name).toBe('NEWSLETTER_TOKEN');
    await expect(secrets.create(newSecret())).rejects.toBeInstanceOf(SafeSecretIdTakenError);
    expect(await secrets.list('p1')).toEqual([]);
  });

  // The audit record commits with the change or not at all.
  it('rolls a change back when its record fails', async () => {
    const failing = () => Promise.reject(new Error('audit unavailable'));
    await expect(secrets.create(newSecret({ record: failing }))).rejects.toThrow(
      'audit unavailable',
    );
    expect(await secrets.list('p1')).toEqual([]);
    expect(await secrets.ownerKey({ kind: 'project', projectId: 'p1' })).toBeUndefined();
    const seen: number[] = [];
    await secrets.create(
      newSecret({
        record: async (_tx, secret) => {
          seen.push(secret.version);
        },
      }),
    );
    await expect(
      secrets.replace({
        projectId: 'p1',
        id: 'secret-1',
        expectedVersion: 1,
        updatedBy: 'lena',
        sealed: sealed('key-p1', 'b'),
        record: failing,
      }),
    ).rejects.toThrow('audit unavailable');
    await expect(
      secrets.delete({ projectId: 'p1', id: 'secret-1', expectedVersion: 1, record: failing }),
    ).rejects.toThrow('audit unavailable');
    expect(await secrets.get('p1', 'secret-1')).toMatchObject({ version: 1 });
    expect(seen).toEqual([1]);
  });

  it('removes secrets and the owner key with their project', async () => {
    await secrets.create(newSecret());
    await ctx.db.deleteFrom('projects').where('id', '=', 'p1').execute();
    expect(await secrets.list('p1')).toEqual([]);
    expect(await secrets.ownerKey({ kind: 'project', projectId: 'p1' })).toBeUndefined();
    await expect(secrets.create(newSecret())).rejects.toBeInstanceOf(SafeSecretProjectGoneError);
  });

  // The rule decides the key owner (ADR 0035). A row that disagreed would let a rule
  // change skip the re-encryption that moves the value to the right key.
  it('refuses a row whose key owner does not follow its rule', async () => {
    await expect(secrets.create(newSecret({ usage: 'owner' as const }))).rejects.toThrow();
    await expect(
      secrets.create(newSecret({ owner: { kind: 'project', projectId: 'p2' } })),
    ).rejects.toThrow();
    expect(await secrets.list('p1')).toEqual([]);
  });
});

// A recorded change sits inside a project's hash chain; reverting the kind would delete
// it and break every later link, which reads as tampering. Without one, 0261 reverts.
it('reverts 0261 only while no secret change is recorded', async () => {
  const raw = createRawDb();
  try {
    const migrator = new Migrator({ db: raw.db, provider: migrationProvider });
    const previous = await migrator.migrateTo('0262_shared_opencode_turn_identity');
    if (previous.error)
      throw new Error('Migration to the previous release failed', { cause: previous.error });
    await new EventStore(raw.db).upsertProject({
      id: 'p1',
      owner: 'acme',
      repo: 'app',
      containerName: 'verity-app',
      state: 'active',
    });
    const recordChange = (action = 'deleted', sequence = 0) =>
      sql`insert into secret_audit_events
        (project_id, sequence, kind, event_json, prev_hash, event_hash, recorded_at)
        values ('p1', ${sequence}, 'secret_changed',
          ${JSON.stringify({ change: { secretId: 'secret-1', action } })},
          ${'0'.repeat(64)}, ${String(sequence + 1).repeat(64)}, now())`.execute(raw.db);
    await recordChange();
    const latest = await migrator.migrateToLatest();
    if (latest.error) throw new Error('Migration failed', { cause: latest.error });
    await expect(new SafeSecretStore(raw.db).create(newSecret())).rejects.toBeInstanceOf(
      SafeSecretIdTakenError,
    );
    const personId = '00000000-0000-4000-8000-000000000001';
    const store = new SafeSecretStore(raw.db);
    const personal = await store.create(
      newSecret({
        id: 'personal',
        usage: 'owner',
        owner: { kind: 'person', personId },
        ownerKey: { keyId: 'personal-key', wrapped: 'wrapped-personal-key' },
        sealed: sealed('personal-key'),
      }),
    );
    const rollback = await migrator.migrateTo('0262_shared_opencode_turn_identity');
    expect(rollback.error).toEqual(
      expect.objectContaining({
        message: expect.stringContaining('while secrets with non-Code rules exist'),
      }),
    );
    await store.delete({ projectId: 'p1', id: personal.id, expectedVersion: personal.version });
    const everyone = await store.create(newSecret({ id: 'everyone', usage: 'everyone' }));
    const rollbackWithEveryone = await migrator.migrateTo('0262_shared_opencode_turn_identity');
    expect(rollbackWithEveryone.error).toEqual(
      expect.objectContaining({
        message: expect.stringContaining('while secrets with non-Code rules exist'),
      }),
    );
    await store.delete({ projectId: 'p1', id: everyone.id, expectedVersion: everyone.version });
    await recordChange('rule_changed', 1);
    const rollbackWithRuleChange = await migrator.migrateTo('0262_shared_opencode_turn_identity');
    expect(rollbackWithRuleChange.error).toEqual(
      expect.objectContaining({
        message: expect.stringContaining('while rule changes are recorded'),
      }),
    );
    await sql`delete from secret_audit_events where sequence = 1`.execute(raw.db);
    const rollbackWithPrivateAlias = await migrator.migrateTo('0262_shared_opencode_turn_identity');
    expect(rollbackWithPrivateAlias.error).toEqual(
      expect.objectContaining({
        message: expect.stringContaining('while private aliases are reserved'),
      }),
    );
    await raw.db.deleteFrom('safe_secret_id_reservations').where('id', '=', personal.id).execute();
    const blocked = await migrator.migrateTo('0260_shared_opencode_access');
    expect(blocked.error).toEqual(
      expect.objectContaining({ message: expect.stringContaining('cannot be reverted') }),
    );
    await sql`delete from secret_audit_events`.execute(raw.db);
    const reverted = await migrator.migrateTo('0260_shared_opencode_access');
    if (reverted.error) throw new Error('Downgrade failed', { cause: reverted.error });
    await expect(recordChange()).rejects.toThrow();
    const again = await migrator.migrateToLatest();
    if (again.error) throw new Error('Migration failed', { cause: again.error });
    await recordChange();
  } finally {
    await raw.close();
  }
});

describe('shares into further projects', () => {
  const recordNothing = async () => {};
  beforeEach(async () => {
    await ctx.db
      .insertInto('users')
      .values({ id: 'admin', role: 'administrator', status: 'active' })
      .execute();
  });

  it('makes a shared secret available in the target only, at most in 64 projects', async () => {
    await secrets.create(newSecret());
    const share = (targetProjectId: string) =>
      secrets.share({
        projectId: 'p1',
        id: 'secret-1',
        targetProjectId,
        sharedBy: 'admin',
        record: recordNothing,
        revoke: recordNothing,
      });
    await expect(share('p1')).rejects.toBeInstanceOf(SafeSecretShareRefusedError);
    expect(await share('p2')).toEqual(['p2']);
    expect((await secrets.listAvailable('p2')).map(({ id, projectId }) => [id, projectId])).toEqual(
      [['secret-1', 'p1']],
    );
    expect(await secrets.getAvailable('p2', 'secret-1')).toMatchObject({ projectId: 'p1' });
    // Management stays with the secret's own project.
    expect(await secrets.get('p2', 'secret-1')).toBeUndefined();
    expect(await secrets.list('p2')).toEqual([]);

    for (let index = 3; index <= SAFE_SECRET_SHARE_LIMIT + 1; index += 1)
      await ctx.store.upsertProject({
        id: `p${index}`,
        owner: 'acme',
        repo: `p${index}`,
        containerName: `dev-acme-p${index}`,
        state: 'active',
      });
    for (let index = 3; index <= SAFE_SECRET_SHARE_LIMIT + 1; index += 1) await share(`p${index}`);
    expect((await secrets.sharesOf(['secret-1'])).get('secret-1')).toHaveLength(
      SAFE_SECRET_SHARE_LIMIT,
    );
    await ctx.store.upsertProject({
      id: 'p-over',
      owner: 'acme',
      repo: 'p-over',
      containerName: 'dev-acme-p-over',
      state: 'active',
    });
    await expect(share('p-over')).rejects.toMatchObject({ reason: 'limit' });

    // Deleting the target or the secret ends the share.
    await ctx.db.deleteFrom('projects').where('id', '=', 'p2').execute();
    expect((await secrets.sharesOf(['secret-1'])).get('secret-1')).not.toContain('p2');
    await secrets.delete({ projectId: 'p1', id: 'secret-1', expectedVersion: 1 });
    expect(await secrets.sharesOf(['secret-1'])).toEqual(new Map());
  });

  it('ends shares of a departing member\'s "Only me" secrets in the project they leave', async () => {
    const personalKey = { keyId: 'lena-key', wrapped: 'wrapped-lena' };
    for (const projectId of ['p1', 'p2'])
      await ctx.db
        .insertInto('project_memberships')
        .values({
          project_id: projectId,
          user_id: 'lena',
          can_read: true,
          can_execute: true,
          can_code: true,
          can_manage: true,
        })
        .execute();
    await secrets.create(
      newSecret({
        usage: 'owner',
        owner: { kind: 'person', personId: 'lena' },
        ownerKey: personalKey,
        sealed: sealed('lena-key'),
      }),
    );
    await secrets.create(newSecret({ id: 'team', name: 'TEAM_TOKEN' }));
    for (const id of ['secret-1', 'team'])
      await secrets.share({
        projectId: 'p1',
        id,
        targetProjectId: 'p2',
        sharedBy: 'lena',
        record: recordNothing,
        revoke: recordNothing,
      });
    const recorded: string[] = [];
    await ctx.db.transaction().execute((tx) =>
      secrets.unshareOwnedByPerson(tx, 'p2', 'lena', async (_tx, secret) => {
        recorded.push(secret.id);
      }),
    );
    expect(recorded).toEqual(['secret-1']);
    expect((await secrets.listAvailable('p2')).map(({ id }) => id)).toEqual(['team']);
    // The secret itself stays in its own project.
    expect(await secrets.get('p1', 'secret-1')).toBeDefined();
  });
});

it('reverts 0264 only while no share is recorded', async () => {
  const raw = createRawDb();
  try {
    const migrator = new Migrator({ db: raw.db, provider: migrationProvider });
    const latest = await migrator.migrateToLatest();
    if (latest.error) throw new Error('Migration failed', { cause: latest.error });
    await new EventStore(raw.db).upsertProject({
      id: 'p1',
      owner: 'acme',
      repo: 'app',
      containerName: 'verity-app',
      state: 'active',
    });
    await sql`insert into secret_audit_events
      (project_id, sequence, kind, event_json, prev_hash, event_hash, recorded_at)
      values ('p1', 0, 'secret_changed',
        ${JSON.stringify({ change: { secretId: 'secret-1', action: 'shared' } })},
        ${'0'.repeat(64)}, ${'1'.repeat(64)}, now())`.execute(raw.db);
    const blocked = await migrator.migrateTo('0263_restrict_safe_secret_deletion');
    expect(blocked.error).toEqual(
      expect.objectContaining({ message: expect.stringContaining('while shares are recorded') }),
    );
    await sql`delete from secret_audit_events`.execute(raw.db);
    const reverted = await migrator.migrateTo('0263_restrict_safe_secret_deletion');
    if (reverted.error) throw new Error('Downgrade failed', { cause: reverted.error });
    await expect(sql`select 1 from safe_secret_shares`.execute(raw.db)).rejects.toThrow();
  } finally {
    await raw.close();
  }
});
