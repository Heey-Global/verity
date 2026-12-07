import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SafeSecretManageRequiredError, SafeSecretStore } from './safe-secrets.js';
import {
  SECRET_DESTINATION_LIMIT,
  SecretDestinationLimitError,
  SecretDestinationStore,
  SecretDestinationTargetGoneError,
  dopplerDestinationKey,
  type SecretDestinationChangeRecorder,
  type SecretDestinationTarget,
} from './secret-destinations.js';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

let ctx: TestDb;
let destinations: SecretDestinationStore;
let recorded: { action: string; destination: string }[];
const record: SecretDestinationChangeRecorder = async (_tx, change) => {
  recorded.push(change);
};

beforeAll(async () => {
  ctx = await createTestDb();
  destinations = new SecretDestinationStore(ctx.db);
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  recorded = [];
  await truncateAll(ctx.db);
  await ctx.db
    .insertInto('users')
    .values([
      { id: 'lena', role: 'member', status: 'active' },
      { id: 'mia', role: 'member', status: 'active' },
    ])
    .execute();
  for (const id of ['p1', 'p2'])
    await ctx.store.upsertProject({
      id,
      owner: 'acme',
      repo: id,
      containerName: `dev-acme-${id}`,
      state: 'active',
    });
  await ctx.db
    .insertInto('project_memberships')
    .values([
      { project_id: 'p1', user_id: 'lena', can_read: true, can_execute: true, can_manage: true },
      { project_id: 'p1', user_id: 'mia', can_read: true, can_execute: true, can_manage: false },
    ])
    .execute();
  await new SafeSecretStore(ctx.db).create({
    id: 'secret-1',
    projectId: 'p1',
    name: 'STRIPE_SECRET_KEY',
    usage: 'code',
    owner: { kind: 'project', projectId: 'p1' },
    createdBy: 'lena',
    ownerKey: { keyId: 'key-p1', wrapped: 'wrapped-p1' },
    sealed: { keyId: 'key-p1', nonce: 'AAAAAAAAAAAAAAAA', ciphertext: `${'a'.repeat(24)}==` },
  });
});

const builtin: SecretDestinationTarget = { kind: 'builtin', projectId: 'p1', secretId: 'secret-1' };
const add = (destination: string, target: SecretDestinationTarget = builtin, addedBy = 'lena') =>
  destinations.add({ target, destination, addedBy, record });

