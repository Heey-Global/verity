import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { createSecretCipher } from './crypto.js';
import { SharedOpenCodeStore } from './shared-opencode-access.js';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

const ADMIN = '00000000-0000-4000-8000-000000000001';
let ctx: TestDb;
let shared: SharedOpenCodeStore;
beforeAll(async () => {
  ctx = await createTestDb();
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
      { id: 'lena', role: 'member', status: 'active' },
      { id: 'max', role: 'member', status: 'active' },
      { id: 'gone', role: 'member', status: 'disabled' },
    ])
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
  shared = new SharedOpenCodeStore(ctx.db, createSecretCipher('cd'.repeat(32)));
});

const access = { baseUrl: 'https://openrouter.ai/api/v1', models: 'a/b\nc/d' };

it('keeps one access whose key is encrypted and kept when not replaced', async () => {
  const first = await shared.save(ADMIN, { ...access, credential: 'sk-1' });
  expect(first.created).toBe(true);
  const stored = await ctx.db.selectFrom('shared_opencode_access').select('credential').execute();
  expect(stored).toHaveLength(1);
  expect(stored[0]?.credential).not.toContain('sk-1');

  const second = await shared.save(ADMIN, {
    ...access,
    models: 'a/b',
    expectedCredential: (await shared.credential())!,
  });
  expect(second).toEqual({ id: first.id, created: false });
  expect(await shared.credential()).toMatchObject({ apiKey: 'sk-1', models: 'a/b' });
});

// Grants decide whom the access serves; a disabled person is never served,
// even while the access is granted to every member.
it('serves the granted active people, or every active one with All members', async () => {
  expect(await shared.setGrant('lena', true)).toBe(false);
  await shared.save(ADMIN, { ...access, credential: 'sk-1' });
  expect(await shared.grantedUserIds()).toEqual([]);

  expect(await shared.setGrant('lena', true)).toBe(true);
  expect(await shared.setGrant('lena', true)).toBe(false);
  expect(await shared.setGrant('gone', true)).toBe(true);
  expect(await shared.grantedUserIds()).toEqual(['lena']);
  expect(await shared.isGranted('lena')).toBe(true);
  expect(await shared.isGranted('max')).toBe(false);
  expect(await shared.isGranted('gone')).toBe(false);
  expect(await shared.credentialFor('lena')).toMatchObject({ apiKey: 'sk-1' });
  expect(await shared.credentialFor('max')).toBeUndefined();
  expect(await shared.credentialFor('gone')).toBeUndefined();
  expect(await shared.credentialWithGrants()).toMatchObject({
    credential: { apiKey: 'sk-1' },
    userIds: ['lena'],
  });

  expect(await shared.setAllMembers(true)).toBe(true);
  expect(await shared.setAllMembers(true)).toBe(false);
  expect(await shared.grantedUserIds()).toEqual([ADMIN, 'lena', 'max'].sort());
  expect(await shared.isGranted('max')).toBe(true);
  expect(await shared.isGranted('gone')).toBe(false);

  await shared.setAllMembers(false);
  expect(await shared.setGrant('lena', false)).toBe(true);
  expect(await shared.isGranted('lena')).toBe(false);
  expect((await shared.status())?.grantees).toEqual(['gone']);

  await shared.setGrant('lena', true);
  await shared.remove();
  await shared.save(ADMIN, { ...access, credential: 'sk-replacement' });
  expect(await shared.providerFor('lena')).toBeUndefined();
  expect(await shared.credentialFor('lena')).toBeUndefined();
  expect(await shared.credentialWithGrants()).toBeUndefined();
});

it('removes grants and recorded use with the access', async () => {
  await shared.save(ADMIN, { ...access, credential: 'sk-1' });
  await shared.setGrant('lena', true);
  await shared.recordTurn({
    accessId: (await shared.status())!.id,
    userId: 'lena',
    sessionId: 's',
    model: 'a/b',
  });
  expect(await shared.remove()).toBeDefined();
  expect(await shared.isGranted('lena')).toBe(false);
  expect(await ctx.db.selectFrom('shared_opencode_grants').selectAll().execute()).toEqual([]);
  expect(await ctx.db.selectFrom('shared_opencode_turns').selectAll().execute()).toEqual([]);
  expect(await shared.remove()).toBeUndefined();
});

// A turn whose result never came must not absorb the next turn's tokens.
it('sums tokens per person and model, each result to its own turn', async () => {
  const { id } = await shared.save(ADMIN, { ...access, credential: 'sk-1' });
  const tokens = (n: number) => ({
    inputTokens: n,
    outputTokens: n,
    cacheReadTokens: 0,
    cacheCreationTokens: 1,
  });
  await shared.recordTurn({ accessId: id, userId: 'lena', sessionId: 's1', model: 'a/b' });
  expect(await shared.finishTurn('s1', tokens(10))).toBe(true);
  expect(await shared.finishTurn('s1', tokens(99))).toBe(false);
  await shared.recordTurn({ accessId: id, userId: 'lena', sessionId: 's1', model: 'a/b' });
  await shared.recordTurn({ accessId: id, userId: 'lena', sessionId: 's1', model: 'c/d' });
  await shared.finishTurn('s1', tokens(5));
  await shared.recordTurn({ accessId: id, userId: 'max', sessionId: 's2', model: 'a/b' });
  await shared.finishTurn('s2', tokens(7));
  await ctx.db
    .insertInto('shared_opencode_turns')
    .values({
      id: 'old',
      access_id: id,
      user_id: 'max',
      session_id: 's3',
      model: 'a/b',
      started_at: '2020-01-01T00:00:00Z',
      input_tokens: 1000,
    })
    .execute();

  const since = new Date(Date.now() - 7 * 24 * 3600_000);
  expect(await shared.usage(since)).toEqual([
    { userId: 'lena', model: 'a/b', turns: 2, ...tokens(10) },
    { userId: 'lena', model: 'c/d', turns: 1, ...tokens(5) },
    { userId: 'max', model: 'a/b', turns: 1, ...tokens(7) },
  ]);
});

// A turn on another provider or the person's own key closes the open shared
// turn, so its tokens are never charged to the shared access.
it('closes an open shared turn when another turn starts in the session', async () => {
  const { id } = await shared.save(ADMIN, { ...access, credential: 'sk-1' });
  await shared.recordTurn({ accessId: id, userId: 'lena', sessionId: 's1', model: 'a/b' });
  await shared.closeOpenTurns('s1');
  expect(
    await shared.finishTurn('s1', {
      inputTokens: 500,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    }),
  ).toBe(false);
  const [row] = await shared.usage(new Date(0));
  expect(row).toMatchObject({ userId: 'lena', turns: 1, inputTokens: 0 });
});
