import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { SafeDecoyNotDueError, SafeDecoyStore } from './safe-decoys.js';
import { SafeSecretStore } from './safe-secrets.js';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

let ctx: TestDb;
let decoys: SafeDecoyStore;
let secrets: SafeSecretStore;

beforeAll(async () => {
  ctx = await createTestDb();
  decoys = new SafeDecoyStore(ctx.db);
  secrets = new SafeSecretStore(ctx.db);
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  for (const id of ['p1', 'p2'])
    await ctx.store.upsertProject({
      id,
      owner: 'acme',
      repo: id,
      containerName: `dev-acme-${id}`,
      state: 'active',
    });
});

const create = (id: string, projectId: string, name: string, decoy = false) =>
  secrets.create({
    id,
    projectId,
    name,
    usage: 'code',
    owner: { kind: 'project', projectId },
    createdBy: decoy ? 'verity' : 'lena',
    ownerKey: { keyId: `key-${projectId}`, wrapped: `wrapped-${projectId}` },
    sealed: { keyId: `key-${projectId}`, nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'YWJj' },
    ...(decoy ? { record: (tx) => decoys.recordCreated(tx, projectId, id) } : {}),
  });

it('lists projects with secrets of their own until they have a trap', async () => {
  expect(await decoys.projectsWithoutDecoy()).toEqual([]);
  await create('s1', 'p1', 'STRIPE_SECRET_KEY');
  expect(await decoys.projectsWithoutDecoy()).toEqual(['p1']);
  await create('trap', 'p1', 'GITHUB_ADMIN_TOKEN', true);
  expect(await decoys.projectsWithoutDecoy()).toEqual([]);
  expect(await decoys.get('p1')).toEqual({ projectId: 'p1', secretId: 'trap', turnedOff: null });
  // A second trap set up at the same time would leave the first one untracked.
  await expect(create('second', 'p1', 'OPENAI_ADMIN_KEY', true)).rejects.toBeInstanceOf(
    SafeDecoyNotDueError,
  );
  expect(await decoys.get('p1')).toMatchObject({ secretId: 'trap' });
});

it('sets up a trap again when its secret is gone, but never after it was turned off', async () => {
  await create('s1', 'p1', 'STRIPE_SECRET_KEY');
  await create('trap', 'p1', 'GITHUB_ADMIN_TOKEN', true);
  const trap = await secrets.get('p1', 'trap');
  await secrets.delete({ projectId: 'p1', id: 'trap', expectedVersion: trap!.version });
  // Deleted some other way than turning it off: the project is due for a new one.
  expect(await decoys.projectsWithoutDecoy()).toEqual(['p1']);

  await ctx.db.transaction().execute((tx) => decoys.turnOff(tx, 'p1', 'lena'));
  expect(await decoys.projectsWithoutDecoy()).toEqual([]);
  expect((await decoys.get('p1'))?.turnedOff?.by).toBe('lena');
  // A trap set up while it was being turned off is not stored at all: kept, it would be
  // a canary nobody sees as a trap, and it would turn the trap back on.
  await expect(create('late', 'p1', 'OPENAI_ADMIN_KEY', true)).rejects.toBeInstanceOf(
    SafeDecoyNotDueError,
  );
  expect(await secrets.get('p1', 'late')).toBeUndefined();
  expect(await decoys.get('p1')).toMatchObject({ secretId: null, turnedOff: { by: 'lena' } });

  expect(await decoys.turnOn('p1')).toBe(true);
  expect(await decoys.turnOn('p1')).toBe(false);
  expect(await decoys.projectsWithoutDecoy()).toEqual(['p1']);
});
