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
    await deliverCanaryAlerts({ emergency, store, sender: { send }, onError: vi.fn() });
    expect(pending).toBe(true);
    await deliverCanaryAlerts({ emergency, store, sender: { send }, onError: vi.fn() });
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

it('advances to other projects when one incident cannot be acknowledged', async () => {
  const projectIds = ['blocked', 'next'];
  const emergency = vi.fn<SafeEmergencyClient>(async (request) => {
    if (request.action === 'acknowledge' && request.projectId === 'blocked')
      throw new Error('checkpoint unavailable');
    return {
      type: 'emergency-stop',
      ...(request.action !== 'incidents' || request.after
        ? {}
        : {
            through: 2,
            nextAfter: 2,
            incidents: projectIds.map((projectId, index) => ({
              projectId,
              ownerProjectId: projectId,
              usedInProjectId: projectId,
              sequence: 1,
              cursor: index + 1,
              secretId: 'canary',
              at: new Date().toISOString(),
            })),
          }),
    };
  });
  const onError = vi.fn();
  await deliverCanaryAlerts({
    emergency,
    onError,
    store: {
      projectTeam: { listMembers: vi.fn().mockResolvedValue([]) },
      listDevicePushTokensForUsers: vi.fn().mockResolvedValue([]),
    },
    sender: { send: vi.fn() },
  });
  expect(onError).toHaveBeenCalledOnce();
  expect(emergency).toHaveBeenCalledWith({
    action: 'acknowledge',
    projectId: 'next',
    sequence: 1,
    cursor: 2,
  });
});

it('continues sending to later devices if checkpointing a provider acceptance fails', async () => {
  const tokens = ['phone', 'tablet'].map((id) => ({
    authTokenId: id,
    userId: 'member',
    expoToken: `test-${id}`,
    platform: 'ios' as const,
    createdAt: 0,
    updatedAt: 0,
  }));
  const store = {
    projectTeam: { listMembers: vi.fn().mockResolvedValue([{ userId: 'member' }]) },
    listDevicePushTokensForUsers: vi.fn().mockResolvedValue(tokens),
  };
  let checkpointAttempts = 0;
  let acknowledgements = 0;
  const emergency = vi.fn<SafeEmergencyClient>(async (request) => {
    if (request.action === 'acknowledge' && acknowledgements++ === 0)
      throw new Error('acknowledgment unavailable');
    if (request.action === 'delivered' && checkpointAttempts++ < 2)
      throw new Error('checkpoint unavailable');
    return {
      type: 'emergency-stop',
      ...(request.action !== 'incidents' || request.after
        ? {}
        : {
            nextAfter: 1,
            incidents: [
              {
                projectId: 'project',
                ownerProjectId: 'project',
                usedInProjectId: 'project',
                cursor: 1,
                sequence: 1,
                secretId: 'canary',
                at: new Date().toISOString(),
              },
            ],
          }),
    };
  });
  const send = vi.fn().mockResolvedValue({
    targets: 1,
    ticketsAccepted: 1,
    ticketErrors: 0,
    receiptsQueued: 1,
    pruned: 0,
    transportErrors: 0,
  });
  const onError = vi.fn();
  const options = {
    emergency,
    store,
    sender: { send },
    onError,
    volatileDeliveries: new Map<number, Set<string>>(),
  };
  await deliverCanaryAlerts(options);
  expect(send).toHaveBeenCalledTimes(2);
  expect(onError).toHaveBeenCalledTimes(3);
  await deliverCanaryAlerts(options);
  expect(send).toHaveBeenCalledTimes(2);
  expect(emergency).toHaveBeenCalledWith({
    action: 'acknowledge',
    projectId: 'project',
    sequence: 1,
    cursor: 1,
  });
});
