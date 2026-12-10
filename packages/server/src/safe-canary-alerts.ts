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
  onError: (error: unknown) => void;
}): Promise<void> {
  const { emergency, store, sender, onError } = options;
  let after = 0;
  let through: number | undefined;
  for (;;) {
    const page = await emergency({ action: 'incidents', after, through });
    through ??= page.through;
    const incidents = page.incidents ?? [];
    for (const { projectId, sequence, cursor } of incidents) {
      try {
        const key = { projectId, sequence, cursor };
        const members = await store.projectTeam.listMembers(projectId);
        const tokens = await store.listDevicePushTokensForUsers(
          members.map(({ userId }) => userId),
        );
        const devices = tokens.map((token) => ({
          token,
          device: createHash('sha256').update(token.expoToken).digest('hex'),
        }));
        const checkpointed = new Set<string>();
        for (let index = 0; index < devices.length; index += 128) {
          const { delivered = [] } = await emergency({
            action: 'delivery-status',
            ...key,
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
              data: { kind: 'secret-safe-canary', projectId, sequence },
              sound: 'default',
            },
            [token],
          );
          if (result.ticketsAccepted === 1 || result.pruned === 1) {
            const checkpoint = await emergency({ action: 'delivered', ...key, device });
            if (checkpoint.checkpointed === false)
              onError(new Error('Canary alert checkpoint limit reached'));
            checkpointed.add(device);
          } else {
            incomplete = true;
          }
        }
        if (!incomplete) await emergency({ action: 'acknowledge', ...key });
      } catch (error) {
        onError(error);
      }
    }
    if (page.nextAfter === undefined) return;
    after = page.nextAfter;
  }
}

export function startCanaryAlerts(
  options: Parameters<typeof deliverCanaryAlerts>[0],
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