describe('SecretDestinationStore', () => {
  it('adds and removes destinations once each, recording every change', async () => {
    expect(await add('api.stripe.com')).toBe(true);
    expect(await add('api.stripe.com')).toBe(false);
    expect(await add('*.stripe.com')).toBe(true);
    expect(await destinations.ofBuiltin(['secret-1'])).toEqual(
      new Map([['secret-1', ['*.stripe.com', 'api.stripe.com']]]),
    );
    expect(
      await destinations.remove({
        target: builtin,
        destination: 'api.stripe.com',
        removedBy: 'lena',
        record,
      }),
    ).toBe(true);
    expect(
      await destinations.remove({
        target: builtin,
        destination: 'api.stripe.com',
        removedBy: 'lena',
        record,
      }),
    ).toBe(false);
    // A repeated add or remove changes nothing, so it must not claim a change either.
    expect(recorded).toEqual([
      { action: 'destination_added', destination: 'api.stripe.com' },
      { action: 'destination_added', destination: '*.stripe.com' },
      { action: 'destination_removed', destination: 'api.stripe.com' },
    ]);
  });

  it('lets only members with Manage change destinations', async () => {
    await expect(add('api.stripe.com', builtin, 'mia')).rejects.toBeInstanceOf(
      SafeSecretManageRequiredError,
    );
    expect(await destinations.ofBuiltin(['secret-1'])).toEqual(new Map());
    expect(recorded).toEqual([]);
  });

  it('rolls the change back when its audit record fails', async () => {
    await expect(
      destinations.add({
        target: builtin,
        destination: 'api.stripe.com',
        addedBy: 'lena',
        record: async () => {
          throw new Error('audit unavailable');
        },
      }),
    ).rejects.toThrow('audit unavailable');
    expect(await destinations.ofBuiltin(['secret-1'])).toEqual(new Map());
  });

  it('adds to several secrets at once or to none', async () => {
    const other = await new SafeSecretStore(ctx.db).create({
      id: 'secret-2',
      projectId: 'p2',
      name: 'OTHER_KEY',
      usage: 'code',
      owner: { kind: 'project', projectId: 'p2' },
      createdBy: 'lena',
      ownerKey: { keyId: 'key-p2', wrapped: 'wrapped-p2' },
      sealed: { keyId: 'key-p2', nonce: 'AAAAAAAAAAAAAAAA', ciphertext: `${'b'.repeat(24)}==` },
    });
    // lena manages p1 but not p2: neither secret may end up with the host.
    await expect(
      destinations.addAll({
        entries: [
          { target: builtin, record },
          { target: { kind: 'builtin', projectId: 'p2', secretId: other.id }, record },
        ],
        destination: 'api.stripe.com',
        addedBy: 'lena',
      }),
    ).rejects.toBeInstanceOf(SafeSecretManageRequiredError);
    expect(await destinations.ofBuiltin(['secret-1', 'secret-2'])).toEqual(new Map());
  });

  it('refuses a secret named through another project', async () => {
    // Manage in p2 must not reach a secret that lives in p1.
    await ctx.db
      .insertInto('project_memberships')
      .values({
        project_id: 'p2',
        user_id: 'mia',
        can_read: true,
        can_execute: true,
        can_manage: true,
      })
      .execute();
    await expect(
      add('api.stripe.com', { kind: 'builtin', projectId: 'p2', secretId: 'secret-1' }, 'mia'),
    ).rejects.toBeInstanceOf(SecretDestinationTargetGoneError);
  });

  it(`keeps at most ${String(SECRET_DESTINATION_LIMIT)} destinations per secret`, async () => {
    for (let i = 0; i < SECRET_DESTINATION_LIMIT; i++) await add(`h${String(i)}.example.com`);
    await expect(add('one-more.example.com')).rejects.toBeInstanceOf(SecretDestinationLimitError);
  });

  it('refuses a value the schema would refuse, even past the caller', async () => {
    for (const value of ['*.com', '10.0.0.1', 'API.stripe.com', 'api.stripe.com:443'])
      await expect(add(value), value).rejects.toThrow();
  });

  it('files Doppler destinations by binding and name, and drops them with the binding', async () => {
    await ctx.db
      .insertInto('doppler_connections')
      .values({ id: 'c1', label: 'Platform' })
      .execute();
    const binding = await ctx.store.projectDopplerBindings.add('p1', {
      connectionId: 'c1',
      dopplerProject: 'portal',
      dopplerConfig: 'prd',
    });
    const doppler: SecretDestinationTarget = {
      kind: 'doppler',
      projectId: 'p1',
      bindingId: binding.id,
      secretName: 'MAILCHIMP_API_KEY',
    };
    await add('*.api.mailchimp.com', doppler);
    expect(await destinations.ofDoppler([binding.id])).toEqual(
      new Map([[dopplerDestinationKey(binding.id, 'MAILCHIMP_API_KEY'), ['*.api.mailchimp.com']]]),
    );
    await ctx.db.deleteFrom('project_doppler_bindings').where('id', '=', binding.id).execute();
    expect(await destinations.ofDoppler([binding.id])).toEqual(new Map());
  });

  it('drops a built-in secret destinations with the secret', async () => {
    await add('api.stripe.com');
    await ctx.db.deleteFrom('safe_secrets').where('id', '=', 'secret-1').execute();
    expect(await destinations.ofBuiltin(['secret-1'])).toEqual(new Map());
  });
});
