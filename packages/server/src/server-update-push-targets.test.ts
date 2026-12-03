import type { DevicePushTokenRecord } from '@verity/store';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import { createAuthTokenRegistry } from './auth.js';
import type { PushSender } from './push-sender.js';
import { serverUpdateNotifierStatePath } from './self-update/server-update-notifier.js';
import { ctx, updateFixture } from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it.each([
  ['administrators only, never to a member device', true, ['ExpoPushToken[admin]']],
  ['no one when no administrator has a device', false, []],
] as const)('announces a server update to %s', async (_case, adminDevice, expected) => {
  const updates = await updateFixture();
  const registry = await createAuthTokenRegistry(ctx.store, { enabled: true });
  const admin = await registry.mint('admin-phone');
  await ctx.db
    .insertInto('users')
    .values({ id: 'mia', role: 'member', status: 'active', display_name: 'Mia' })
    .execute();
  const member = await registry.mintFor('mia', 'member-phone');
  for (const [device, expoToken] of [
    ...(adminDevice ? ([[admin, 'ExpoPushToken[admin]']] as const) : []),
    [member, 'ExpoPushToken[member]'] as const,
  ])
    await ctx.store.upsertDevicePushToken({ authTokenId: device.id, expoToken, platform: 'ios' });

  const targets: (readonly DevicePushTokenRecord[] | undefined)[] = [];
  const sender = {
    send: async (_notification, to) => {
      targets.push(to);
      return {
        targets: to?.length ?? 0,
        ticketsAccepted: to?.length ?? 0,
        ticketErrors: 0,
        receiptsQueued: 0,
        pruned: 0,
        transportErrors: 0,
      };
    },
    processDueReceipts: async () => ({
      due: 0,
      delivered: 0,
      receiptErrors: 0,
      missing: 0,
      retried: 0,
      expired: 0,
      pruned: 0,
      transportErrors: 0,
    }),
    start: () => undefined,
    close: async () => undefined,
  } satisfies PushSender;
  const root = mkdtempSync(join(tmpdir(), 'verity-update-targets-'));
  roots.push(root);
  const server = buildServer({
    ...updates.deps,
    pushSender: sender,
    serverUpdateNotifierStatePath: serverUpdateNotifierStatePath(root),
  });
  // The pass `start()` fires is awaited by the onClose hook.
  await server.close();

  // Without explicit targets the sender falls back to every registered device,
  // announcing an action only administrators may take to every member as well;
  // an empty list must stay empty rather than read as "everyone".
  expect(targets[0]?.map((target) => target.expoToken)).toEqual(expected);
});
