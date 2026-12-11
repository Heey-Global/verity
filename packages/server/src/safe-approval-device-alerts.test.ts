import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { DevicePushTokenRecord } from '@verity/store';
import { expect, it, vi } from 'vitest';

import type { PushSender } from './push-sender.js';
import { deliverSafeApprovalDeviceAlerts } from './safe-approval-device-alerts.js';
import type { SafeApprovalDeviceClient } from './safe-approval-device-routes.js';

it('retries deferred recipients across polling calls and delivers a recorded host reset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'safe-device-alerts-'));
  const tokens: DevicePushTokenRecord[] = ['a', 'b'].map((id) => ({
    authTokenId: id,
    expoToken: `test-${id}`,
    platform: 'ios',
    createdAt: 1,
    updatedAt: 1,
  }));
  const baseResult = {
    targets: 1,
    ticketErrors: 0,
    ticketsAccepted: 1,
    receiptsQueued: 0,
    pruned: 0,
    transportErrors: 0,
  };
  const send = vi
    .fn<PushSender['send']>()
    .mockResolvedValue(baseResult)
    .mockResolvedValueOnce(baseResult)
    .mockRejectedValueOnce(new Error('push transport failed'));
  const result: Awaited<ReturnType<SafeApprovalDeviceClient['list']>> = {
    type: 'approval-devices',
    devices: [],
    log: [],
    securityAlerts: [{ event: 'first-use', at: '2026-12-11T09:00:00Z', keyId: 'b'.repeat(64) }],
    total: 1,
  };
  let offline = false;
  let registeredTokens: DevicePushTokenRecord[] = [];
  let rotateBeforeSend = false;
  const options = {
    registry: {
      list: async () => {
        if (offline) throw new Error('Safe offline');
        return result;
      },
    },
    store: {
      listActiveDevicePushTokens: async (authTokenId?: string) => {
        if (authTokenId === 'a' && rotateBeforeSend) {
          rotateBeforeSend = false;
          registeredTokens = [{ ...tokens[0]!, expoToken: 'rotated-a' }, tokens[1]!];
        }
        return registeredTokens.filter(
          (token) => !authTokenId || token.authTokenId === authTokenId,
        );
      },
    },
    sender: {
      send: async (...[notification, targets, revalidate]: Parameters<PushSender['send']>) => {
        const eligible = revalidate ? await revalidate(targets ?? []) : targets;
        if (eligible?.length === 0) return { ...baseResult, targets: 0, ticketsAccepted: 0 };
        return send(notification, eligible);
      },
    },
    statePath: join(root, 'checkpoints'),
  };
  try {
    await deliverSafeApprovalDeviceAlerts(options);
    expect(send).not.toHaveBeenCalled();
    registeredTokens = tokens;
    await expect(deliverSafeApprovalDeviceAlerts(options)).rejects.toThrow('push transport failed');
    expect(send.mock.calls[0]?.[0].data.occurredAt).toBe('2026-12-11T09:00:00Z');
    expect(send.mock.calls.map((call) => call[1]?.[0]?.authTokenId)).toEqual(['a', 'b']);
    // The pending record retains the event even after the Safe log rolls over.
    result.securityAlerts?.shift();
    send.mockResolvedValueOnce({ ...baseResult, ticketsAccepted: 0, deferred: 1 });
    offline = true;
    await expect(deliverSafeApprovalDeviceAlerts(options)).rejects.toThrow('Safe offline');
    offline = false;
    expect(send.mock.calls.map((call) => call[1]?.[0]?.authTokenId)).toEqual(['a', 'b', 'b']);
    result.securityAlerts?.push({ event: 'reset', at: '2026-12-11T09:02:00Z' });
    result.total += 1;
    send.mockResolvedValueOnce({ ...baseResult, ticketsAccepted: 0, deferred: 1 });
    await deliverSafeApprovalDeviceAlerts(options);
    expect(send.mock.calls.slice(3).map((call) => call[0].data.kind)).toEqual([
      'safe-approval-device-first-use',
      'safe-approval-device-reset',
      'safe-approval-device-reset',
    ]);
    await deliverSafeApprovalDeviceAlerts(options);
    const archived = result.securityAlerts!.splice(0);
    result.securityAlertsIncomplete = true;
    await deliverSafeApprovalDeviceAlerts(options);
    result.securityAlerts!.push(...archived);
    delete result.securityAlertsIncomplete;
    await deliverSafeApprovalDeviceAlerts(options);
    expect(send).toHaveBeenCalledTimes(7);
    result.securityAlerts!.push({ event: 'reset', at: '2026-12-11T09:03:00Z' });
    result.total += 1;
    rotateBeforeSend = true;
    await deliverSafeApprovalDeviceAlerts(options);
    await deliverSafeApprovalDeviceAlerts(options);
    await deliverSafeApprovalDeviceAlerts(options);
    expect(send.mock.calls.slice(7).map((call) => call[1]?.[0]?.expoToken)).toEqual([
      'test-b',
      'rotated-a',
    ]);
    result.securityAlerts!.push({ event: 'reset', at: '2026-12-11T09:04:00Z' });
    result.total += 1;
    send.mockImplementationOnce(async () => {
      registeredTokens = [{ ...tokens[0]!, expoToken: 'rotated-during-send' }, tokens[1]!];
      return baseResult;
    });
    await deliverSafeApprovalDeviceAlerts(options);
    await deliverSafeApprovalDeviceAlerts(options);
    expect(send.mock.calls.slice(9).map((call) => call[1]?.[0]?.expoToken)).toEqual([
      'rotated-a',
      'test-b',
      'rotated-during-send',
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
