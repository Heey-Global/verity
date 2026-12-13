// The canary alert of the Secret Safe (ADR 0038): surfaced while the app is open, and a
// tap opens the stopped project's secrets.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { PushOutbox } from '@verity/mobile';

jest.mock('expo-notifications', () => ({}));
jest.mock('./authToken');

import { foregroundPushBehavior, handlePushResponse } from './pushNotifications';

// Read from the Server that sends it: a kind renamed on one side would otherwise let the
// alert arrive silently and open nothing, with every test still green.
const sent = /data: \{ kind: '([^']+)', projectId, sequence \}/.exec(
  readFileSync(join(__dirname, '../../../packages/server/src/safe-canary-alerts.ts'), 'utf8'),
);
const kind = sent?.[1] ?? 'missing from the Server';

const outbox = () =>
  ({
    queue: jest.fn(),
    enqueue: jest.fn(),
    flush: jest.fn(),
    pending: jest.fn(),
  }) as unknown as PushOutbox & { enqueue: jest.Mock };
const tap = (data: unknown, actionIdentifier = 'expo.modules.notifications.actions.DEFAULT') =>
  ({
    actionIdentifier,
    notification: { request: { content: { data } } },
  }) as unknown as import('expo-notifications').NotificationResponse;

async function open(data: unknown, actionIdentifier?: string) {
  const openSecrets = jest.fn();
  const navigate = jest.fn();
  const queued = outbox();
  await handlePushResponse(
    tap(data, actionIdentifier),
    queued,
    navigate,
    'device-1',
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    openSecrets,
  );
  expect(navigate).not.toHaveBeenCalled();
  expect(queued.enqueue).not.toHaveBeenCalled();
  return openSecrets;
}

it('surfaces the canary alert in the foreground', () => {
  expect(foregroundPushBehavior({ kind, projectId: 'shop', sequence: 7 })).toMatchObject({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
  });
});

it("opens the stopped project's secrets on a tap", async () => {
  const openSecrets = await open({ kind, projectId: 'shop', sequence: 7 });
  expect(openSecrets).toHaveBeenCalledWith('shop');
});

it('opens nothing for a dismissal or an alert without its project', async () => {
  expect(
    await open({ kind, projectId: 'shop' }, 'com.apple.UNNotificationDismissActionIdentifier'),
  ).not.toHaveBeenCalled();
  expect(await open({ kind, projectId: '' })).not.toHaveBeenCalled();
  expect(await open({ kind })).not.toHaveBeenCalled();
});
