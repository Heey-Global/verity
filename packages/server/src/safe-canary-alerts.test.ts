import { describe, expect, it, vi } from 'vitest';

import { deliverCanaryAlerts } from './safe-canary-alerts.js';
import type { SafeEmergencyClient } from './safe-emergency-routes.js';

describe('Safe canary alerts', () => {
  it('resumes a pending incident without resending to devices already checkpointed', async () => {
    const incident = {
      projectId: 'target',
      sequence: 2,
      at: new Date().toISOString(),
      secretId: 'decoy',
      ownerProjectId: 'owner',
      usedInProjectId: 'target',
      cursor: 9,
    };
    let pending = true;
    const delivered: string[] = [];
    const emergency: SafeEmergencyClient = async (request) => {
      if (request.action === 'delivered') delivered.push(request.device);
      if (request.action === 'acknowledge') pending = false;
      return {
        type: 'emergency-stop',
        ...(request.action === 'delivery-status' ? { delivered } : {}),
        ...(request.action !== 'incidents'
          ? {}
          : {
              incidents: pending && !request.after ? [incident] : [],
              ...(pending && !request.after ? { nextAfter: incident.cursor } : {}),
            }),
      };
    };
    const tokens = ['phone', 'tablet'].map((id) => ({
      authTokenId: id,
      userId: 'member',
      expoToken: `test-${id}`,
      platform: 'ios' as const,
      createdAt: 0,
      updatedAt: 0,
    }));
    const store = {
      projectTeam: {
        listMembers: vi.fn(async () => [
          {
            userId: 'member',
            displayName: null,
            canRead: true,
            canExecute: false,
            canCode: false,
            canManage: false,
            creator: false,
            joinedAt: new Date(),
          },
        ]),
      },
      listDevicePushTokensForUsers: vi.fn(async () => tokens),
    };
    const send = vi.fn<Parameters<typeof deliverCanaryAlerts>[0]['sender']['send']>();
    const sent = {
      targets: 1,
      ticketsAccepted: 1,
      ticketErrors: 0,
      receiptsQueued: 1,
      pruned: 0,
      transportErrors: 0,
    };
    send
      .mockResolvedValueOnce(sent)
      .mockResolvedValueOnce({ ...sent, ticketsAccepted: 0, receiptsQueued: 0, transportErrors: 1 })
      .mockResolvedValueOnce(sent);
    await deliverCanaryAlerts({ emergency, store, sender: { send } });
    expect(pending).toBe(true);
    await deliverCanaryAlerts({ emergency, store, sender: { send } });
    expect(pending).toBe(false);
    expect(store.projectTeam.listMembers).toHaveBeenCalledWith('target');
    expect(store.listDevicePushTokensForUsers).toHaveBeenCalledWith(['member']);
    expect(send.mock.calls.map(([, devices]) => devices?.[0]?.authTokenId)).toEqual([
      'phone',
      'tablet',
      'tablet',
    ]);
    expect(send.mock.calls[0]?.[0].data).toEqual({
      kind: 'secret-safe-canary',
      projectId: 'target',
      sequence: 2,
    });
  });
});
