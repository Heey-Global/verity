import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { SafeKeyEscrowStore } from './safe-key-escrow.js';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

let ctx: TestDb;
let escrow: SafeKeyEscrowStore;
beforeAll(async () => {
  ctx = await createTestDb();
  escrow = new SafeKeyEscrowStore(ctx.db);
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
});

const first = {
  masterKeyId: 'msk_0123456789abcdef',
  keyGeneration: 1,
  recipientFingerprint: 'a'.repeat(64),
  envelope: 'ZW52ZWxvcGUtMQ==',
};

it('keeps one current escrow and records each change without its envelope', async () => {
  expect(await escrow.current()).toBeUndefined();
  expect(await escrow.record({ ...first, reason: 'initial' })).toBe(true);
  // The same escrow again, as after every start, changes nothing.
  expect(await escrow.record({ ...first, envelope: 'b3RoZXI=', reason: 'unchanged' })).toBe(false);
  expect(await escrow.current()).toMatchObject({ ...first });

  const replaced = {
    ...first,
    keyGeneration: 2,
    recipientFingerprint: 'b'.repeat(64),
    envelope: 'ZW52ZWxvcGUtMg==',
  };
  expect(await escrow.record({ ...replaced, reason: 'replacement' })).toBe(true);
  expect(await escrow.current()).toMatchObject(replaced);

  const events = await escrow.events();
  expect(events.map(({ reason, keyGeneration }) => [reason, keyGeneration])).toEqual([
    ['replacement', 2],
    ['initial', 1],
  ]);
  // An envelope for a replaced recovery key must not survive in later snapshots.
  for (const event of events) expect(event).not.toHaveProperty('envelope');
});

it('discards the current escrow only when it is for another recipient', async () => {
  await escrow.record({ ...first, reason: 'initial' });
  expect(await escrow.discardUnless(first.recipientFingerprint)).toBe(false);
  expect(await escrow.current()).toBeDefined();
  expect(await escrow.discardUnless('c'.repeat(64))).toBe(true);
  expect(await escrow.current()).toBeUndefined();
  expect(await escrow.events()).toHaveLength(1);
});

it('records a new master key under the same recipient', async () => {
  await escrow.record({ ...first, reason: 'initial' });
  expect(
    await escrow.record({ ...first, masterKeyId: 'msk_fedcba9876543210', reason: 'unchanged' }),
  ).toBe(true);
  expect((await escrow.current())?.masterKeyId).toBe('msk_fedcba9876543210');
});
