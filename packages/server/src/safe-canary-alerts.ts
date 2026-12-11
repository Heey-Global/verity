import { createHash } from 'node:crypto';
import type { EventStore } from '@verity/store';

import type { PushSender } from './push-sender.js';
import type { SafeEmergencyClient } from './safe-emergency-routes.js';

const MAX_VOLATILE_DELIVERIES = 10_000;

export async function deliverCanaryAlerts(options: {
  emergency: SafeEmergencyClient;
  store: Pick<EventStore, 'listDevicePushTokensForUsers'> & {
    projectTeam: Pick<EventStore['projectTeam'], 'listMembers'>;
  };
  sender: Pick<PushSender, 'send'>;
  onError: (error: unknown) => void;
  signal?: AbortSignal;
  volatileDeliveries?: Map<number, Set<string>>;
}): Promise<void> {
  const {
    emergency,
    store,
    sender,
    onError,
    signal,
    volatileDeliveries = new Map<number, Set<string>>(),
  } = options;
  const stopping = () => signal?.aborted === true;
  let after = 0;
  let through: number | undefined;
  while (!stopping()) {
    const page = await emergency({ action: 'incidents', after, through });
    through ??= page.through;
    const incidents = page.incidents ?? [];
    for (const { projectId, sequence, cursor } of incidents) {
      if (stopping()) return;
      try {
        const key = { projectId, sequence, cursor };
        const accepted = volatileDeliveries.get(cursor) ?? new Set<string>();
        const members = await store.projectTeam.listMembers(projectId);
        const tokens = await store.listDevicePushTokensForUsers(
          members.map(({ userId }) => userId),
        );
        const devices = tokens.map((token) => ({
          token,
          device: createHash('sha256').update(token.expoToken).digest('hex'),
        }));
        const activeDevices = new Set(devices.map(({ device }) => device));
        for (const device of accepted) if (!activeDevices.has(device)) accepted.delete(device);
        if (accepted.size === 0) volatileDeliveries.delete(cursor);
        const checkpointed = new Set<string>();
        for (let index = 0; index < devices.length; index += 128) {
          if (stopping()) return;
          const { delivered = [] } = await emergency({
            action: 'delivery-status',
            ...key,
            devices: devices.slice(index, index + 128).map(({ device }) => device),
          });
          for (const device of delivered) checkpointed.add(device);
        }
        let incomplete = false;
        for (const { token, device } of devices) {
          if (stopping()) return;
          if (checkpointed.has(device)) continue;
          if (accepted.has(device)) {
            try {
              const checkpoint = await emergency({ action: 'delivered', ...key, device });
              if (checkpoint.checkpointed !== false) accepted.delete(device);
            } catch (error) {
              onError(error);
            }
            continue;
          }
          let result;
          try {
            result = await sender.send(
              {
                title: 'Secret Safe emergency stop',
                body: 'A canary access attempt triggered an emergency stop for this project.',
                categoryId: 'verity-secret-safe-alert',
                data: { kind: 'secret-safe-canary', projectId, sequence },
                sound: 'default',
              },
              [token],
            );
          } catch (error) {
            incomplete = true;
            onError(error);
            continue;
          }
          if (result.ticketsAccepted === 1 || result.pruned === 1) {
            let durable = false;
            try {
              const checkpoint = await emergency({ action: 'delivered', ...key, device });
              durable = checkpoint.checkpointed !== false;
              if (!durable) onError(new Error('Canary alert checkpoint limit reached'));
            } catch (error) {
              onError(error);
            }
            if (!durable) {
              const cached = [...volatileDeliveries.values()].reduce(
                (total, devices) => total + devices.size,
                0,
              );
              if (cached < MAX_VOLATILE_DELIVERIES) {
                accepted.add(device);
                volatileDeliveries.set(cursor, accepted);
              }
            }
            checkpointed.add(device);
          } else {
            incomplete = true;
          }
        }
        if (!incomplete) {
          await emergency({ action: 'acknowledge', ...key });
          volatileDeliveries.delete(cursor);
        }
      } catch (error) {
        onError(error);
      }
    }
    if (page.nextAfter === undefined) return;
    after = page.nextAfter;
  }
}

export function startCanaryAlerts(
  options: Omit<Parameters<typeof deliverCanaryAlerts>[0], 'signal' | 'volatileDeliveries'>,
): () => Promise<void> {
  let running: Promise<void> | undefined;
  const shutdown = new AbortController();
  const volatileDeliveries = new Map<number, Set<string>>();
  const poll = () => {
    running ??= deliverCanaryAlerts({ ...options, signal: shutdown.signal, volatileDeliveries })
      .catch(options.onError)
      .finally(() => {
        running = undefined;
      });
  };
  const timer = setInterval(poll, 15_000).unref();
  poll();
  return async () => {
    clearInterval(timer);
    shutdown.abort();
    await running;
  };
}
