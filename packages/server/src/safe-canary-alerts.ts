import { createHash } from 'node:crypto';
import type { EventStore } from '@verity/store';

import type { PushSender } from './push-sender.js';
import type { SafeEmergencyClient } from './safe-emergency-routes.js';

export async function deliverCanaryAlerts(options: {
  emergency: SafeEmergencyClient;
  store: Pick<EventStore, 'listDevicePushTokensForUsers'> & {
    projectTeam: Pick<EventStore['projectTeam'], 'listMembers'>;
  };
  sender: Pick<PushSender, 'send'>;
}): Promise<void> {
  const { emergency, store, sender } = options;
  let offset = 0;
  for (;;) {
    const { incidents = [] } = await emergency({ action: 'incidents', offset });
    for (const { projectId, sequence, attempts } of incidents) {
      const members = await store.projectTeam.listMembers(projectId);
      const tokens = await store.listDevicePushTokensForUsers(members.map(({ userId }) => userId));
      const devices = tokens.map((token) => ({
        token,
        device: createHash('sha256').update(token.expoToken).digest('hex'),
      }));
      const checkpointed = new Set<string>();
      for (let index = 0; index < devices.length; index += 128) {
        const { delivered = [] } = await emergency({
          action: 'delivery-status',
          projectId,
          sequence,
          devices: devices.slice(index, index + 128).map(({ device }) => device),
        });
        for (const device of delivered) checkpointed.add(device);
      }
      let incomplete = false;
      for (const { token, device } of devices) {
        if (checkpointed.has(device)) continue;
        const result = await sender.send(
          {
            title: 'Secret Safe emergency stop',
            body: 'A canary secret was accessed. Secret use in this project has been stopped.',
            categoryId: 'verity-secret-safe-alert',
            data: { kind: 'secret-safe-canary', projectId, sequence, attempts },
            sound: 'default',
          },
          [token],
        );
        if (result.ticketsAccepted === 1 || result.pruned === 1) {
          await emergency({ action: 'delivered', projectId, sequence, device });
          checkpointed.add(device);
        } else {
          incomplete = true;
        }
      }
      if (incomplete) offset += 1;
      else await emergency({ action: 'acknowledge', projectId, sequence });
    }
    if (incidents.length === 0) return;
  }
}

export function startCanaryAlerts(
  options: Parameters<typeof deliverCanaryAlerts>[0] & {
    onError: (error: unknown) => void;
  },
): () => Promise<void> {
  let running: Promise<void> | undefined;
  const poll = () => {
    running ??= deliverCanaryAlerts(options)
      .catch(options.onError)
      .finally(() => {
        running = undefined;
      });
  };
  const timer = setInterval(poll, 15_000).unref();
  poll();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
